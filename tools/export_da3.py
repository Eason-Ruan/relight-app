#!/usr/bin/env python3
"""Export official DA3-Small's single-image depth path to a fixed Core ML model.

Python 3.12 + requirements-model.txt. Downloads only the pinned public upstream
source and checkpoint into .model-cache. Export does not assert iPhone/ANE speed.
The static specialization is checked against the untouched upstream depth path
before conversion. Source: https://github.com/ByteDance-Seed/Depth-Anything-3
Upstream license: Apache-2.0. Generated manifest records exact inputs and hashes.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import subprocess
import sys

APP = Path(__file__).resolve().parents[1]
CACHE = APP / ".model-cache"
SOURCE_REVISION = "3d835ec1a5802d64a8b8b15f817a1ab54809bfe4"
CHECKPOINT_REVISION = "e08cab65ca0ec38e7826075418411ab90cab4da3"
SOURCE_URL = "https://github.com/ByteDance-Seed/Depth-Anything-3.git"
MODEL_ID = "depth-anything/DA3-SMALL"
WIDTH, HEIGHT = 336, 252
os.environ.setdefault("HF_HOME", str(CACHE / "huggingface"))
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def source_tree() -> Path:
    source = CACHE / "Depth-Anything-3"
    CACHE.mkdir(parents=True, exist_ok=True)
    if not (source / ".git").exists():
        subprocess.run(["git", "clone", "--depth", "1", SOURCE_URL, str(source)], check=True)
    current = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip()
    if current != SOURCE_REVISION:
        subprocess.run(["git", "-C", str(source), "fetch", "--depth", "1", "origin", SOURCE_REVISION], check=True)
        subprocess.run(["git", "-C", str(source), "checkout", "--detach", SOURCE_REVISION], check=True)
    dirty = subprocess.check_output(["git", "-C", str(source), "status", "--porcelain", "--untracked-files=no"], text=True)
    if dirty.strip():
        raise RuntimeError("Pinned source has local edits; restore it before exporting.")
    sys.path.insert(0, str(source / "src"))
    return source


def load_upstream():
    import torch
    from depth_anything_3.cfg import create_object, load_config
    from depth_anything_3.registry import MODEL_REGISTRY
    from huggingface_hub import hf_hub_download
    from safetensors.torch import load_file

    checkpoint = Path(hf_hub_download(MODEL_ID, "model.safetensors", revision=CHECKPOINT_REVISION))
    net = create_object(load_config(MODEL_REGISTRY["da3-small"])).eval()
    state = load_file(str(checkpoint))
    state = {key.removeprefix("model."): value for key, value in state.items()}
    # The released checkpoint omits six parameters in unused ray-pyramid outputs
    # of this official source revision. Every depth/backbone parameter is required.
    allowed_missing = {f"head.scratch.output_conv2_aux.{level}.2.{kind}"
                       for level in (1, 2, 3) for kind in ("weight", "bias")}
    incompatible = net.load_state_dict(state, strict=False)
    if set(incompatible.missing_keys) - allowed_missing or incompatible.unexpected_keys:
        raise RuntimeError(f"Checkpoint/source mismatch: {incompatible}")
    net.export_ignored_auxiliary_keys = incompatible.missing_keys
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    return net, checkpoint


def make_static_model(net):
    import torch
    from torch import nn
    from torch.nn import functional as F

    class StaticDA3(nn.Module):
        """S=1 specialization of the official backbone and main DualDPT branch.

        All model weights and attention blocks are original. Fixed position grids
        are evaluated once; pose/ray branches do not contribute to depth/confidence.
        """
        def __init__(self):
            super().__init__()
            self.encoder = net.backbone.pretrained
            self.head = net.head
            self.register_buffer("mean", torch.tensor([.485, .456, .406]).view(1, 3, 1, 1))
            self.register_buffer("std", torch.tensor([.229, .224, .225]).view(1, 3, 1, 1))
            with torch.no_grad():
                tokens = torch.cat([self.encoder.cls_token, self.encoder.patch_embed(torch.zeros(1, 3, HEIGHT, WIDTH))], dim=1)
                # Upstream argument names are w/h, but the callers pass tensor H/W.
                self.register_buffer("positions", self.encoder.interpolate_pos_encoding(tokens, HEIGHT, WIDTH).detach())
                local, global_ = self.encoder._prepare_rope(1, 1, HEIGHT, WIDTH, torch.device("cpu"))
                self.register_buffer("local_rope", local[:, 0])
                self.register_buffer("global_rope", global_[:, 0])
                for index, channels in enumerate([48, 96, 192, 384]):
                    embedding = self.head._add_pos_embed(torch.zeros(1, channels, HEIGHT // 14, WIDTH // 14), WIDTH, HEIGHT)
                    self.register_buffer(f"head_position_{index}", embedding)
                self.register_buffer("final_position", self.head._add_pos_embed(torch.zeros(1, 32, HEIGHT, WIDTH), WIDTH, HEIGHT))

        def forward(self, image):
            normalized = (image - self.mean) / self.std
            x = torch.cat([self.encoder.cls_token, self.encoder.patch_embed(normalized)], dim=1) + self.positions
            local = x
            features = []
            for index, block in enumerate(self.encoder.blocks):
                if index == self.encoder.alt_start:
                    x = torch.cat([self.encoder.camera_token[:, :1], x[:, 1:]], dim=1)
                global_attention = index >= self.encoder.alt_start and index % 2 == 1
                position = None if index < self.encoder.rope_start else (self.global_rope if global_attention else self.local_rope)
                x = block(x, pos=position)
                if not global_attention:
                    local = x
                if index in (5, 7, 9, 11):
                    feature = torch.cat([local, self.encoder.norm(x)], dim=-1)[:, 1:]
                    features.append(feature)
            pyramid = []
            for index, feature in enumerate(features):
                feature = self.head.norm(feature).permute(0, 2, 1).reshape(1, 768, HEIGHT // 14, WIDTH // 14)
                feature = self.head.projects[index](feature) + getattr(self, f"head_position_{index}")
                pyramid.append(self.head.resize_layers[index](feature))
            scratch = self.head.scratch
            l1 = scratch.layer1_rn(pyramid[0])
            l2 = scratch.layer2_rn(pyramid[1])
            l3 = scratch.layer3_rn(pyramid[2])
            l4 = scratch.layer4_rn(pyramid[3])
            fused = scratch.refinenet4(l4, size=l3.shape[2:])
            fused = scratch.refinenet3(fused, l3, size=l2.shape[2:])
            fused = scratch.refinenet2(fused, l2, size=l1.shape[2:])
            fused = scratch.refinenet1(fused, l1)
            fused = scratch.output_conv1(fused)
            fused = F.interpolate(fused, size=(HEIGHT, WIDTH), mode="bilinear", align_corners=True)
            logits = scratch.output_conv2(fused + self.final_position)
            return torch.exp(logits[:, 0]), torch.exp(logits[:, 1]) + 1

    return StaticDA3().eval()


def validation_images(source: Path, extra: list[str]):
    import numpy as np
    import torch
    from PIL import Image

    candidates = [Path(item) for item in extra]
    if not candidates:
        candidates = sorted(path for path in (source / "assets" / "examples").rglob("*")
                            if path.suffix.lower() in {".jpg", ".jpeg", ".png"})[:3]
    if not candidates:
        raise RuntimeError("No real validation images found; supply --image paths.")
    samples = []
    for path in candidates:
        image = Image.open(path).convert("RGB").resize((WIDTH, HEIGHT), Image.Resampling.BILINEAR)
        tensor = torch.from_numpy(np.asarray(image).copy()).permute(2, 0, 1).unsqueeze(0).float() / 255
        samples.append((path, image, tensor))
    return samples


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=APP / "modules/spatial-relight/ios/Resources/Models/DA3Small.mlpackage")
    parser.add_argument("--image", action="append", default=[])
    parser.add_argument("--precision", choices=["fp16", "fp32"], default="fp16")
    args = parser.parse_args()
    source = source_tree()
    import coremltools as ct
    import numpy as np
    import torch

    net, checkpoint = load_upstream()
    samples = validation_images(source, args.image)
    references = []
    with torch.inference_mode():
        for path, image, tensor in samples:
            normalized = (tensor - tensor.new_tensor([.485, .456, .406]).view(1, 3, 1, 1)) / tensor.new_tensor([.229, .224, .225]).view(1, 3, 1, 1)
            # Official backbone/head untouched, single-view API path without pose estimation.
            features, _ = net.backbone(normalized.unsqueeze(1), ref_view_strategy="first", export_feat_layers=[])
            output = net.head(features, HEIGHT, WIDTH, patch_start_idx=0)
            references.append((output.depth[:, 0].clone(), output.depth_conf[:, 0].clone()))
        specialized = make_static_model(net)
        specialization_errors = []
        for (_, _, tensor), reference in zip(samples, references):
            output = specialized(tensor)
            errors = [float((actual - expected).abs().max()) for actual, expected in zip(output, reference)]
            for actual, expected in zip(output, reference):
                torch.testing.assert_close(actual, expected, rtol=2e-5, atol=1e-4)
            specialization_errors.append(errors)
        traced = torch.jit.trace(specialized, samples[0][2], strict=True)
        for (_, _, tensor), reference in zip(samples, references):
            for actual, expected in zip(traced(tensor), reference):
                torch.testing.assert_close(actual, expected, rtol=2e-5, atol=1e-4)
    print("Upstream/static/trace parity passed", specialization_errors, flush=True)
    model = ct.convert(
        traced, convert_to="mlprogram", minimum_deployment_target=ct.target.iOS18,
        inputs=[ct.ImageType(name="image", shape=(1, 3, HEIGHT, WIDTH), scale=1 / 255, color_layout=ct.colorlayout.RGB)],
        outputs=[ct.TensorType(name="depth", dtype=np.float32), ct.TensorType(name="confidence", dtype=np.float32)],
        compute_precision=ct.precision.FLOAT16 if args.precision == "fp16" else ct.precision.FLOAT32,
    )
    model.author = "DA3: ByteDance Seed; fixed mobile export: TypeGPU Relighting"
    model.license = "Apache-2.0; upstream attribution and license in DA3Small.manifest.json"
    model.short_description = "DA3-Small relative depth + uncalibrated confidence; RGB 336x252"
    model.user_defined_metadata.update({"da3.model_version": f"DA3-Small {CHECKPOINT_REVISION[:8]} 336x252 {args.precision}", "da3.source_revision": SOURCE_REVISION, "da3.checkpoint_revision": CHECKPOINT_REVISION})
    args.output.parent.mkdir(parents=True, exist_ok=True)
    model.save(str(args.output))
    fixture = CACHE / "validation-fixtures"
    fixture.mkdir(exist_ok=True)
    for index, ((path, image, _), reference) in enumerate(zip(samples, references)):
        image.save(fixture / f"sample-{index}.png")
        np.savez(fixture / f"sample-{index}.npz", depth=reference[0].numpy(), confidence=reference[1].numpy())
    manifest = {
        "source_url": SOURCE_URL, "source_revision": SOURCE_REVISION,
        "model_id": MODEL_ID, "checkpoint_revision": CHECKPOINT_REVISION,
        "checkpoint_sha256": sha256(checkpoint), "license": "Apache-2.0",
        "missing_checkpoint_keys_in_unused_ray_branch": net.export_ignored_auxiliary_keys,
        "license_url": "https://github.com/ByteDance-Seed/Depth-Anything-3/blob/" + SOURCE_REVISION + "/LICENSE",
        "input": {"name": "image", "width": WIDTH, "height": HEIGHT, "color": "RGB", "normalization": "ImageType 1/255 then one in-graph ImageNet normalization"},
        "output": {"depth": "relative direct depth, not inverse depth or meters", "confidence": "exp(logit)+1, not probability"},
        "precision": args.precision, "minimum_os": "iOS18",
        "packages": {name: importlib.metadata.version(name) for name in ["torch", "coremltools", "numpy", "safetensors"]},
        "validation_images": [{"path": str(path.relative_to(source)) if path.is_relative_to(source) else path.name, "sha256": sha256(path)} for path, _, _ in samples],
        "static_trace_max_absolute_errors": specialization_errors,
        "package_files": {str(path.relative_to(args.output)): sha256(path) for path in sorted(args.output.rglob("*")) if path.is_file()},
        "device_validation": "Not performed. Run tools/validate_da3.py on host and measure this application on a supported iPhone with Instruments; host results do not prove ANE placement or FPS.",
    }
    manifest_path = args.output.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"Saved {args.output}\nManifest {manifest_path}\nFixtures {fixture}", flush=True)


if __name__ == "__main__":
    main()
