#!/usr/bin/env python3
"""Fetch the pinned private-release model and verify every file before installing.

Requires authenticated GitHub CLI access to Eason-Ruan/relight-app.
Python standard library only; model conversion dependencies are not required.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tempfile
import zipfile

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


MODELS = {"da3": ("DA3Small", RELEASE_TAG, ASSET_NAME)}


def fetch(name: str, destination: Path | None = None) -> None:
    resource, release_tag, asset_name = MODELS[name]
    package_name = resource + ".mlpackage"
    expected = expected_files(MODEL_DIRECTORY / (resource + ".manifest.json"))
    destination = (destination or MODEL_DIRECTORY / package_name).absolute()
    if destination.exists() or destination.is_symlink():
        try:
            verify_package(destination, expected)
        except ValueError as error:
            raise SystemExit(f"Existing model was preserved: {error}\nMove it aside yourself, then run fetch_model.py again.") from error
        print(f"Already verified: {destination}")
        return
    if shutil.which("gh") is None:
        raise SystemExit("GitHub CLI (gh) is required; sign in with access to the private repository.")
    with tempfile.TemporaryDirectory(prefix="relight-depth-fetch-") as temporary:
        temporary = Path(temporary)
        command = ["gh", "release", "download", release_tag, "--repo", REPOSITORY,
                   "--pattern", asset_name, "--dir", str(temporary)]
        try:
            subprocess.run(command, check=True)
        except subprocess.CalledProcessError as error:
            raise SystemExit(f"Could not download {REPOSITORY}@{release_tag}. Check private repository access.") from error
        verify_archive_digest(temporary / asset_name)
        verified = extract_package(temporary / asset_name, temporary / "extracted", expected, package_name)
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copytree(verified, destination)
        except FileExistsError as error:
            raise SystemExit(f"Destination appeared during download and was preserved: {destination}") from error
        verify_package(destination, expected)
    print(f"Installed and verified: {destination}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=["all", *MODELS], default="da3")
    parser.add_argument("--destination", type=Path, help="Requires one --model; otherwise installs in Resources/Models")
    args = parser.parse_args()
    if args.model == "all":
        if args.destination: parser.error("--destination requires --model da3")
        for name in MODELS: fetch(name)
    else: fetch(args.model, args.destination)


if __name__ == "__main__":
    main()
