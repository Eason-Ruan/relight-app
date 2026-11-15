"""Fetch the pinned WebGPU weights or verify and bundle them for the technical demo."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from fetch_model import file_sha256

ASSETS = Path(__file__).resolve().parents[1] / "assets" / "depthart"


def verify(path, digest):
    if not path.is_file() or file_sha256(path) != digest:
        raise SystemExit(f"Missing or invalid {path.name}. Run pnpm models:fetch.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["fetch", "bundle"])
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if (args.action == "bundle") != bool(args.output):
        parser.error("--output is required only for bundle")
    manifest = json.loads((ASSETS / "manifest.json").read_text())
    for name, digest in manifest["files"].items():
        path = ASSETS / name
        if args.action == "fetch" and (not path.is_file() or file_sha256(path) != digest):
            url = f"https://huggingface.co/{manifest['repository']}/resolve/{manifest['revision']}/{name}"
            with tempfile.TemporaryDirectory(dir=ASSETS, prefix=".fetch-") as directory:
                staged = Path(directory) / name
                subprocess.run(["curl", "--fail", "--location", "--retry", "3",
                                "--silent", "--show-error", "--output", str(staged), url], check=True)
                verify(staged, digest)
                os.replace(staged, path)
        verify(path, digest)
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
        for name in [*manifest["files"], "LICENSE", "NOTICE", "manifest.json"]:
            shutil.copy2(ASSETS / name, args.output / name)
    print(f"Verified {len(manifest['files'])} DepthART models at {manifest['revision']}")


if __name__ == "__main__":
    main()
