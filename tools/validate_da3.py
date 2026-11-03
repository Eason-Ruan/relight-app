#!/usr/bin/env python3
"""Compare Core ML outputs to exported official PyTorch fixtures on this Mac.

This is a numerical check only, not a claimed iPhone benchmark. Requires a macOS
host able to execute Core ML. No depth scale alignment is applied to hide drift.
"""
import argparse
import json
from pathlib import Path
import time

import coremltools as ct
import numpy as np
from PIL import Image

APP = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, default=APP / "modules/spatial-relight/ios/Resources/Models/DA3Small.mlpackage")
    parser.add_argument("--fixtures", type=Path, default=APP / ".model-cache/validation-fixtures")
    parser.add_argument("--compute", choices=["cpu", "cpu-ne", "all"], default="cpu-ne")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    units = {"cpu": ct.ComputeUnit.CPU_ONLY, "cpu-ne": ct.ComputeUnit.CPU_AND_NE, "all": ct.ComputeUnit.ALL}
    model = ct.models.MLModel(str(args.model), compute_units=units[args.compute])
    rows = []
    fixtures = sorted(args.fixtures.glob("sample-*.npz"))
    if not fixtures:
        raise RuntimeError("No fixtures; run export_da3.py first.")
    passed = True
    for fixture in fixtures:
        expected = np.load(fixture)
        image = Image.open(fixture.with_suffix(".png")).convert("RGB")
        start = time.perf_counter()
        predicted = model.predict({"image": image})
        row = {"sample": fixture.stem, "host_prediction_ms": (time.perf_counter() - start) * 1000}
        for key in ["depth", "confidence"]:
            reference = expected[key].astype(np.float32)
            output = np.asarray(predicted[key], dtype=np.float32)
            finite = bool(np.isfinite(output).all())
            if output.shape != reference.shape:
                raise RuntimeError(f"{key} shape mismatch: {output.shape} vs {reference.shape}")
            relative = np.abs(output - reference) / np.maximum(np.abs(reference), 1e-5)
            metrics = {"finite": finite, "mean_relative_error": float(relative.mean()), "p95_relative_error": float(np.percentile(relative, 95)), "max_absolute_error": float(np.max(np.abs(output - reference)))}
            metrics["passed"] = finite and metrics["mean_relative_error"] <= .02 and metrics["p95_relative_error"] <= .05
            passed = passed and metrics["passed"]
            row[key] = metrics
        rows.append(row)
    result = {"host_only": True, "compute_policy": args.compute, "actual_ane_placement": "unverified; inspect on-device Core ML Instruments", "passed": passed, "samples": rows}
    text = json.dumps(result, indent=2)
    print(text)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text + "\n")
    raise SystemExit(0 if passed else 1)


if __name__ == "__main__":
    main()
