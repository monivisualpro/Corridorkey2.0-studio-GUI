#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Keyframed hint video: paint a hint on a few frames, let the motion of the picture carry it to the rest.

Between two keyframes the mask is carried forward from the first and backward from the second along
dense optical flow (OpenCV Farneback), and the two are blended by distance. Before the first and after
the last keyframe it is carried one way. No model and no GPU are needed. It follows ordinary motion; it
does not understand objects, so check the result and add a keyframe where it drifts.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

FLOW_EDGE = 480


def read_frames(ffmpeg: str, video: str, w: int, h: int):
    p = subprocess.Popen([ffmpeg, "-v", "error", "-i", video, "-vf", f"scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "gray", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    size = w * h
    out = []
    try:
        while True:
            b = p.stdout.read(size)  # type: ignore[union-attr]
            if len(b) < size:
                break
            out.append(np.frombuffer(b, np.uint8).reshape(h, w))
    finally:
        p.stdout.close()  # type: ignore[union-attr]
        p.wait()
    return out


def flow(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Motion that explains a(q) ~ b(q + flow(q))."""
    return cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 5, 15, 5, 7, 1.5, cv2.OPTFLOW_FARNEBACK_GAUSSIAN)


def warp(mask: np.ndarray, fl: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    return cv2.remap(mask, gx + fl[..., 0], gy + fl[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def crisp(m: np.ndarray) -> np.ndarray:
    """Interpolation blurs the edge a little each step; steepen it again."""
    return np.clip((m - 0.5) * 2.0 + 0.5, 0.0, 1.0)


def interior_flow(f: np.ndarray, mask: np.ndarray, r: int = 6, sigma: float = 10.0) -> np.ndarray:
    """Near the edge of the mask the measured motion is a mix of subject and background, which makes edges lag.
    Replace it, in a band around the mask, by the motion of the mask's interior spread outwards."""
    hard = (mask > 0.5).astype(np.uint8)
    k = np.ones((2 * r + 1, 2 * r + 1), np.uint8)
    inner = cv2.erode(hard, k).astype(np.float32)
    if inner.sum() < 10:
        return f
    region = cv2.dilate(hard, k).astype(np.float32)
    num = cv2.GaussianBlur(f * inner[..., None], (0, 0), sigma)
    den = np.maximum(cv2.GaussianBlur(inner, (0, 0), sigma), 1e-3)[..., None]
    soft = cv2.GaussianBlur(region, (0, 0), 2)[..., None]
    return f * (1 - soft) + (num / den) * soft


def carry(gray, start: int, stop: int, mask: np.ndarray) -> dict[int, np.ndarray]:
    """Mask at `start` carried to every frame up to `stop` (either direction). Returns frame -> float mask."""
    step = 1 if stop >= start else -1
    out = {start: mask}
    cur = mask
    for t in range(start, stop, step):
        n = t + step
        # we want cur_next(q) = cur(q + f(q)), with g_next(q) ~ g_cur(q + f(q)): the flow is computed from next to current
        f = flow(gray[n], gray[t])
        rough = warp(cur, f)  # where the mask will be, to know which motion belongs to it
        cur = crisp(warp(cur, interior_flow(f, rough)))
        out[n] = cur
    return out


def propagate(gray, keys: dict[int, np.ndarray]) -> list[np.ndarray]:
    n = len(gray)
    order = sorted(keys)
    result: list[np.ndarray | None] = [None] * n
    first, last = order[0], order[-1]
    for t, m in carry(gray, first, 0, keys[first]).items():
        result[t] = m
    for t, m in carry(gray, last, n - 1, keys[last]).items():
        result[t] = m
    for a, b in zip(order, order[1:]):
        fwd = carry(gray, a, b, keys[a])
        bwd = carry(gray, b, a, keys[b])
        for t in range(a, b + 1):
            w = (t - a) / max(1, b - a)
            result[t] = (1 - w) * fwd[t] + w * bwd[t]
    return result  # type: ignore[return-value]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--video", required=True)
    ap.add_argument("--keyframes", required=True, help='JSON [{"frame": 0, "mask": "a.png"}, ...] (0-based frames)')
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, required=True)
    ap.add_argument("--height", type=int, required=True)
    ap.add_argument("--fps", type=float, default=24)
    ap.add_argument("--ffmpeg_bin", default="ffmpeg")
    a = ap.parse_args(argv)

    s = min(1.0, FLOW_EDGE / max(a.width, a.height))
    fw, fh = max(8, int(round(a.width * s))), max(8, int(round(a.height * s)))
    gray = read_frames(a.ffmpeg_bin, a.video, fw, fh)
    if not gray:
        print("error: the video has no frames", flush=True)
        return 1
    keys: dict[int, np.ndarray] = {}
    for k in json.loads(a.keyframes):
        img = cv2.imread(k["mask"], cv2.IMREAD_GRAYSCALE)
        if img is None:
            print(f"error: keyframe mask {k['mask']} could not be read", flush=True)
            return 1
        f = int(k["frame"])
        if not 0 <= f < len(gray):
            print(f"error: keyframe {f + 1} is outside the clip ({len(gray)} frames)", flush=True)
            return 1
        keys[f] = cv2.resize(img, (fw, fh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    if not keys:
        print("error: add at least one keyframe", flush=True)
        return 1

    masks = propagate(gray, keys)
    enc = subprocess.Popen([a.ffmpeg_bin, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{a.width}x{a.height}", "-r", str(a.fps), "-i", "-",
                            "-vf", "format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-movflags", "+faststart", a.out], stdin=subprocess.PIPE)
    for i, m in enumerate(masks):
        full = cv2.resize(m, (a.width, a.height), interpolation=cv2.INTER_LINEAR) if (fw, fh) != (a.width, a.height) else m
        enc.stdin.write((np.clip(full, 0, 1) * 255.0 + 0.5).astype(np.uint8).tobytes())  # type: ignore[union-attr]
        if i % 20 == 0:
            print(f"[propagate] frame {i + 1}/{len(masks)}", flush=True)
    enc.stdin.close()  # type: ignore[union-attr]
    enc.wait()
    print(f"[propagate] wrote {len(masks)} frames from {len(keys)} keyframe(s)", flush=True)
    return 0 if enc.returncode == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
