import ctypes as ct
import re


class Search(ct.Structure):
    _fields_ = [
        ("size", ct.c_uint32),
        ("authenticated", ct.c_int),
        ("known", ct.c_int),
        ("unknown", ct.c_int),
        ("connected", ct.c_int),
        ("inquiry", ct.c_int),
        ("timeout", ct.c_ubyte),
        ("radio", ct.c_void_p),
    ]


class Device(ct.Structure):
    _fields_ = [
        ("size", ct.c_uint32),
        ("address", ct.c_uint64),
        ("kind", ct.c_uint32),
        ("connected", ct.c_int),
        ("remembered", ct.c_int),
        ("paired", ct.c_int),
        ("timestamps", ct.c_uint16 * 16),
        ("name", ct.c_wchar * 248),
    ]


def is_target(name):
    return (
        re.fullmatch(
            r"(?:(?:米家|小米)口袋(?:照片)?打印机(?:1S)?|(?:MI|XIAOMI)(?:PORTABLE|POCKET)?PHOTOPRINTER1S)(?:[-_]?[0-9A-F]{4})?",
            "".join(name.split()).upper(),
        )
        is not None
    )


def find_printer():
    api = ct.WinDLL("bthprops.cpl", use_last_error=True)
    first, advance, close = (
        api.BluetoothFindFirstDevice,
        api.BluetoothFindNextDevice,
        api.BluetoothFindDeviceClose,
    )
    first.argtypes = [ct.POINTER(Search), ct.POINTER(Device)]
    first.restype = ct.c_void_p
    advance.argtypes = [ct.c_void_p, ct.POINTER(Device)]
    close.argtypes = [ct.c_void_p]
    query = Search(ct.sizeof(Search), 1, 1, 0, 1, 0, 0, None)
    entry = Device(size=ct.sizeof(Device))
    handle = first(ct.byref(query), ct.byref(entry))
    if not handle:
        code = ct.get_last_error()
        if code == 259:  # ERROR_NO_MORE_ITEMS
            return {}
        raise ct.WinError(code)
    matches = {}
    try:
        while True:
            if 0 < entry.address < 0xFFFFFFFFFFFF and is_target(entry.name):
                matches[entry.address] = bool(entry.paired)
            entry = Device(size=ct.sizeof(Device))
            if not advance(handle, ct.byref(entry)):
                if ct.get_last_error() not in (0, 259):
                    raise ct.WinError(ct.get_last_error())
                break
    finally:
        close(handle)
    return matches
