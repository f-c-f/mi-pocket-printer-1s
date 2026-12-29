"""启动本地网页。直接运行 ZIP 或解压后运行此文件。"""

import argparse
import hashlib
import json
import secrets
import sys
import threading
import time
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    import device
except ModuleNotFoundError as err:
    if err.name == "PIL":
        raise SystemExit("请先运行 python -m pip install Pillow")
    raise

ASSETS = {
    "index.html": "text/html; charset=utf-8",
    "studio.css": "text/css",
    "studio.js": "text/javascript",
    "mark.svg": "image/svg+xml",
}


def assets():
    base = Path(__file__).parent
    if base.is_file():
        with zipfile.ZipFile(base) as archive:
            return {name: archive.read(name) for name in ASSETS}
    return {name: (base / name).read_bytes() for name in ASSETS}


class Busy(Exception):
    pass


class Studio:
    def __init__(self):
        self.lock = threading.Lock()
        self.proof = None
        self.state = dict(
            busy="",
            device=None,
            message="",
            error="",
            number=None,
            percent=None,
            job=None,
            lookup=None,
            revision=0,
        )

    def snapshot(self):
        with self.lock:
            return self.state.copy()

    def update(self, **fields):
        with self.lock:
            self.state.update(fields)
            self.state["revision"] += 1

    def prepare(self, raw):
        jpeg = device.make_jpeg(raw)
        ticket = secrets.token_hex(16)
        with self.lock:
            if self.state["busy"]:
                raise Busy("设备正在处理任务，请稍候。")
            self.proof = (ticket, hashlib.sha256(jpeg).digest(), time.monotonic() + 300)
        return jpeg, ticket

    def start(self, action, body=b"", ticket=""):
        with self.lock:
            if self.state["busy"]:
                raise Busy("已有操作进行中，请稍候。")
            payload = None
            if action == "print":
                if (
                    not self.proof
                    or ticket != self.proof[0]
                    or hashlib.sha256(body).digest() != self.proof[1]
                    or time.monotonic() > self.proof[2]
                ):
                    raise Busy("此预览已过期或已提交。请核对任务记录，再重新预览。")
                self.proof = None
                payload = body
                self.state.update(number=None, percent=0, job=None)
            elif action == "job":
                if not body.isdigit() or not 1 <= len(body) <= 10 or not 1 <= int(body) <= 0xFFFFFFFF:
                    raise ValueError("请输入有效的任务号。")
                payload = int(body)
                self.state["lookup"] = None
            elif action != "check":
                raise ValueError("未知操作。")
            self.state.update(busy=action, message="正在连接 1S…", error="")
            self.state["revision"] += 1
            initial = self.state.copy()
            threading.Thread(target=self.work, args=(action, payload), daemon=False).start()
            return initial

    def work(self, action, payload):
        client = None
        changes = {}
        try:
            with device.connect(action == "print", self.update) as client:
                if action == "job":
                    row = client.lookup(payload)
                    changes.update(
                        lookup={
                            "id": payload,
                            "state": device.STATES.get(row["job_state"].lower(), "未知"),
                            "copies": row.get("prt_copies"),
                        },
                        message="",
                    )
                elif action == "check":
                    client.status()
                    changes["message"] = ""
                else:
                    number = client.print_jpeg(
                        payload, on_progress=lambda msg: device.follow(msg, self.update)
                    )
                    count = client.last_job.get("prt_copies")
                    if count is not None and (type(count) is not int or count != 1):
                        raise device.CheckError("打印状态与份数不一致。")
                    changes.update(job="done", message=f"任务 #{number} 已完成，请取走照片。")
        except Exception as exc:
            error = device.describe_error(exc)
            if action == "print":
                if client and client.requested:
                    error += " 请先核对出纸和原任务，工具不会自动重印。"
                    changes["job"] = "uncertain"
                else:
                    error += " 未提交打印任务。"
                    changes["job"] = "stopped"
            if (
                client is None
                or action == "check"
                or isinstance(exc, (OSError, device.printer.ReplyTimeout))
            ):
                changes["device"] = None
            changes.update(message="", error=error)
        finally:
            self.update(busy="", **changes)


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def log_message(self, *args):
        pass

    def reply(self, data, code=200, mime="application/json", ticket=None):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' blob: data:; "
            "style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'none'",
        )
        if ticket:
            self.send_header("X-Print-Ticket", ticket)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (ConnectionError, TimeoutError):
            pass

    def allowed(self):
        return self.headers.get("Host") == self.server.hostport

    def do_GET(self):
        if not self.allowed():
            return self.reply({}, 403)
        if self.path == "/api/state":
            return self.reply(self.server.studio.snapshot())
        name = "index.html" if self.path == "/" else self.path[1:]
        if name not in ASSETS:
            return self.reply({}, 404)
        self.reply(self.server.files[name], mime=ASSETS[name])

    def do_POST(self):
        if (
            not self.allowed()
            or self.headers.get("Origin") != "http://" + self.server.hostport
            or self.headers.get("X-Studio") != "1S"
        ):
            return self.reply({"error": "请从本机打印页面发起操作。"}, 403)
        limits = {"/api/proof": 8 * 1024**2, "/api/print": 500 * 1024, "/api/check": 0, "/api/job": 10}
        if self.path not in limits:
            return self.reply({}, 404)
        length = self.headers.get("Content-Length", "0")
        if not length.isdigit() or len(length) > 9 or int(length) > limits[self.path]:
            return self.reply({"error": "数据长度异常。"}, 413)
        body = self.rfile.read(int(length))
        if len(body) != int(length):
            return self.reply({"error": "传输不完整。"}, 400)
        try:
            if self.path == "/api/proof":
                jpeg, ticket = self.server.studio.prepare(body)
                return self.reply(jpeg, mime="image/jpeg", ticket=ticket)
            snapshot = self.server.studio.start(self.path[5:], body, self.headers.get("X-Print-Ticket"))
            self.reply(snapshot, 202)
        except Busy as exc:
            self.reply({"error": str(exc)}, 409)
        except (ValueError, OSError, device.Image.DecompressionBombError):
            self.reply(
                {
                    "error": (
                        "请输入有效任务号。"
                        if self.path.endswith("job")
                        else "无法处理照片，请更换图片。"
                    )
                },
                400,
            )


def create_server():
    files = assets()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.hostport = f"127.0.0.1:{server.server_port}"
    server.files = files
    server.studio = Studio()
    return server


def main():
    parser = argparse.ArgumentParser(description="米家口袋打印机 1S 本地工作室")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    with create_server() as server:
        if args.self_test:
            assert all(server.files.values())
            print("Mi1S Studio OK")
            return
        url = f"http://{server.hostport}/"
        print(f"口袋冲印室  ·  1S\n{url}\n请保留此窗口。打印结束后按 Ctrl+C 停止服务。", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("正在退出。如有打印任务，请等它结束。")


if __name__ == "__main__":
    main()
