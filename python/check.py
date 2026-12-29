# -*- coding: utf-8 -*-
"""Windows / Python 3.10+  |  米家口袋打印机 1S 只读检测 v2
调用 photoprinter1s 的状态查询。仅在完全无响应的超时后补查一次设备信息。
上游 https://github.com/Reitangle/mi-photo-printer-docker/tree/41f205c3b1f75a6bda2cb95b91d1beaee6ae96af
"""
import re
import socket
import struct
import sys
import time

from discovery import find_printer
from photoprinter1s import printer


class Monitor:
    """只记录传输结果，不输出设备地址、序列号和原始报文。"""

    def __init__(self, sock):
        self.sock = sock
        self.sent = self.received = 0
        self.prefix = b""
        self.eof = False

    def settimeout(self, seconds):
        self.sock.settimeout(min(seconds, 10))

    def sendall(self, data):
        self.sock.sendall(data)
        self.sent += len(data)

    def recv(self, size):
        data = self.sock.recv(size)
        if not data:
            self.eof = True
        self.received += len(data)
        if len(self.prefix) < 2:
            self.prefix += data[: 2 - len(self.prefix)]
        return data


def query(sock, client, info=False):
    label = "设备信息" if info else "设备状态"
    print(f"查询{label}……", flush=True)
    start = time.monotonic()
    tx, rx = sock.sent, sock.received
    try:
        value = client.device_info() if info else client.status()
    except printer.ReplyTimeout:
        if sock.received == rx:
            print("已等到查询超时，未收到任何字节。")
            return "silent"
        print("已收到数据，但未在时限内得到匹配的回复。")
        return "invalid"
    except printer.PrinterError as exc:
        if sock.eof:
            print("读取时连接已关闭（EOF），没有等到完整回复。")
        elif isinstance(exc.__cause__, OSError):
            report_os("蓝牙收发", exc.__cause__)
        else:
            code = re.search(r"(?<!\d)-?\d{1,8}(?!\d)", str(exc))
            print("设备返回错误，代码", code.group() if code else "未提供")
        return "error"
    finally:
        print(
            f"用时 {time.monotonic()-start:.1f} 秒，发出 {sock.sent-tx} 字节，收到 {sock.received-rx} 字节。"
        )
        if rx == 0 and len(sock.prefix) == 2 and sock.prefix[0] == 0x7E:
            print(f"首个报文版本字节 0x{sock.prefix[1]:02X}")
    if info:
        if isinstance(value, dict) and value:
            print("设备信息查询成功，已确认双向通信。状态查询仍未得到回复。")
            return "info"
        print("收到设备信息回复，但内容不符合预期。")
        return "invalid"
    if not isinstance(value, dict) or not isinstance(value.get("category"), str):
        print("收到状态回复，但缺少预期的状态字段。")
        return "invalid"
    category = re.sub(r"[^a-zA-Z0-9_-]", "", value["category"])[:32]
    print("已读到设备状态", category, "（空闲）" if category == "idle" else "")
    if type(value.get("error")) is int:
        print("设备错误码", value["error"])
    level = value.get("battery_pct", value.get("battery-level"))
    if type(level) in (float, int) and 0 <= level <= 100:
        print(f"电量 {level}%")
    print("蓝牙状态查询成功。本次没有测试出纸。")
    return "status"


def report_os(stage, exc):
    code = getattr(exc, "winerror", None) or exc.errno or type(exc).__name__
    print(f"{stage}失败，系统错误 {code}。")


def run():
    print("米家口袋打印机 1S  |  v2 只读检测，不打印、不更改配对或设备设置。")
    if sys.platform != "win32" or not hasattr(socket, "AF_BLUETOOTH"):
        print("请在 Windows 上使用支持蓝牙的 Python 3.10 或更高版本。")
        return 1
    stage = "读取 Windows 蓝牙记录"
    try:
        known = find_printer()
        if len(known) != 1:
            print("未找到 1S 的经典蓝牙记录。" if not known else "多台设备匹配 1S，未连接。")
            return 1
        address, paired = next(iter(known.items()))
        if not paired:
            print("找到了 1S，但 Windows 尚未确认配对。")
            return 1
        print("已确认 1S 的经典蓝牙配对。正在连接……", flush=True)
        mac = address.to_bytes(6, "big").hex(":").upper()
        stage = "创建蓝牙通道"
        with socket.socket(socket.AF_BLUETOOTH, socket.SOCK_STREAM, socket.BTPROTO_RFCOMM) as link:
            stage = "请求 Windows 蓝牙认证和链路加密"
            # Winsock SOL_RFCOMM: SO_BTH_AUTHENTICATE and SO_BTH_ENCRYPT.
            for option in (-2147483647, 2):
                link.setsockopt(3, option, struct.pack("<I", 1))
            link.settimeout(10)
            stage = "建立蓝牙连接"
            link.connect((mac, 1))
            print("已建立经过 Windows 认证的蓝牙连接。")
            stage = "读取打印机回复"
            monitor = Monitor(link)
            client = printer.Printer(monitor, mac)
            printer.REPLY_TIMEOUT = 10.0
            outcome = query(monitor, client)
            if outcome == "silent":
                print("继续只读检查同一连接是否能返回设备信息，不显示设备标识。")
                outcome = query(monitor, client, info=True)
            if outcome == "silent":
                print("两次查询均未收到字节。仅确认蓝牙通道可打开，尚未验证应用通信。")
            return 0 if outcome == "status" else 2
    except OSError as exc:
        report_os(stage, exc)
    except (ValueError, TypeError, IndexError, struct.error, RecursionError, AttributeError) as exc:
        print(f"{stage}异常，类型 {type(exc).__name__}。")
    return 1


if __name__ == "__main__":
    sys.exit(run())
