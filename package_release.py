"""Package the offline build and the standalone Python tools. Run npm run build:windows first."""

from hashlib import sha256
from pathlib import Path
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"


def archive(name, directory, files):
    target = DIST / name
    with ZipFile(target, "w", compression=ZIP_DEFLATED) as package:
        for file in files:
            package.write(ROOT / directory / file, file)
    return target


def main():
    DIST.mkdir(exist_ok=True)
    page = "Mi1S-Direct-v6.html"
    html = DIST / page
    copyfile(ROOT / "web" / page, html)
    windows = archive("Mi1S-Windows-v6.zip", "web", [page, "自动识别.exe"])
    python = archive(
        "Mi1S-Python.zip",
        "python",
        [
            "__main__.py",
            "check.py",
            "discovery.py",
            "print_photo.py",
            "device.py",
            "preview.py",
            "index.html",
            "studio.js",
            "studio.css",
            "mark.svg",
            "photoprinter1s/__init__.py",
            "photoprinter1s/printer.py",
            "photoprinter1s/protocol.py",
            "photoprinter1s/LICENSE",
        ],
    )
    sums = "".join(f"{sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in [windows, html, python])
    (DIST / "SHA256SUMS.txt").write_text(sums, encoding="ascii", newline="\n")
    print(sums)


if __name__ == "__main__":
    main()
