"""Frame format and encryption of the 1S (Bluetooth Classic, RFCOMM channel 1).

Frame, little-endian (N = body length, at most 1023):

    0   0x7e start            10  msg_sn u32
    1   version (below)       14  package total u16
    2   0                     16  package number u16
    3   channel (1 JSON,      18  attribute u16: bits 0-9 N, 10-12 encryption, 13 split
        2 file)               20  body
    4   6 request, 7 reply    20+N  checksum: sum of bytes 1..19+N, mod 256
    5   encoding (3 JSON,     21+N  0x7e end
        2 file)
    6   arc_msg_sn u32

Requests carry version 0x64. Global units reply with 0x64 too, Chinese ones with 0x01.

Bodies use encryption type 2: RC4, restarted for every frame, with a key made from the
printer's Bluetooth address. It needs no Xiaomi account, token or activation. The printer
fixes the mode of a connection by its first frame, so every frame sent here is type 2.

Protocol facts: https://github.com/khromov/mi-photo-printer-studio-web (MIT).
"""

from __future__ import annotations

import re
import struct
from typing import NamedTuple

MARKER = 0x7E
VERSION = 0x64
REPLY_VERSIONS = (0x64, 0x01)
HEADER_LEN = 20
OVERHEAD = 22
MAX_BODY = 0x3FF

CHANNEL_JSON = 1
CHANNEL_FILE = 2
REQUEST = 6
ENCODING_FILE = 2
ENCODING_JSON = 3
ENC_NONE = 0
ENC_RC4 = 2
SPLIT_FLAG = 0x2000

FILE_CHUNK = 892  # image bytes per frame, as Hannto's own SDK sends them

_HEADER = struct.Struct("<6BIIHHH")


def normalize_mac(text: str) -> str:
    """'02-00-00-00-12-34' -> '02:00:00:00:12:34'. Raises ValueError otherwise."""
    text = text.strip()
    if not re.fullmatch(r"[0-9A-Fa-f]{2}([:-][0-9A-Fa-f]{2}){5}", text):
        raise ValueError(f"Not a Bluetooth address: {text!r} (expected e.g. 12:34:56:78:9A:BC)")
    return text.replace("-", ":").upper()


def derive_key(mac: str) -> bytes:
    m = bytes.fromhex(normalize_mac(mac).replace(":", ""))
    return bytes([m[2], m[5], m[3], m[0] & 0x0F, m[3] & 0xF0, m[0], m[1], m[4]])


def rc4(key: bytes, data: bytes) -> bytes:
    s = list(range(256))
    j = 0
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) & 0xFF
        s[i], s[j] = s[j], s[i]
    out = bytearray(len(data))
    i = j = 0
    for n, byte in enumerate(data):
        i = (i + 1) & 0xFF
        j = (j + s[i]) & 0xFF
        s[i], s[j] = s[j], s[i]
        out[n] = byte ^ s[(s[i] + s[j]) & 0xFF]
    return bytes(out)


class Frame(NamedTuple):
    channel: int
    interactive: int
    encoding: int
    msg_sn: int
    total: int
    number: int
    encryption: int
    split: bool
    body: bytes


def encode_frame(frame: Frame) -> bytes:
    """Build one frame. The body must already be encrypted."""
    if len(frame.body) > MAX_BODY:
        raise ValueError(f"Frame body too long: {len(frame.body)} bytes")
    attribute = len(frame.body) | frame.encryption << 10 | (SPLIT_FLAG if frame.split else 0)
    data = _HEADER.pack(
        MARKER, VERSION, 0, frame.channel, frame.interactive, frame.encoding,
        0, frame.msg_sn, frame.total, frame.number, attribute,
    ) + frame.body
    return data + bytes([sum(data[1:]) & 0xFF, MARKER])


def json_frame(key: bytes, body: bytes, msg_sn: int) -> bytes:
    return encode_frame(
        Frame(CHANNEL_JSON, REQUEST, ENCODING_JSON, msg_sn, 1, 1, ENC_RC4, False, rc4(key, body))
    )


def file_frames(key: bytes, job_id: int, data: bytes) -> list[bytes]:
    total = -(-len(data) // FILE_CHUNK)
    if not 1 <= total <= 0xFFFF:
        raise ValueError(f"Cannot send a file of {len(data)} bytes")
    frames = []
    for i in range(total):
        body = struct.pack("<I", job_id) + data[i * FILE_CHUNK : (i + 1) * FILE_CHUNK]
        frames.append(
            encode_frame(
                Frame(CHANNEL_FILE, REQUEST, ENCODING_FILE, i + 1, total, i + 1,
                      ENC_RC4, True, rc4(key, body))
            )
        )
    return frames


class FrameReader:
    """Finds frames in a byte stream. Frames have no escaping, so they are found by length;
    a candidate that fails its checks costs one byte and the search goes on."""

    def __init__(self) -> None:
        self._buffer = bytearray()

    def push(self, data: bytes) -> list[Frame]:
        buf = self._buffer
        buf += data
        frames = []
        while True:
            start = buf.find(MARKER)
            if start < 0:
                buf.clear()
                break
            del buf[:start]
            if len(buf) >= 2 and buf[1] not in REPLY_VERSIONS:
                del buf[0]
                continue
            if len(buf) < HEADER_LEN:
                break
            _, _, _, channel, interactive, encoding, _, msg_sn, total, number, attribute = (
                _HEADER.unpack_from(buf)
            )
            length = (attribute & MAX_BODY) + OVERHEAD
            if len(buf) < length:
                break
            if buf[length - 1] != MARKER or buf[length - 2] != sum(buf[1 : length - 2]) & 0xFF:
                del buf[0]
                continue
            frames.append(
                Frame(channel, interactive, encoding, msg_sn, total, number,
                      attribute >> 10 & 7, bool(attribute & SPLIT_FLAG),
                      bytes(buf[HEADER_LEN : length - 2]))
            )
            del buf[:length]
        return frames
