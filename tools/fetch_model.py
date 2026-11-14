#!/usr/bin/env python3
"""Fetch both pinned depth models and verify every file before installing.

DA3 requires authenticated GitHub CLI access to Eason-Ruan/relight-app.
Apple V2 downloads its unmodified public package from a pinned Hugging Face revision.
Python standard library only; model conversion dependencies are not required.
"""
from __future__ import annotations

import argparse
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
import urllib.parse

APP = Path(__file__).resolve().parents[1]
MODEL_DIRECTORY = APP / "modules/spatial-relight/ios/Resources/Models"
MANIFEST = MODEL_DIRECTORY / "DA3Small.manifest.json"
REPOSITORY = "Eason-Ruan/relight-app"
RELEASE_TAG = "models-da3-small-v1"
ASSET_NAME = "DA3Small-336x252.mlpackage.zip"
PACKAGE_NAME = "DA3Small.mlpackage"
MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024


def safe_parts(name: str) -> tuple[str, ...]:
    """Reject traversal and platform-dependent path spellings before creating files."""
    if not name or "\\" in name or "\x00" in name or ":" in name or name.startswith("/"):
        raise ValueError(f"Unsafe archive path: {name!r}")
    trimmed = name[:-1] if name.endswith("/") else name
    if any(part in {"", ".", ".."} for part in trimmed.split("/")):
        raise ValueError(f"Unsafe archive path: {name!r}")
    return PurePosixPath(trimmed).parts


def expected_files(manifest_path: Path = MANIFEST) -> dict[str, str]:
    data = json.loads(manifest_path.read_text())
    files = data.get("package_files")
    if not isinstance(files, dict) or not files:
        raise ValueError("Checked-in model manifest has no package_files.")
    for name, digest in files.items():
        safe_parts(name)
        if not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None:
            raise ValueError(f"Invalid SHA256 for manifest entry {name!r}")
    if len({name.casefold() for name in files}) != len(files):
        raise ValueError("Manifest contains case-colliding paths.")
    return files


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def verify_package(package: Path, expected: dict[str, str]) -> None:
    if package.is_symlink() or not package.is_dir():
        raise ValueError(f"Model package is not a regular directory: {package}")
    actual = set()
    for path in package.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError(f"Model package contains a link or special file: {path}")
        if path.is_file():
            actual.add(path.relative_to(package).as_posix())
    if actual != set(expected):
        raise ValueError(f"Model file set mismatch; missing={sorted(set(expected) - actual)}, extra={sorted(actual - set(expected))}")
    for name, digest in expected.items():
        if file_sha256(package / name) != digest:
            raise ValueError(f"SHA256 mismatch: {name}")


def verify_archive_digest(archive: Path) -> None:
    release = json.loads((APP / "tools/model-release.json").read_text())
    if file_sha256(archive) != release["sha256"]:
        raise ValueError("Release archive SHA256 mismatch")


def extract_package(archive: Path, destination: Path, expected: dict[str, str], package_name: str = PACKAGE_NAME) -> Path:
    safe_parts(package_name)
    allowed_files = {f"{package_name}/{name}" for name in expected}
    allowed_directories = {package_name}
    for name in allowed_files:
        allowed_directories.update(str(parent) for parent in PurePosixPath(name).parents if str(parent) != ".")
    seen = set()
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if len(entries) > len(allowed_files) + len(allowed_directories):
            raise ValueError("Release ZIP contains unexpected entries.")
        if sum(entry.file_size for entry in entries) > MAX_UNCOMPRESSED_BYTES:
            raise ValueError("Release ZIP exceeds the unpacked model size limit.")
        # Validate the complete directory before extracting anything.
        for entry in entries:
            parts = safe_parts(entry.filename)
            name = "/".join(parts)
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if mode not in {0, stat.S_IFREG, stat.S_IFDIR}:
                raise ValueError(f"Links/special files are forbidden: {entry.filename}")
            if entry.flag_bits & 1:
                raise ValueError("Encrypted model archives are unsupported.")
            if name.casefold() in seen:
                raise ValueError(f"Duplicate/case-colliding archive path: {name}")
            seen.add(name.casefold())
            allowed = allowed_directories if entry.is_dir() else allowed_files
            if name not in allowed:
                raise ValueError(f"Unexpected release archive entry: {name}")
            if (entry.is_dir() and mode == stat.S_IFREG) or (not entry.is_dir() and mode == stat.S_IFDIR):
                raise ValueError(f"Inconsistent ZIP entry type: {name}")
        for entry in entries:
            target = destination.joinpath(*safe_parts(entry.filename))
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(entry) as source, target.open("xb") as output:
                    shutil.copyfileobj(source, output, length=1024 * 1024)
    package = destination / package_name
    verify_package(package, expected)
    return package


MODELS = {
    "daV2Small": ("DepthAnythingV2SmallF16", None, None),
    "da3": ("DA3Small", RELEASE_TAG, ASSET_NAME),
}
APPLE_REPOSITORY = "apple/coreml-depth-anything-v2-small"
APPLE_REVISION = "cfef6f6f2a70783dedc0bfae40cecbc2052285d3"


def download_apple_package(destination: Path, expected: dict[str, str]) -> None:
    """Download only manifest-listed files; reject truncation, HTML, or changed bytes."""
    package_name = MODELS["daV2Small"][0] + ".mlpackage"
    total = 0
    for name in sorted(expected):
        safe_parts(name)
        relative = urllib.parse.quote(package_name + "/" + name, safe="/")
        url = f"https://huggingface.co/{APPLE_REPOSITORY}/resolve/{APPLE_REVISION}/{relative}"
        target = destination.joinpath(*safe_parts(name))
        target.parent.mkdir(parents=True, exist_ok=True)
        # macOS system curl uses its trusted system certificate configuration; Python
        # builds do not necessarily ship a CA bundle. Never disable TLS verification.
        curl = "/usr/bin/curl" if Path("/usr/bin/curl").is_file() else shutil.which("curl")
        if curl is None:
            raise ValueError("curl is required to download the public Apple model with verified HTTPS.")
        subprocess.run([curl, "--disable", "--fail", "--location", "--silent", "--show-error",
                        "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "30",
                        "--max-time", "120", "--max-filesize", str(MAX_UNCOMPRESSED_BYTES),
                        "--output", str(target), url], check=True)
        total += target.stat().st_size
        if total > MAX_UNCOMPRESSED_BYTES:
            raise ValueError("Apple model exceeds the model package size limit.")
        if file_sha256(target) != expected[name]:
            raise ValueError(f"SHA256 mismatch: {name}")
    verify_package(destination, expected)


def rename_exclusive(source: Path, destination: Path) -> None:
    """Atomically publish a directory without replacing even an empty destination."""
    if sys.platform == "win32":
        os.rename(source, destination)  # Windows rename already refuses an existing target.
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename = libc.renamex_np
        rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(os.fsencode(source), os.fsencode(destination), 0x00000004)  # RENAME_EXCL
    elif sys.platform.startswith("linux") and hasattr(libc, "renameat2"):
        rename = libc.renameat2
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(-100, os.fsencode(source), -100, os.fsencode(destination), 1)  # AT_FDCWD / RENAME_NOREPLACE
    else:
        raise OSError(errno.ENOTSUP, "Atomic model installation requires exclusive rename support.")
    if result != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), str(destination))


def verify_existing(destination: Path, expected: dict[str, str]) -> None:
    try:
        verify_package(destination, expected)
    except (ValueError, OSError) as error:
        raise SystemExit(f"Existing model was preserved: {error}\nMove it aside yourself, then run fetch_model.py again.") from error


def install_package(verified: Path, destination: Path, expected: dict[str, str]) -> None:
    """Stage on the destination volume, verify, then publish with one exclusive rename."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=f".{destination.name}.install-", dir=destination.parent) as temporary:
        staged = Path(temporary) / "package"
        shutil.copytree(verified, staged)
        verify_package(staged, expected)
        try:
            rename_exclusive(staged, destination)
        except OSError as error:
            if error.errno not in {errno.EEXIST, errno.ENOTEMPTY}:
                raise
            # Another installer may have completed while this one was downloading.
            # Accept its exact verified result; preserve every other existing object.
            verify_existing(destination, expected)
        verify_package(destination, expected)


def fetch(name: str, destination: Path | None = None) -> None:
    resource, release_tag, asset_name = MODELS[name]
    package_name = resource + ".mlpackage"
    expected = expected_files(MODEL_DIRECTORY / (resource + ".manifest.json"))
    destination = (destination or MODEL_DIRECTORY / package_name).absolute()
    if destination.exists() or destination.is_symlink():
        verify_existing(destination, expected)
        print(f"Already verified: {destination}")
        return
    if name == "da3" and shutil.which("gh") is None:
        raise SystemExit("GitHub CLI (gh) is required; sign in with access to the private repository.")
    with tempfile.TemporaryDirectory(prefix="relight-depth-fetch-") as temporary:
        temporary = Path(temporary)
        if name == "daV2Small":
            verified = temporary / package_name
            try:
                download_apple_package(verified, expected)
            except (OSError, ValueError, subprocess.CalledProcessError) as error:
                raise SystemExit(f"Could not download verified Apple V2 model at {APPLE_REVISION}: {error}") from error
        else:
            command = ["gh", "release", "download", release_tag, "--repo", REPOSITORY,
                       "--pattern", asset_name, "--dir", str(temporary)]
            try:
                subprocess.run(command, check=True)
            except subprocess.CalledProcessError as error:
                raise SystemExit(f"Could not download {REPOSITORY}@{release_tag}. Check private repository access.") from error
            verify_archive_digest(temporary / asset_name)
            verified = extract_package(temporary / asset_name, temporary / "extracted", expected, package_name)
        install_package(verified, destination, expected)
    print(f"Installed and verified: {destination}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=["all", *MODELS], help="Default: all, or da3 when --destination is supplied")
    parser.add_argument("--destination", type=Path, help="Custom package path; defaults to da3 when --model is omitted")
    args = parser.parse_args()
    model = args.model or ("da3" if args.destination else "all")
    if model == "all":
        if args.destination: parser.error("--destination requires one explicit --model")
        for name in MODELS: fetch(name)
    else: fetch(model, args.destination)


if __name__ == "__main__":
    main()
