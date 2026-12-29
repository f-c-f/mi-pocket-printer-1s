# -*- coding: utf-8 -*-
"""Windows / Python 3.10+ | 米家口袋打印机 1S
不带参数选照片，也可以传入照片路径。--status 和 --job 编号只查询。
使用的 photoprinter1s 来自 https://github.com/Reitangle/mi-photo-printer-docker/tree/41f205c3b1f75a6bda2cb95b91d1beaee6ae96af
"""
import argparse
from pathlib import Path
import socket
import struct
import sys

from discovery import find_printer
from photoprinter1s import printer


class CheckError(Exception):
    pass


def show_status(status):
    if (
        not isinstance(status, dict)
        or type(status.get("error")) is not int
        or not status.get("category")
    ):
        raise CheckError("状态回复不完整，请检查连接。")
    level = status.get("battery_pct", status.get("battery-level"))
    battery = f"    电量 {level}%" if type(level) in (int, float) and 0 <= level <= 100 else ""
    print(f"状态 {status['category']}    错误码 {status['error']}{battery}", flush=True)


def read_job(result, number):
    items = result if isinstance(result, list) else [result]
    matches = [j for j in items if isinstance(j, dict) and j.get("job_id") == number]
    if len(matches) != 1 or not isinstance(matches[0].get("job_state"), str):
        raise CheckError(f"设备没有返回唯一匹配的任务 {number}，请核对实际出纸。")
    return matches[0]


def job_text(entry):
    count = entry.get("prt_copies")
    suffix = f"    设备报告已打印 {count} 张" if type(count) is int else ""
    return f"任务 {entry['job_id']}    {entry['job_state']}{suffix}"


class SinglePhoto(printer.Printer):
    def __init__(self, link, mac, approved):
        super().__init__(link, mac)
        self.approved = approved
        self.requested = False
        self.number = None
        self.last_job = None

    def status(self):
        value = super().status()
        show_status(value)
        return value

    def _request(self, method, params):
        if method == "print_job":
            if not self.approved or self.requested or params.get("copies") != 1:
                raise CheckError("只允许提交一次已确认的单张任务。")
            self.requested = True
            result = super()._request(method, params)
            number = result.get("job_id") if isinstance(result, dict) else None
            if type(number) is not int or not 1 <= number <= 0xFFFFFFFF:
                raise CheckError("设备没有返回有效任务号。")
            self.number = number
            print(f"已创建任务 {number}，请记下此编号。", flush=True)
            return result
        if method not in ("mixed_status", "job_info"):
            raise CheckError("本工具不执行该操作。")
        return super()._request(method, params)

    def lookup(self, number):
        return read_job(self._request("job_info", [number]), number)

    def _job_state(self, job_id):
        self.last_job = self.lookup(job_id)
        return self.last_job["job_state"].lower()


def progress():
    last = None

    def report(message):
        nonlocal last
        if message.startswith("sending "):
            percent = int(message.split()[1].strip("%"))
            message = f"正在传输照片  {percent // 10 * 10}%"
        else:
            message = {
                "downloading": "设备正在接收照片……",
                "processing": "设备正在处理照片……",
                "printing": "等待打印机报告完成……",
                "waiting for paper": "设备正在等待相纸，请检查装纸情况，勿再次提交。",
                "finished": "已收到设备的完成状态。",
            }.get(message, f"设备任务状态 {message}")
        if message != last:
            last = message
            print(message, flush=True)

    return report


def operate(args, jpeg):
    print("正在连接米家口袋打印机 1S……", flush=True)
    known = find_printer()
    if len(known) != 1 or not all(known.values()):
        raise CheckError("没有找到唯一已配对的 1S，请检查 Windows 蓝牙设置。")
    address = next(iter(known))
    mac = address.to_bytes(6, "big").hex(":").upper()
    with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM) as link:
        for option in (-2147483647, 2):
            link.setsockopt(3, option, struct.pack("<I", 1))
        link.settimeout(10)
        link.connect((mac, 1))
        printer.REPLY_TIMEOUT = 10.0
        printer.PENDING_TIMEOUT = 120.0
        client = SinglePhoto(link, mac, jpeg is not None and not args.status and args.job is None)
        if args.status:
            client.status()
            return 0
        if args.job is not None:
            print(job_text(client.lookup(args.job)))
            return 0
        if not jpeg or len(jpeg) > 500 * 1024:
            raise CheckError("没有可用的单张照片。")
        try:
            client.print_jpeg(jpeg, on_progress=progress())
            print(job_text(client.last_job))
            copies = client.last_job.get("prt_copies")
            if copies is not None and (type(copies) is not int or copies != 1):
                raise CheckError("完成状态与份数不一致。")
            print("请核对实际出纸和画面。")
            return 0
        except (Exception, KeyboardInterrupt) as exc:
            print("打印流程已中断。" if isinstance(exc, KeyboardInterrupt) else f"打印流程停止。{exc}")
            if client.requested:
                print("任务可能仍在打印。不会自动重发，请先检查出纸，避免重复耗材。")
                if client.number:
                    print(
                        f'只读查询原任务可运行  python ".\\{Path(sys.argv[0]).name}" --job {client.number}'
                    )
            else:
                print("没有提交打印任务。")
            return 2


def main():
    parser = argparse.ArgumentParser(description="米家口袋打印机 1S · 单张预览和打印")
    parser.add_argument("photo", nargs="?", help="照片路径。不指定则打开文件选择框")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--status", action="store_true", help="只读查询设备状态")
    mode.add_argument("--job", type=int, metavar="ID", help="只读查询指定任务号")
    args = parser.parse_args()
    if args.photo and (args.status or args.job is not None):
        parser.error("只读查询时不接受照片路径。")
    if args.job is not None and not 1 <= args.job <= 0xFFFFFFFF:
        parser.error("请输入有效的正整数任务号。")
    if sys.platform != "win32" or not hasattr(socket, "AF_BLUETOOTH"):
        print("需要 Windows 和支持蓝牙的 Python 3.10 或以上版本。")
        return 1
    jpeg = None
    if not args.status and args.job is None:
        try:
            from preview import choose

            jpeg = choose(args.photo)
        except ImportError as exc:
            if str(exc.name).startswith(("_tkinter", "tkinter")):
                print("需要带 Tcl/Tk 的 Python，请在 Python 安装程序中启用此组件。")
            else:
                print('请先运行  python -m pip install --upgrade "Pillow>=10"')
            return 1
        except (Exception, KeyboardInterrupt) as exc:
            print(f"未发送照片。{exc}")
            return 1
        if jpeg is None:
            print("已取消，未连接打印机，未发送照片。")
            return 0
    try:
        return operate(args, jpeg)
    except (OSError, CheckError, printer.PrinterError, KeyboardInterrupt) as exc:
        print(f"连接或查询未完成。{exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
