#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Click-to-select for Hint Mate: one image and some clicks in, one mask out.

--backend sam2       Meta SAM 2.1 (small), from the checkpoint the Models page downloads (vfms/sam2).
                     Needs the Python package "sam2" in the engine environment.
--backend sam3       Meta SAM 3: describe the subject in words (--text "the person in red"). The checkpoints are
                     gated on Hugging Face: ask for access to facebook/sam3 and give the app your token (or
                     sign in once with hf auth login). Needs the Python package "sam3" (Python 3.12+, PyTorch 2.7+).
                     Licence: SAM License (commercial use allowed with its conditions).
--backend synthetic  A disc around the clicks. Used by the automated tests only.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import cv2
import numpy as np

CONFIG = "configs/sam2.1/sam2.1_hiera_s.yaml"
CHECKPOINT = "sam2.1_hiera_small.pt"


def synthetic(img: np.ndarray, pts: np.ndarray, labels: np.ndarray, box) -> np.ndarray:
    h, w = img.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    pos = pts[labels == 1]
    mask = np.zeros((h, w), bool)
    r = 0.18 * min(h, w)
    for x, y in pos:
        mask |= (xx - x) ** 2 + (yy - y) ** 2 <= r * r
    for x, y in pts[labels == 0]:
        mask &= (xx - x) ** 2 + (yy - y) ** 2 > (0.05 * min(h, w)) ** 2
    if box is not None:
        x0, y0, x1, y1 = box
        mask |= (xx >= x0) & (xx <= x1) & (yy >= y0) & (yy <= y1)
    return mask


def to_np(x) -> np.ndarray:
    """Tensors and arrays alike, as a numpy array on the CPU."""
    if hasattr(x, "detach"):
        x = x.detach()
    if hasattr(x, "cpu"):
        x = x.cpu()
    if hasattr(x, "float") and not isinstance(x, np.ndarray):
        x = x.float()
    return np.asarray(x)


def pick_instances(masks: np.ndarray, scores: np.ndarray, floor: float = 0.5) -> np.ndarray:
    """SAM 3 finds every instance of the concept. Keep the ones it is sure about (or the best one), as one mask."""
    m = masks
    while m.ndim > 3:
        m = m[:, 0]  # (N, 1, H, W) -> (N, H, W)
    if m.ndim == 2:
        m = m[None]
    sc = np.asarray(scores, np.float32).reshape(-1)
    if m.shape[0] == 0:
        raise SystemExit("error: SAM 3 found nothing that matches that description in this frame. Try other words, or move to another frame.")
    keep = sc >= floor
    if not keep.any():
        keep = np.zeros_like(keep); keep[int(np.argmax(sc))] = True
    return (m[keep] > 0.5).any(axis=0)


def sam3(img: np.ndarray, text: str) -> np.ndarray:
    try:
        from PIL import Image
        from sam3.model_builder import build_sam3_image_model  # type: ignore
        from sam3.model.sam3_image_processor import Sam3Processor  # type: ignore
    except ImportError as e:
        raise SystemExit(f"error: the Python package for SAM 3 is missing ({e.name}). Install it from https://github.com/facebookresearch/sam3 (Python 3.12+, PyTorch 2.7+), in the engine environment")
    try:
        model = build_sam3_image_model()
        processor = Sam3Processor(model)
        state = processor.set_image(Image.fromarray(img))
        out = processor.set_text_prompt(state=state, prompt=text)
    except SystemExit:
        raise
    except Exception as e:
        msg = str(e)
        if re.search(r"gated|401|403|Access to model|not authenticated|login", msg, re.I):
            raise SystemExit("error: SAM 3 needs access to the gated model facebook/sam3 on Hugging Face. Ask for access there, save your Hugging Face token on the Models page (Hugging Face access), and try again.")
        raise
    mask = pick_instances(to_np(out["masks"]), to_np(out["scores"]))
    del processor, model
    return mask


def sam2(engine_dir: Path, img: np.ndarray, pts: np.ndarray, labels: np.ndarray, box) -> np.ndarray:
    try:
        import torch
        from sam2.build_sam import build_sam2  # type: ignore
        from sam2.sam2_image_predictor import SAM2ImagePredictor  # type: ignore
    except ImportError as e:  # the message is shown to the person
        raise SystemExit(f"error: the Python package for SAM 2 is missing ({e.name}). Run: pip install sam2   (in the engine environment)")
    ckpt = engine_dir / "vfms" / "sam2" / CHECKPOINT
    if not ckpt.is_file():
        raise SystemExit(f"error: SAM 2 weights are missing: {ckpt}. Open Models and download Meta SAM 2.1 (small).")
    if not torch.cuda.is_available():
        raise SystemExit("error: requires a CUDA GPU for SAM 2.")
    predictor = SAM2ImagePredictor(build_sam2(CONFIG, str(ckpt), device="cuda"))
    with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
        predictor.set_image(img)
        masks, scores, _ = predictor.predict(
            point_coords=pts if len(pts) else None,
            point_labels=labels if len(pts) else None,
            box=np.array(box, np.float32) if box is not None else None,
            multimask_output=len(pts) == 1 and box is None,  # one click is ambiguous: let the model offer parts and wholes
        )
    return masks[int(np.argmax(scores))].astype(bool)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--image", required=True)
    ap.add_argument("--points", required=True, help='JSON list of {"x":0..1,"y":0..1,"label":1|0}')
    ap.add_argument("--box", default="null", help="JSON [x0,y0,x1,y1] in 0..1 or null")
    ap.add_argument("--out", required=True)
    ap.add_argument("--engine_dir", default=".")
    ap.add_argument("--text", default="", help="describe the subject (sam3)")
    ap.add_argument("--backend", choices=("sam2", "sam3", "synthetic"), default="sam2")
    a = ap.parse_args(argv)
    img = cv2.imread(a.image, cv2.IMREAD_COLOR)
    if img is None:
        print("error: the frame could not be read", flush=True)
        return 1
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    h, w = img.shape[:2]
    pl = json.loads(a.points)
    pts = np.array([[p["x"] * w, p["y"] * h] for p in pl], np.float32).reshape(-1, 2)
    labels = np.array([int(p["label"]) for p in pl], np.int32)
    b = json.loads(a.box)
    box = [b[0] * w, b[1] * h, b[2] * w, b[3] * h] if b else None
    text = a.text.strip()
    if len(pts) == 0 and box is None and not text:
        print("error: click the subject first", flush=True)
        return 1
    try:
        if text and a.backend == "synthetic":
            yy, xx = np.mgrid[0:h, 0:w]
            mask = (xx - w / 2) ** 2 + (yy - h / 2) ** 2 <= (0.25 * min(h, w)) ** 2  # stand-in: a disc in the middle
        elif a.backend == "sam3":
            mask = sam3(img, text)
        elif a.backend == "synthetic":
            mask = synthetic(img, pts, labels, box)
        else:
            mask = sam2(Path(a.engine_dir), img, pts, labels, box)
    except SystemExit as e:
        print(str(e), flush=True)
        return 1
    finally:
        torch = sys.modules.get("torch")
        if torch is not None and torch.cuda.is_available():  # hand the card back; the process ends right after anyway
            import gc
            gc.collect(); torch.cuda.empty_cache()
    cv2.imwrite(a.out, mask.astype(np.uint8) * 255)
    print(f"[segment] coverage {mask.mean():.4f}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
