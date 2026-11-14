"""Offline checks for release archive validation and preserving existing models."""
import errno
import hashlib
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import call, patch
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

    def test_default_fetch_prepares_both_models(self):
        with patch("sys.argv", ["fetch_model.py"]), patch.object(fetch_model, "fetch") as fetch:
            fetch_model.main()
            self.assertEqual(fetch.call_args_list, [call("daV2Small"), call("da3")])

    def test_legacy_destination_without_model_still_selects_da3(self):
        destination = self.root / "custom.mlpackage"
        with patch("sys.argv", ["fetch_model.py", "--destination", str(destination)]), \
             patch.object(fetch_model, "fetch") as fetch:
            fetch_model.main()
            fetch.assert_called_once_with("da3", destination)

    def make_package(self, path):
        (path / "Data").mkdir(parents=True)
        (path / "Data/weights.bin").write_bytes(self.content)
        return path

    def test_failed_copy_cleans_private_stage_and_allows_retry(self):
        source = self.make_package(self.root / "source.mlpackage")
        destination = self.root / "installed.mlpackage"
        def interrupted_copy(source, stage):
            stage.mkdir()
            (stage / "partial-file").write_bytes(b"partial")
            raise OSError(errno.EIO, "interrupted fixture copy")
        with patch.object(fetch_model.shutil, "copytree", side_effect=interrupted_copy):
            with self.assertRaisesRegex(OSError, "interrupted fixture copy"):
                fetch_model.install_package(source, destination, self.expected)
        self.assertFalse(destination.exists())
        self.assertEqual(list(self.root.glob(".*.install-*")), [])
        fetch_model.install_package(source, destination, self.expected)
        fetch_model.verify_package(destination, self.expected)
        self.assertEqual(list(self.root.glob(".*.install-*")), [])

    def test_concurrent_verified_installer_is_accepted_without_replacement(self):
        source = self.make_package(self.root / "source.mlpackage")
        destination = self.root / "installed.mlpackage"
        publish = fetch_model.rename_exclusive
        winner_inode = None
        def concurrent_publish(stage, target):
            nonlocal winner_inode
            self.make_package(target)
            winner_inode = target.stat().st_ino
            publish(stage, target)
        with patch.object(fetch_model, "rename_exclusive", side_effect=concurrent_publish):
            fetch_model.install_package(source, destination, self.expected)
        self.assertEqual(destination.stat().st_ino, winner_inode)
        fetch_model.verify_package(destination, self.expected)
        self.assertEqual(list(self.root.glob(".*.install-*")), [])

    def test_concurrent_incorrect_packages_including_empty_directory_are_preserved(self):
        source = self.make_package(self.root / "source.mlpackage")
        publish = fetch_model.rename_exclusive
        for kind in ["empty-directory", "incorrect-file"]:
            with self.subTest(kind=kind):
                destination = self.root / (kind + ".mlpackage")
                winner_inode = None
                def concurrent_publish(stage, target):
                    nonlocal winner_inode
                    if kind == "empty-directory": target.mkdir()
                    else: target.write_bytes(b"preserve this file")
                    winner_inode = target.stat().st_ino
                    publish(stage, target)
                with patch.object(fetch_model, "rename_exclusive", side_effect=concurrent_publish):
                    with self.assertRaisesRegex(SystemExit, "Existing model was preserved"):
                        fetch_model.install_package(source, destination, self.expected)
                self.assertEqual(destination.stat().st_ino, winner_inode)
                if kind == "empty-directory": self.assertEqual(list(destination.iterdir()), [])
                else: self.assertEqual(destination.read_bytes(), b"preserve this file")
        self.assertEqual(list(self.root.glob(".*.install-*")), [])

    def test_apple_download_pins_revision_uses_https_and_checks_each_file(self):
        package = self.root / "apple.mlpackage"
        expected = {"Data/model.mlmodel": hashlib.sha256(self.content).hexdigest(),
                    "Manifest.json": hashlib.sha256(self.content).hexdigest()}
        def download(command, check):
            self.assertTrue(check)
            self.assertEqual(command[1], "--disable")
            self.assertIn("--fail", command)
            self.assertEqual(command[command.index("--proto") + 1], "=https")
            self.assertEqual(command[command.index("--proto-redir") + 1], "=https")
            self.assertNotIn("--insecure", command)
            self.assertIn("/apple/coreml-depth-anything-v2-small/resolve/" + fetch_model.APPLE_REVISION + "/DepthAnythingV2SmallF16.mlpackage/", command[-1])
            Path(command[command.index("--output") + 1]).write_bytes(self.content)
        with patch.object(fetch_model.subprocess, "run", side_effect=download) as command:
            fetch_model.download_apple_package(package, expected)
            self.assertEqual(command.call_count, len(expected))
        fetch_model.verify_package(package, expected)

    def test_tampered_apple_download_never_installs_destination(self):
        destination = self.root / "never-installed.mlpackage"
        def download(command, check):
            Path(command[command.index("--output") + 1]).write_bytes(b"changed upstream")
        with patch.object(fetch_model, "expected_files", return_value=self.expected), \
             patch.object(fetch_model.subprocess, "run", side_effect=download):
            with self.assertRaisesRegex(SystemExit, "SHA256 mismatch"):
                fetch_model.fetch("daV2Small", destination)
        self.assertFalse(destination.exists())


if __name__ == "__main__":
    unittest.main()
