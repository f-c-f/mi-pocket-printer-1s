"""米家 1S 国行，沿用 V3 的 Windows 蓝牙配对、传输和单张任务检查。"""

from contextlib import contextmanager
import io
import re
import socket
import struct
import sys
import time

from PIL import Image
from discovery import find_printer
from photoprinter1s import printer

printer.REPLY_TIMEOUT = 10.0
printer.PENDING_TIMEOUT = 120.0
SIZE = (1040, 1560)


class CheckError(Exception):
    pass


def read_job(result, number):
    items = result if isinstance(result, list) else [result]
    matches = [j for j in items if isinstance(j, dict) and j.get("job_id") == number]
    if len(matches) != 1 or not isinstance(matches[0].get("job_state"), str):
        raise CheckError(f"设备没有返回唯一匹配的任务 {number}，请核对实际出纸。")
    return matches[0]


class SinglePhoto(printer.Printer):
    def __init__(self, link, mac, approved, notify):
        super().__init__(link, mac)
        self.approved = approved
        self.notify = notify
        self.requested = False
        self.number = None
        self.last_job = None

    def status(self):
        value = super().status()
        if (
            not isinstance(value, dict)
            or type(value.get("error")) is not int
            or not value.get("category")
        ):
            raise CheckError("状态回复不完整，请检查连接。")
        level = value.get("battery_pct", value.get("battery-level"))
        self.notify(
            device={
                "status": str(value["category"])[:32],
                "error": value["error"],
                "battery": level if type(level) in (int, float) and 0 <= level <= 100 else None,
                "when": time.strftime("%H:%M:%S"),
            }
        )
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
            self.notify(number=number, message="设备已接收任务，正在准备传输")
            return result
        if method not in ("mixed_status", "job_info"):
            raise CheckError("本工具不执行该操作。")
        return super()._request(method, params)

    def lookup(self, number):
        return read_job(self._request("job_info", [number]), number)

    def _job_state(self, job_id):
        self.last_job = self.lookup(job_id)
        return self.last_job["job_state"].lower()


@contextmanager
def connect(approved, notify):
    if sys.platform != "win32" or not hasattr(socket, "AF_BLUETOOTH"):
        raise CheckError("连接打印机需要 Windows 和支持蓝牙的 Python。")
    known = find_printer()
    if len(known) != 1 or not all(known.values()):
        raise CheckError("未找到唯一已配对的 1S。请先在 Windows 蓝牙设置中完成配对。")
    mac = next(iter(known)).to_bytes(6, "big").hex(":").upper()
    with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM) as link:
        for option in (-2147483647, 2):
            link.setsockopt(3, option, struct.pack("<I", 1))
        link.settimeout(10)
        link.connect((mac, 1))
        yield SinglePhoto(link, mac, approved, notify)


def make_jpeg(raw):
    with Image.open(io.BytesIO(raw), formats=["PNG"]) as source:
        if source.size != SIZE:
            raise ValueError("预览尺寸应为 1040 × 1560。")
        photo = source.convert("RGB")
    for quality in (96, 94, 92, 90, 87, 84, 80, 75, 70, 64, 58, 50, 42, 34, 26, 20):
        data = io.BytesIO()
        photo.save(data, "JPEG", quality=quality, optimize=True, progressive=False)
        if data.tell() <= 500 * 1024:
            return data.getvalue()
    raise ValueError("压缩后照片仍然过大，请换一张重试。")


STATES = {
    "idle": "空闲",
    "downloading": "正在接收照片",
    "processing": "正在处理",
    "pending": "等待相纸",
    "printing": "正在打印",
    "finished": "已完成",
    "aborted": "任务中止",
    "canceled": "任务已取消",
    "cancelled": "任务已取消",
    "error": "设备报错",
    "waiting for paper": "等待相纸，请检查装纸情况",
}
ERRORS = {
    5002: "打印参数不匹配",
    6003: "照片解码失败",
    7001: "请关好机盖",
    7002: "打印头过热，请等待冷却",
    7101: "请装入相纸",
    7102: "请使用 2 × 3 英寸相纸",
    7103: "请检查进纸",
    7104: "打印机卡纸",
    7109: "请将橙色校准卡放在相纸下方",
    7308: "请等待打印机冷却",
    7310: "请给打印机充电",
    7311: "请给打印机充电",
    8001: "未找到该任务",
    8002: "打印队列已满",
    8004: "文件太大",
    8006: "电量不足，请充电",
}


def describe_error(exc):
    if isinstance(exc, CheckError):
        return str(exc)
    if isinstance(exc, (TimeoutError, printer.ReplyTimeout)):
        return "等待设备回复超时。请确认已开机，且没有其他程序占用蓝牙。"
    if isinstance(exc, printer.PrinterError):
        match = re.search(r"-?(\d{4})\b", str(exc))
        if match:
            code = int(match[1])
            return f"{ERRORS.get(code, '请检查设备')}（{code}）。"
        if "not ready" in str(exc):
            return "打印机正在忙，请等待设备空闲。"
        return "设备没有确认任务完成，请检查打印机。"
    if isinstance(exc, OSError):
        code = getattr(exc, "winerror", None) or exc.errno
        return "蓝牙连接失败，请检查打印机电源和配对。" + (f" 系统错误 {code}" if code else "")
    return "无法读取完整的设备回复。"


def follow(text, notify):
    if text.startswith("sending "):
        percent = int(text.split()[1].rstrip("%"))
        notify(percent=percent, message=f"传输照片 {percent}%")
    else:
        notify(message=STATES.get(text, "正在处理"), percent=100)
