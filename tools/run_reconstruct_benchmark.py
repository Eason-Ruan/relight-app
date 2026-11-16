#!/usr/bin/env python3
"""Launch the installed iPhone benchmark and retrieve its incremental JSON.

The default run measures all seven matched variants in all three lamp groups
for 60 seconds each. The app must be a build containing the native benchmark
entry point and bundled DepthART Small/Base/Large assets. Camera capture is
optional: pass an absolute on-device replay directory with --replay.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import uuid


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", required=True, help="devicectl device identifier or name")
    parser.add_argument("--bundle", required=True, help="installed app bundle identifier")
    parser.add_argument("--output", type=Path, default=Path("output/reconstruct-benchmark-performance.json"))
    parser.add_argument("--report-source", default="Documents/ReconstructBenchmark/performance.json", help="report path inside the app data container")
    parser.add_argument("--replay", help="absolute on-device replay directory; otherwise the app chooses recorded or deterministic input")
    parser.add_argument("--smoke-seconds", type=float, help="explicit short smoke phase, labelled invalid for the required sweep")
    parser.add_argument("--variant", action="append", choices=[
        *(f"{pipeline}-depthart{size}-matched" for pipeline in ("typegpu", "typegpuMetal") for size in ("Small", "Base", "Large")),
        "coremlMetal-daV2Small-matched"], help="limit a follow-up run to this variant; repeatable")
    parser.add_argument("--group", action="append", choices=["onePoint", "threeMixed", "eightArea"],
                        help="limit a follow-up run to this lamp group; repeatable")
    parser.add_argument("--warmup-seconds", type=float, default=5)
    parser.add_argument("--timeout", type=float, default=4500)
    parser.add_argument("--poll-seconds", type=float, default=10)
    args = parser.parse_args()
    if args.smoke_seconds is not None and args.smoke_seconds <= 0:
        parser.error("--smoke-seconds must be positive")
    if not 1 <= args.poll_seconds <= 60 or args.timeout <= 0 or args.warmup_seconds <= 0:
        parser.error("poll must be 1...60 seconds; timeout and warmup must be positive")
    run_id = str(uuid.uuid4())
    launch_args = ["-ReconstructBenchmark", "-ReconstructBenchmarkRunID", run_id,
                   "-ReconstructBenchmarkWarmupSeconds", str(args.warmup_seconds)]
    if args.variant:
        launch_args += ["-ReconstructVariants", ",".join(args.variant)]
    if args.group:
        launch_args += ["-ReconstructLampGroups", ",".join(args.group)]
    if args.replay:
        launch_args += ["-ReconstructBenchmarkReplay", args.replay]
    if args.smoke_seconds is not None:
        launch_args += ["-ReconstructBenchmarkSeconds", str(args.smoke_seconds)]
    command = ["xcrun", "devicectl", "device", "process", "launch", "--device", args.device,
               "--terminate-existing", args.bundle, "--", *launch_args]
    subprocess.run(command, check=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + args.timeout
    previous_count = -1
    with tempfile.TemporaryDirectory(prefix="relight-benchmark-") as temporary:
        attempt = 0
        while time.monotonic() < deadline:
            attempt += 1
            candidate = Path(temporary) / f"performance-{attempt}.json"
            copy = ["xcrun", "devicectl", "device", "copy", "from", "--device", args.device,
                    "--source", args.report_source, "--destination", str(candidate),
                    "--domain-type", "appDataContainer", "--domain-identifier", args.bundle, "--timeout", "30"]
            result = subprocess.run(copy, capture_output=True, text=True, timeout=45)
            report = None
            if result.returncode == 0 and candidate.is_file():
                try:
                    report = json.loads(candidate.read_text())
                except (OSError, ValueError):
                    pass
            # An earlier completed sweep must never be mistaken for this launch.
            if report and report.get("runID") == run_id:
                temporary_output = args.output.with_suffix(args.output.suffix + ".partial")
                temporary_output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
                temporary_output.replace(args.output)
                count = len(report.get("runs", []))
                if count != previous_count:
                    previous_count = count
                    print(f"{count}/{report.get('caseCount')} cases saved to {args.output}", flush=True)
                if report.get("finished"):
                    failed = [row for row in report.get("runs", []) if row.get("status") != "complete" or not row.get("validMeasurement")]
                    print(f"Finished: {count} cases, {len(failed)} invalid/failed; report={args.output}", flush=True)
                    if not (args.smoke_seconds or args.variant or args.group) and not report.get("requiredSweepCompleted"):
                        print("Required physical-device 21×60s sweep was not completed; inspect the JSON diagnostics.", file=sys.stderr)
                        return 2
                    return 0 if not failed else 2
            time.sleep(min(args.poll_seconds, max(0, deadline - time.monotonic())))
    print(f"Timed out; any retrieved partial results remain at {args.output}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
