"""The Windows printer names here use synthetic identifiers."""

import sys
from pathlib import Path
from unittest import TestCase, main

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))
from discovery import is_target


class DiscoveryTests(TestCase):
    def test_printer_names(self):
        for name in (
            "米家口袋打印机1234",
            "小米口袋照片打印机 1S",
            "米家口袋打印机-abCD",
            "Mi Portable Photo Printer 1S",
            "Xiaomi Portable Photo Printer 1S_12AB",
        ):
            with self.subTest(name=name):
                self.assertTrue(is_target(name))

    def test_unrelated_devices(self):
        for name in (
            "",
            "Notebook 1234",
            "米家口袋打印机 Pro",
            "米家照片打印机",
            "HP Photo Printer 1S",
            "Mi Portable Photo Printer 2",
        ):
            with self.subTest(name=name):
                self.assertFalse(is_target(name))


if __name__ == "__main__":
    main()
