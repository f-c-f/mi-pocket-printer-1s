import sys, json, struct, base64, io
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "python"))
from photoprinter1s import printer

d = json.loads((root / "dist/test/transcript.json").read_text())
written = list(map(base64.b64decode, d["written"]))
jpeg = base64.b64decode(d["jpeg"])
img = Image.open(io.BytesIO(jpeg))
img.load()
print("V6 JPEG", img.size, img.format, len(jpeg))
assert img.size == (1040, 1560) and img.format == "JPEG" and len(jpeg) <= 512000


class Fake:
    def __init__(self):
        self.sends = []
        self.id = 0
        self.incoming = None

    def settimeout(self, s):
        pass

    def sendall(self, b):
        self.sends.append(bytes(b))
        if b[3] != 1:
            return
        self.id += 1
        body = {"category": "idle", "error": 0, "battery_pct": 87}
        if self.id % 4 == 3:
            body = {"job_id": self.job_id}
        if self.id % 4 == 0:
            body = [{"job_id": self.job_id, "job_state": "finished", "prt_copies": 1}]
        packet = json.dumps({"result": body, "id": self.id}, separators=(",", ":")).encode() + b"\0"
        packet = struct.pack("<6BIIHHH", 126, 1, 0, 1, 7, 3, 0, self.id, 1, 1, len(packet)) + packet
        self.incoming = packet + bytes([sum(packet[1:]) % 256, 126])

    def recv(self, n):
        if not self.incoming:
            raise BlockingIOError()
        result = self.incoming
        self.incoming = None
        return result


fake = Fake()
fake.job_id = 68
p = printer.Printer(fake, "02:00:00:00:12:34")
assert p.status()["battery_pct"] == 87
assert p.print_jpeg(jpeg) == 68
assert fake.sends == written[: len(fake.sends)]
print("Identical through 1st job query,", sum(map(len, fake.sends)), "bytes, including complete JPEG")

copies = json.loads((root / "dist/test/copies.json").read_text())
fake = Fake()
p = printer.Printer(fake, "02:00:00:00:12:34")
p.status()
for job_id in (101, 102, 103):
    fake.job_id = job_id
    assert p.print_jpeg(base64.b64decode(copies["jpeg"])) == job_id
    p.status()
assert fake.sends == list(map(base64.b64decode, copies["written"]))
print("Three complete single-copy jobs match byte for byte, including status checks and all JPEGs.")
