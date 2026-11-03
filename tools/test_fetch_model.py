"""Offline checks for release archive validation and preserving existing models."""
import hashlib
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import fetch_model


class FetchModelTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="relight-fetch-test-")
        self.root = Path(self.temporary.name)
        self.content = b"verified model fixture"
        self.expected = {"Data/weights.bin": hashlib.sha256(self.content).hexdigest()}

    def tearDown(self):
        self.temporary.cleanup()

    def archive(self, entries):
        archive = self.root / "model.zip"
        with zipfile.ZipFile(archive, "w") as bundle:
            for name, content in entries:
                bundle.writestr(name, content)
        return archive

    def test_verified_archive_extracts(self):
        archive = self.archive([("DA3Small.mlpackage/Data/weights.bin", self.content)])
        package = fetch_model.extract_package(archive, self.root / "unpacked", self.expected)
        self.assertEqual((package / "Data/weights.bin").read_bytes(), self.content)
        fetch_model.verify_package(package, self.expected)

    def test_depthart_archive_uses_its_own_root(self):
        name = "DepthARTSmall224.mlpackage"
        archive = self.archive([(name + "/Data/weights.bin", self.content)])
        package = fetch_model.extract_package(archive, self.root / "unpacked", self.expected, name)
        fetch_model.verify_package(package, self.expected)
        with self.assertRaises(ValueError):
            fetch_model.extract_package(archive, self.root / "wrong", self.expected)

    def test_digest_mismatch_fails(self):
        archive = self.archive([("DA3Small.mlpackage/Data/weights.bin", b"changed")])
        with self.assertRaisesRegex(ValueError, "SHA256 mismatch"):
            fetch_model.extract_package(archive, self.root / "unpacked", self.expected)

    def test_traversal_absolute_and_windows_paths_fail_before_extraction(self):
        for name in ["../outside", "/outside", "DA3Small.mlpackage/../outside",
                     "DA3Small.mlpackage\\outside", "C:/outside", "DA3Small.mlpackage//outside"]:
            with self.subTest(name=name):
                archive = self.archive([(name, b"bad")])
                with self.assertRaises(ValueError):
                    fetch_model.extract_package(archive, self.root / "unpacked", self.expected)
                self.assertFalse((self.root / "unpacked").exists())

    def test_unexpected_file_fails(self):
        archive = self.archive([("DA3Small.mlpackage/extra", b"bad")])
        with self.assertRaisesRegex(ValueError, "Unexpected"):
            fetch_model.extract_package(archive, self.root / "unpacked", self.expected)

    def test_symlink_entry_fails(self):
        info = zipfile.ZipInfo("DA3Small.mlpackage/Data/weights.bin")
        info.create_system = 3
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive = self.archive([(info, b"/outside")])
        with self.assertRaisesRegex(ValueError, "Links/special"):
            fetch_model.extract_package(archive, self.root / "unpacked", self.expected)

    def test_case_colliding_entries_fail(self):
        archive = self.archive([("DA3Small.mlpackage/Data/weights.bin", self.content),
                                ("DA3Small.mlpackage/Data/WEIGHTS.bin", self.content)])
        with self.assertRaisesRegex(ValueError, "case-colliding"):
            fetch_model.extract_package(archive, self.root / "unpacked", self.expected)

    def test_existing_invalid_package_is_preserved_without_network(self):
        package = self.root / "existing.mlpackage"
        package.mkdir()
        original = package / "user-file"
        original.write_text("keep me")
        with patch("sys.argv", ["fetch_model.py", "--model", "da3", "--destination", str(package)]), \
             patch.object(fetch_model, "expected_files", return_value=self.expected), \
             patch.object(fetch_model.subprocess, "run") as command:
            with self.assertRaisesRegex(SystemExit, "preserved"):
                fetch_model.main()
            command.assert_not_called()
        self.assertEqual(original.read_text(), "keep me")

    def test_existing_verified_package_needs_no_gh(self):
        package = self.root / "existing.mlpackage"
        (package / "Data").mkdir(parents=True)
        (package / "Data/weights.bin").write_bytes(self.content)
        with patch("sys.argv", ["fetch_model.py", "--model", "da3", "--destination", str(package)]), \
             patch.object(fetch_model, "expected_files", return_value=self.expected), \
             patch.object(fetch_model.shutil, "which", return_value=None), \
             patch.object(fetch_model.subprocess, "run") as command, patch("builtins.print"):
            fetch_model.main()
            command.assert_not_called()


if __name__ == "__main__":
    unittest.main()
