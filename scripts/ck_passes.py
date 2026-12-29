#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compositing passes for Corridorkey2.0 studio-GUI: depth, normal, AO, flat colour, specular.

Runs next to the CorridorKey engine and uses the Python environment of the engine.
The geometry comes from MoGe-2 ViT-B (normal), which CorridorKey already downloads for
its own features (``vfms/moge/model.pt``). Everything else is plain numpy / OpenCV:

* depth      MoGe depth (model units, metric-scaled), normalised over the whole clip
* normal     MoGe normals, camera space, OpenGL or DirectX convention
* ao         screen-space ambient occlusion computed from the depth and normals
* flat       flat colour: the lighting that the surface orientation explains is divided out
* specular   highlights: a top-hat of the smallest colour channel (bright and small = shine)

``--backend synthetic`` replaces the model with an analytic scene (a sphere in front of a
wall). It exists for the automated tests and is not offered in the app.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import zlib
from dataclasses import dataclass
from pathlib import Path

os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")
import cv2  # noqa: E402
import numpy as np  # noqa: E402

VERSION = "1.0"
PASSES = ("depth", "normal", "ao", "flat", "specular", "roughness", "metallic")
AI_ONLY = ("roughness", "metallic")
DA2_SIZES = ("small", "base", "large")


# ------------------------------------------------------------------ colour
def srgb_to_linear(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4).astype(np.float32)


def linear_to_srgb(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055).astype(np.float32)


def luminance(lin: np.ndarray) -> np.ndarray:
    return (0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]).astype(np.float32)


# ---------------------------------------------------------------- geometry
@dataclass
class Geometry:
    depth: np.ndarray  # (H, W) float32, non-finite or <= 0 where unknown
    normal: np.ndarray | None  # (H, W, 3) camera space, OpenCV axes (x right, y down, z forward)
    K: tuple[float, float, float, float]  # fx, fy, cx, cy in pixels


def fill_invalid_depth(depth: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Replace unknown depth (sky, masked areas) by the far end of what is known."""
    valid = np.isfinite(depth) & (depth > 0)
    if not valid.any():
        return np.ones_like(depth, dtype=np.float32), valid
    far = float(np.percentile(depth[valid], 99.5))
    return np.where(valid, depth, far).astype(np.float32), valid


def depth_to_points(depth: np.ndarray, K: tuple[float, float, float, float]) -> np.ndarray:
    fx, fy, cx, cy = K
    h, w = depth.shape
    u = (np.arange(w, dtype=np.float32) + 0.5 - cx) / fx
    v = (np.arange(h, dtype=np.float32) + 0.5 - cy) / fy
    return np.stack([u[None, :] * depth, v[:, None] * depth, depth], axis=-1).astype(np.float32)


def normals_from_depth(depth: np.ndarray, K: tuple[float, float, float, float]) -> np.ndarray:
    """Surface normals from the neighbours of every point (used when the model gives none)."""
    p = depth_to_points(depth, K)
    dx = np.gradient(p, axis=1)
    dy = np.gradient(p, axis=0)
    n = np.cross(dx, dy)
    return finalize_normal(n, np.ones(depth.shape, bool))


def finalize_normal(n: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Unit length, facing the camera (z < 0 in OpenCV axes). Unknown pixels face the camera."""
    n = n.astype(np.float32).copy()
    ln = np.linalg.norm(n, axis=-1, keepdims=True)
    ok = (ln[..., 0] > 1e-6) & valid
    n = np.where(ok[..., None], n / np.maximum(ln, 1e-6), np.array([0, 0, -1], np.float32))
    flip = n[..., 2] > 0
    n[flip] *= -1
    return n.astype(np.float32)


def encode_normal(n: np.ndarray, convention: str) -> np.ndarray:
    """RGB in 0..1. OpenGL: x right, y up, z toward the viewer. DirectX: the green channel is flipped."""
    x, y, z = n[..., 0], n[..., 1], -n[..., 2]
    g = -y if convention == "opengl" else y
    return (np.stack([x, g, z], axis=-1) * 0.5 + 0.5).astype(np.float32)


# --------------------------------------------------------------------- AO
def ambient_occlusion(depth: np.ndarray, K: tuple[float, float, float, float], normal: np.ndarray, radius: float = 0.1,
                      strength: float = 1.0, samples: int = 24, bias: float = 0.05, long_edge: int = 640) -> np.ndarray:
    """Screen-space ambient occlusion on the point map. Returns 1 = open, 0 = fully occluded, same size as ``depth``.

    ``radius`` is the reach as a share of the median scene depth. Neighbours beyond that reach do not
    count, so a far background never darkens a near subject.
    """
    h0, w0 = depth.shape
    s = min(1.0, long_edge / max(h0, w0)) if long_edge > 0 else 1.0
    if s < 1.0:
        w, h = max(8, round(w0 * s)), max(8, round(h0 * s))
        d = cv2.resize(depth, (w, h), interpolation=cv2.INTER_AREA)
        n = finalize_normal(cv2.resize(normal, (w, h), interpolation=cv2.INTER_LINEAR), np.ones((h, w), bool))
        K = (K[0] * w / w0, K[1] * h / h0, K[2] * w / w0, K[3] * h / h0)
    else:
        d, n, h, w = depth, normal, h0, w0
    pts = depth_to_points(d, K)
    r_w = max(1e-4, radius * float(np.median(d)))
    r_px = max(2.0, radius * K[0])
    pad = int(math.ceil(r_px)) + 1
    padded = np.pad(pts, ((pad, pad), (pad, pad), (0, 0)), mode="edge")
    occ = np.zeros((h, w), np.float32)
    for i in range(samples):
        ang = i * 2.399963229728653  # golden angle spreads the samples evenly
        rr = r_px * math.sqrt((i + 0.5) / samples)
        dx, dy = int(round(rr * math.cos(ang))), int(round(rr * math.sin(ang)))
        if dx == 0 and dy == 0:
            dx = 1
        v = padded[pad + dy:pad + dy + h, pad + dx:pad + dx + w] - pts
        d2 = (v * v).sum(-1)
        dist = np.sqrt(d2) + 1e-6
        cos_a = (v * n).sum(-1) / dist
        occ += np.maximum(0.0, cos_a - bias) * np.clip(1.0 - d2 / (r_w * r_w), 0.0, 1.0)
    occ /= samples
    ao = np.clip(1.0 - strength * np.minimum(1.0, 2.0 * occ), 0.0, 1.0).astype(np.float32)
    if s < 1.0:
        ao = cv2.resize(ao, (w0, h0), interpolation=cv2.INTER_LINEAR)
    return ao


# ------------------------------------------------------------- flat colour
def sh_basis(n: np.ndarray) -> np.ndarray:
    """Nine real spherical-harmonic terms (bands 0 to 2) of unit normals."""
    x, y, z = n[..., 0], n[..., 1], n[..., 2]
    return np.stack([np.ones_like(x), y, z, x, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y], axis=-1).astype(np.float32)


def fit_shading(lum: np.ndarray, normal: np.ndarray, valid: np.ndarray, max_samples: int = 40000) -> np.ndarray:
    """Least-squares fit of the lighting that the surface orientation explains. Returns nine coefficients."""
    idx = np.flatnonzero(valid.ravel())
    if idx.size < 64:
        return np.array([float(np.median(lum))] + [0.0] * 8, np.float32)
    lo, hi = np.percentile(lum.ravel()[idx], [3, 97])
    idx = idx[(lum.ravel()[idx] >= lo) & (lum.ravel()[idx] <= hi)]
    if idx.size > max_samples:
        idx = idx[:: int(math.ceil(idx.size / max_samples))]
    b = sh_basis(normal.reshape(-1, 3)[idx])
    y = lum.ravel()[idx]
    lam = np.diag([0.0] + [0.02] * 3 + [0.1] * 5).astype(np.float32)  # the higher bands are kept calm
    coef = np.linalg.solve(b.T @ b + lam * len(y) * 0.01, b.T @ y)
    return coef.astype(np.float32)


def flat_colour(srgb: np.ndarray, normal: np.ndarray, valid: np.ndarray, coef: np.ndarray, strength: float = 1.0) -> np.ndarray:
    """Divide the fitted lighting out of the picture. ``srgb`` is 0..1; the result is sRGB 0..1."""
    lin = srgb_to_linear(srgb)
    shade = sh_basis(normal) @ coef
    med = float(np.median(shade[valid])) if valid.any() else 1.0
    shade = np.maximum(shade, 0.15 * max(med, 1e-4))
    gain = (max(med, 1e-4) / shade) ** strength
    out = np.where(valid[..., None], lin * gain[..., None], lin)
    return linear_to_srgb(np.clip(out, 0.0, 1.0))


# ---------------------------------------------------------------- specular
def specular_map(srgb: np.ndarray, kernel_frac: float = 0.04, threshold: float = 0.03, gain: float = 1.0, long_edge: int = 640) -> np.ndarray:
    """Highlights as a top-hat of the smallest colour channel, 0..1 (sRGB encoded).

    A highlight adds the same light to all three channels, so it shows up in the minimum.
    Large bright areas (a white shirt) survive the opening and are left out; small bright ones are kept.
    """
    h0, w0 = srgb.shape[:2]
    s = min(1.0, long_edge / max(h0, w0)) if long_edge > 0 else 1.0
    img = cv2.resize(srgb, (max(8, round(w0 * s)), max(8, round(h0 * s))), interpolation=cv2.INTER_AREA) if s < 1.0 else srgb
    m = srgb_to_linear(img).min(axis=-1)
    k = max(3, int(round(kernel_frac * max(img.shape[:2]))) | 1)
    opened = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    spec = np.clip((m - opened - threshold) / max(1e-4, 1 - threshold), 0.0, 1.0) * gain
    spec = linear_to_srgb(np.clip(spec, 0.0, 1.0))
    if s < 1.0:
        spec = cv2.resize(spec, (w0, h0), interpolation=cv2.INTER_LINEAR)
    return spec.astype(np.float32)


# -------------------------------------------------------------------- depth
def smooth_depth(prev: np.ndarray | None, cur: np.ndarray, amount: float) -> np.ndarray:
    """Exponential smoothing in log depth. 0 = off. Trades flicker for a little lag on fast moves."""
    if prev is None or amount <= 0:
        return cur
    a = min(0.95, amount)
    return np.exp((1 - a) * np.log(cur) + a * np.log(prev)).astype(np.float32)


def depth_range(p_lo: list[float], p_hi: list[float]) -> tuple[float, float]:
    """Clip-wide near and far: the median of the per-frame 1st and 99th percentiles (robust against one odd frame)."""
    near = float(np.median(p_lo))
    far = float(np.median(p_hi))
    if far - near < 1e-6:
        far = near + 1.0
    return near, far


def normalize_depth(depth: np.ndarray, near: float, far: float, invert: bool = False) -> np.ndarray:
    """0..1. Near is white unless ``invert``. Values outside the clip range are clamped."""
    t = np.clip((far - depth) / (far - near), 0.0, 1.0)
    return (1.0 - t if invert else t).astype(np.float32)


# ----------------------------------------------------------------- backends
class SyntheticBackend:
    """A sphere in front of a wall, seen by a pinhole camera. Exact depth and normals, for the tests."""

    def __init__(self, w: int, h: int, fov_deg: float = 60.0, wobble: float = 0.0):
        self.fx = (w / 2) / math.tan(math.radians(fov_deg) / 2)
        self.K = (self.fx, self.fx, w / 2, h / 2)
        self.wobble = wobble

    def infer(self, rgb: np.ndarray, index: int) -> Geometry:
        h, w = rgb.shape[:2]
        fx, fy, cx, cy = self.K
        u = ((np.arange(w) + 0.5 - cx) / fx)[None, :].repeat(h, 0)
        v = ((np.arange(h) + 0.5 - cy) / fy)[:, None].repeat(w, 1)
        ray = np.stack([u, v, np.ones_like(u)], -1)
        wall_z, centre, r = 6.0, np.array([0.0, 0.0, 5.0], np.float32), 0.9
        depth = np.full((h, w), wall_z, np.float32)
        normal = np.zeros((h, w, 3), np.float32)
        normal[..., 2] = -1.0
        # ray-sphere hit: |t*ray - centre|^2 = r^2
        a = (ray * ray).sum(-1)
        b = -2 * (ray @ centre)
        c = float(centre @ centre) - r * r
        disc = b * b - 4 * a * c
        hit = disc > 0
        t = np.where(hit, (-b - np.sqrt(np.maximum(disc, 0))) / (2 * a), np.inf)
        p = ray * t[..., None]
        depth = np.where(hit, p[..., 2], depth).astype(np.float32)
        normal = np.where(hit[..., None], (p - centre) / r, normal).astype(np.float32)
        if self.wobble:
            depth = depth * (1.0 + self.wobble * math.sin(index * 1.7))
        return Geometry(depth=depth, normal=normal, K=self.K)


class MoGeBackend:
    """MoGe-2 ViT-B (normal), loaded from the weights CorridorKey downloaded."""

    def __init__(self, engine_dir: Path, quality: int = 9):
        import torch  # noqa: WPS433 (only needed here)

        moge_root = engine_dir / "third_party" / "MoGe"
        if str(moge_root) not in sys.path:
            sys.path.insert(0, str(moge_root))
        from moge.model.v2 import MoGeModel  # type: ignore

        ckpt = engine_dir / "vfms" / "moge" / "model.pt"
        if not ckpt.is_file():
            raise FileNotFoundError(f"MoGe weights are missing: {ckpt}. Open Models and download MoGe-2.")
        self.torch = torch
        if not torch.cuda.is_available():
            raise RuntimeError("requires a CUDA GPU: the geometry model needs the same NVIDIA card as CorridorKey.")
        self.device = torch.device("cuda")
        self.model = MoGeModel.from_pretrained(str(ckpt)).to(self.device).eval()
        for p in self.model.parameters():
            p.requires_grad_(False)
        self.quality = int(quality)

    def infer(self, rgb: np.ndarray, index: int) -> Geometry:
        torch = self.torch
        h, w = rgb.shape[:2]
        x = torch.from_numpy(rgb).to(self.device).permute(2, 0, 1).float() / 255.0
        with torch.no_grad():
            out = self.model.infer(x, resolution_level=self.quality, apply_mask=True, use_fp16=True)
        depth = out["depth"].float().cpu().numpy()
        normal = out["normal"].float().cpu().numpy() if "normal" in out else None
        k = out["intrinsics"].float().cpu().numpy()
        K = (float(k[0, 0]) * w, float(k[1, 1]) * h, float(k[0, 2]) * w, float(k[1, 2]) * h)
        return Geometry(depth=depth, normal=normal, K=K)


class DA3Backend:
    """Depth Anything 3, DA3METRIC-LARGE (Apache-2.0): metric depth from one image.

    Normals are worked out from the depth (the model gives none). Per the model's documentation the network output
    is turned into metres with  metres = focal * output / 300,  where focal is the focal length in pixels at the
    resolution the network worked at.
    """

    FOLDER = "da3-metric-large"

    def __init__(self, engine_dir: Path, scratch: Path):
        try:
            import torch
            from depth_anything_3.api import DepthAnything3  # type: ignore
        except ImportError as e:
            raise SystemExit(f"error: a Python package for Depth Anything 3 is missing ({e.name}). Run: pip install depth-anything-3   (or install it from https://github.com/ByteDance-Seed/Depth-Anything-3, in the engine environment)")
        folder = engine_dir / "vfms" / self.FOLDER
        if not (folder / "config.json").is_file():
            raise SystemExit(f"error: the Depth Anything 3 model is missing: {folder}. Open Models, Optional models, and download Depth Anything 3 (metric, large).")
        if not torch.cuda.is_available():
            raise SystemExit("error: requires a CUDA GPU for Depth Anything 3.")
        self.model = DepthAnything3.from_pretrained(str(folder)).to(device=torch.device("cuda"))
        scratch.mkdir(parents=True, exist_ok=True)
        self.frame = scratch / "da3_frame.png"  # the documented input is a list of image paths

    def infer(self, rgb: np.ndarray, index: int) -> Geometry:
        h, w = rgb.shape[:2]
        cv2.imwrite(str(self.frame), rgb[..., ::-1])
        pred = self.model.inference([str(self.frame)])
        return self.to_geometry(np.asarray(pred.depth)[0], getattr(pred, "intrinsics", None), w, h)

    @staticmethod
    def to_geometry(net_depth: np.ndarray, intrinsics, w: int, h: int) -> Geometry:
        dh, dw = net_depth.shape
        if intrinsics is not None:
            k = np.asarray(intrinsics, np.float32).reshape(-1, 3, 3)[0]
            fx, fy, cx, cy = float(k[0, 0]), float(k[1, 1]), float(k[0, 2]), float(k[1, 2])
        else:  # no camera given: a 60 degree view
            fx = fy = (dw / 2) / math.tan(math.radians(60) / 2)
            cx, cy = dw / 2, dh / 2
        focal = (fx + fy) / 2  # pixels, at the network's resolution
        metres = (focal * net_depth.astype(np.float32) / 300.0).astype(np.float32)
        depth = cv2.resize(metres, (w, h), interpolation=cv2.INTER_LINEAR) if (dw, dh) != (w, h) else metres
        sx, sy = w / dw, h / dh
        return Geometry(depth=depth, normal=None, K=(fx * sx, fy * sy, cx * sx, cy * sy))


class DA2Backend:
    """Depth Anything V2 (small, base or large), through the `transformers` library.

    The model gives *relative* depth (a disparity: bigger is nearer) with no camera and no metric scale, so what
    comes out is a depth in arbitrary units (1 / normalised disparity) and a 60 degree view is assumed. Normals are
    worked out from that depth. Good for depth-based grading and slicing; less good where true distances matter.
    Licences differ: small is Apache-2.0, base and large are CC BY-NC 4.0 (non-commercial).
    """

    def __init__(self, engine_dir: Path, size: str):
        try:
            import torch
            from transformers import AutoImageProcessor, AutoModelForDepthEstimation  # type: ignore
        except ImportError as e:
            raise SystemExit(f"error: a Python package for Depth Anything V2 is missing ({e.name}). Run: pip install transformers   (in the engine environment)")
        folder = engine_dir / "vfms" / f"da2-{size}"
        if not (folder / "config.json").is_file():
            raise SystemExit(f"error: the Depth Anything V2 {size} model is missing: {folder}. Open Models, Optional models, and download Depth Anything V2 ({size}).")
        if not torch.cuda.is_available():
            raise SystemExit("error: requires a CUDA GPU for Depth Anything V2.")
        self.torch = torch
        self.processor = AutoImageProcessor.from_pretrained(str(folder))
        self.model = AutoModelForDepthEstimation.from_pretrained(str(folder)).to("cuda").eval()

    def infer(self, rgb: np.ndarray, index: int) -> Geometry:
        from PIL import Image

        torch = self.torch
        h, w = rgb.shape[:2]
        inputs = self.processor(images=Image.fromarray(rgb), return_tensors="pt").to("cuda")
        with torch.no_grad():
            pred = self.model(**inputs).predicted_depth  # (1, h', w') relative disparity
            pred = torch.nn.functional.interpolate(pred.unsqueeze(1), size=(h, w), mode="bicubic", align_corners=False)[0, 0]
        return self.to_geometry(pred.float().cpu().numpy(), w, h)

    @staticmethod
    def to_geometry(disparity: np.ndarray, w: int, h: int) -> Geometry:
        """Relative disparity -> depth in arbitrary units (nearest about 1, farther larger), with an assumed 60 degree view."""
        d = disparity.astype(np.float32)
        top = float(np.percentile(d, 99.0))
        s = np.clip(d / top, 0.02, None) if top > 1e-6 else np.ones_like(d)
        depth = (1.0 / s).astype(np.float32)
        f = (w / 2) / math.tan(math.radians(60) / 2)
        return Geometry(depth=depth, normal=None, K=(f, f, w / 2, h / 2))


# ------------------------------------------------------- AI material split
class MarigoldIID:
    """Marigold IID v1.1 (ETH Zurich), run from the folder the Models page downloads.

    kind "lighting"   -> albedo, diffuse shading, non-diffuse residual (Flat colour and Specular passes)
    kind "appearance" -> albedo, roughness, metallicity (Roughness and Metallic passes)

    Needs the Python packages "diffusers" and "accelerate" in the engine environment.
    Licence: CreativeML Open RAIL++-M (commercial use allowed, with use-based restrictions).
    """

    def __init__(self, engine_dir: Path, kind: str = "lighting", steps: int = 4):
        try:
            import torch
            import diffusers
        except ImportError as e:
            raise SystemExit(f"error: a Python package for Marigold is missing ({e.name}). Run: pip install diffusers accelerate   (in the engine environment)")
        folder = engine_dir / "vfms" / f"marigold-iid-{kind}"
        if not (folder / "model_index.json").is_file():
            raise SystemExit(f"error: the Marigold IID model is missing: {folder}. Open Models, Optional models, and download Marigold IID, {kind} v1.1.")
        if not torch.cuda.is_available():
            raise SystemExit("error: requires a CUDA GPU for Marigold IID.")
        try:
            pipe = diffusers.MarigoldIntrinsicsPipeline.from_pretrained(str(folder), variant="fp16", torch_dtype=torch.float16)
        except Exception:  # the folder may hold only the full-precision files
            pipe = diffusers.MarigoldIntrinsicsPipeline.from_pretrained(str(folder), torch_dtype=torch.float16)
        self.pipe = pipe.to("cuda")
        self.kind = kind
        self.steps = steps

    def predict(self, rgb: np.ndarray) -> tuple[dict[str, np.ndarray], dict]:
        """(H, W, 3) uint8 -> every predicted target as (H, W, 3) floats 0..1 in its own space, and the space of each."""
        from PIL import Image  # installed with diffusers

        out = self.pipe(Image.fromarray(rgb), num_inference_steps=self.steps, ensemble_size=1, match_input_resolution=True)
        pred = np.asarray(out.prediction)
        if pred.ndim == 4 and pred.shape[1] == 3 and pred.shape[-1] != 3:
            pred = pred.transpose(0, 2, 3, 1)  # (N, 3, H, W) -> (N, H, W, 3)
        props = dict(self.pipe.target_properties)
        names = list(props.keys())
        return {n: pred[i].astype(np.float32) for i, n in enumerate(names)}, props

    def _need(self, got: dict, *names: str) -> None:
        missing = [n for n in names if n not in got]
        if missing:
            raise SystemExit(f"error: this Marigold model predicts {sorted(got)}, not {', '.join(names)}. Download the {self.kind} model.")

    def decompose(self, rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Lighting model: albedo in sRGB 0..1 and the non-diffuse residual in linear light 0..1."""
        got, props = self.predict(rgb)
        self._need(got, "albedo", "residual")
        albedo, resid = got["albedo"], got["residual"]
        if props["albedo"].get("prediction_space") == "linear":
            albedo = linear_to_srgb(albedo)
        if props["residual"].get("prediction_space") == "srgb":
            resid = srgb_to_linear(resid)
        return np.clip(albedo, 0, 1), np.clip(resid, 0, 1)

    def materials(self, rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Appearance model: roughness and metallicity as (H, W) maps, 0..1."""
        got, _ = self.predict(rgb)
        self._need(got, "roughness", "metallicity")
        return np.clip(got["roughness"].mean(-1), 0, 1), np.clip(got["metallicity"].mean(-1), 0, 1)


class SyntheticIID:
    """Stand-in for the tests: the fast methods dressed up as the model's two outputs."""

    def decompose(self, rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        srgb = rgb.astype(np.float32) / 255.0
        spec = srgb_to_linear(specular_map(srgb, long_edge=0))
        return np.clip(srgb * 0.9 + 0.05, 0, 1), np.repeat(spec[..., None], 3, axis=-1)


class SyntheticMaterials:
    """Stand-in for the tests: smooth things are rough, bright things are a little metallic."""

    def materials(self, rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        lum = luminance(srgb_to_linear(rgb.astype(np.float32) / 255.0))
        return np.clip(1.0 - lum, 0, 1), np.clip(lum * 0.5, 0, 1)


def specular_from_residual(residual_lin: np.ndarray, gain: float = 1.0) -> np.ndarray:
    """Brightness of the non-diffuse light, as a grey map (sRGB encoded), 0..1."""
    return linear_to_srgb(np.clip(luminance(residual_lin) * gain, 0.0, 1.0))


# ------------------------------------------------------------------ writers
def write_exr(path: Path, channels: dict[str, np.ndarray], half: bool = True) -> None:
    """Minimal OpenEXR writer (one part, scanlines, ZIPS compression).

    Written here instead of relying on OpenCV's EXR switch, so it behaves the same on every machine.
    Channel names follow compositing practice: Z for depth, Y for a single grey channel, R/G/B for colour.
    """
    names = sorted(channels)
    first = channels[names[0]]
    h, w = first.shape
    ptype, dtype = (1, "<f2") if half else (2, "<f4")

    def attr(name: str, typ: str, data: bytes) -> bytes:
        return name.encode() + b"\0" + typ.encode() + b"\0" + struct.pack("<i", len(data)) + data

    chlist = b"".join(n.encode() + b"\0" + struct.pack("<iBxxxii", ptype, 0, 1, 1) for n in names) + b"\0"
    box = struct.pack("<iiii", 0, 0, w - 1, h - 1)
    header = (
        attr("channels", "chlist", chlist) + attr("compression", "compression", b"\x02") + attr("dataWindow", "box2i", box)
        + attr("displayWindow", "box2i", box) + attr("lineOrder", "lineOrder", b"\x00") + attr("pixelAspectRatio", "float", struct.pack("<f", 1.0))
        + attr("screenWindowCenter", "v2f", struct.pack("<ff", 0.0, 0.0)) + attr("screenWindowWidth", "float", struct.pack("<f", 1.0)) + b"\0"
    )
    planes = [np.ascontiguousarray(channels[n]).astype(dtype) for n in names]
    blocks: list[bytes] = []
    for y in range(h):
        raw = b"".join(p[y].tobytes() for p in planes)
        arr = np.frombuffer(raw, np.uint8)
        tmp = np.concatenate([arr[0::2], arr[1::2]]).astype(np.int16)
        enc = tmp.copy()
        enc[1:] = (tmp[1:] - tmp[:-1] + 128) & 0xFF
        comp = zlib.compress(enc.astype(np.uint8).tobytes(), 3)
        data = comp if len(comp) < len(raw) else raw
        blocks.append(struct.pack("<ii", y, len(data)) + data)
    base = 8 + len(header) + 8 * h
    offsets, pos = [], base
    for blk in blocks:
        offsets.append(pos)
        pos += len(blk)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(struct.pack("<ii", 20000630, 2) + header + struct.pack(f"<{h}Q", *offsets) + b"".join(blocks))


def write_image(path: Path, arr: np.ndarray, fmt: str, half: bool = True, channel: str = "Y") -> None:
    """arr is float, 0..1 for png, anything for exr; 1 or 3 channels in RGB order."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "png":
        img = arr[..., ::-1] if arr.ndim == 3 else arr  # OpenCV writes BGR
        if not cv2.imwrite(str(path), np.ascontiguousarray((np.clip(img, 0, 1) * 65535.0 + 0.5).astype(np.uint16))):
            raise RuntimeError(f"could not write {path}")
        return
    if arr.ndim == 3:
        write_exr(path, {"R": arr[..., 0], "G": arr[..., 1], "B": arr[..., 2]}, half)
    else:
        write_exr(path, {channel: arr}, half)


class PreviewWriter:
    """Pipes 8-bit frames into ffmpeg to make a browser-playable preview."""

    def __init__(self, ffmpeg: str, out: Path, w: int, h: int, fps: float, gray: bool):
        out.parent.mkdir(parents=True, exist_ok=True)
        self.gray = gray
        self.w, self.h = w, h
        scale = f"scale='min(1280,iw)':-2:flags=bicubic,format=yuv420p"
        self.proc = subprocess.Popen(
            [ffmpeg, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray" if gray else "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
             "-vf", scale, "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "12", "-movflags", "+faststart", str(out)],
            stdin=subprocess.PIPE, stderr=subprocess.PIPE)

    def add(self, arr01: np.ndarray) -> None:
        a = (np.clip(arr01, 0, 1) * 255.0 + 0.5).astype(np.uint8)
        if self.gray and a.ndim == 3:
            a = a[..., 0]
        self.proc.stdin.write(np.ascontiguousarray(a).tobytes())  # type: ignore[union-attr]

    def close(self) -> None:
        try:
            self.proc.stdin.close()  # type: ignore[union-attr]
        finally:
            self.proc.wait(timeout=120)


# ------------------------------------------------------------------- frames
def work_size(w: int, h: int, long_edge: int) -> tuple[int, int]:
    s = min(1.0, long_edge / max(w, h)) if long_edge > 0 else 1.0
    return max(2, int(round(w * s / 2)) * 2), max(2, int(round(h * s / 2)) * 2)


def read_frames(a: argparse.Namespace, ww: int, wh: int):
    """Yield (H, W, 3) uint8 RGB frames of the requested range, resized to the working size."""
    vf = []
    if a.input_kind == "sequence":
        cmd = [a.ffmpeg_bin, "-v", "error", "-framerate", str(a.fps), "-start_number", str(a.start), "-i", str(Path(a.input) / f"frame_%06d{a.seq_ext}")]
        if a.linear:
            vf.append("format=gbrp16le,lutrgb=r='pow(val/maxval,1/2.2)*maxval':g='pow(val/maxval,1/2.2)*maxval':b='pow(val/maxval,1/2.2)*maxval'")
    else:
        cmd = [a.ffmpeg_bin, "-v", "error", "-i", a.input]
        vf.append(f"trim=start_frame={a.start}:end_frame={a.start + a.count},setpts=PTS-STARTPTS")
    vf.append(f"scale={ww}:{wh}:flags=bicubic")
    vf.append("format=rgb24")
    cmd += ["-vf", ",".join(vf), "-frames:v", str(a.count), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    size = ww * wh * 3
    try:
        while True:
            buf = proc.stdout.read(size)  # type: ignore[union-attr]
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(wh, ww, 3)
    finally:
        proc.stdout.close()  # type: ignore[union-attr]
        err = proc.stderr.read().decode(errors="replace") if proc.stderr else ""  # type: ignore[union-attr]
        if proc.stderr:
            proc.stderr.close()
        proc.wait()
        if proc.returncode not in (0, None) and err:
            print(f"[passes] ffmpeg: {err.strip().splitlines()[-1]}", flush=True)


# --------------------------------------------------------------------- main
def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", required=True)
    ap.add_argument("--input_kind", choices=("video", "sequence"), default="video")
    ap.add_argument("--seq_ext", default=".png")
    ap.add_argument("--linear", action="store_true", help="the image sequence is scene-linear")
    ap.add_argument("--fps", type=float, default=24.0)
    ap.add_argument("--width", type=int, required=True)
    ap.add_argument("--height", type=int, required=True)
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--count", type=int, required=True)
    ap.add_argument("--output_dir", required=True)
    ap.add_argument("--name", default="clip")
    ap.add_argument("--engine_dir", default=".")
    ap.add_argument("--passes", nargs="+", choices=PASSES, default=list(PASSES))
    ap.add_argument("--format", choices=("png", "exr"), default="png")
    ap.add_argument("--work_long_edge", type=int, default=1280, help="0 = full resolution")
    ap.add_argument("--backend", choices=("moge", "da3", "da2_small", "da2_base", "da2_large", "synthetic"), default="moge", help="geometry model: MoGe-2 (default), Depth Anything 3 (metric) or Depth Anything V2 (relative)")
    ap.add_argument("--material", choices=("fast", "ai"), default="fast", help="how Flat colour and Specular are made (Roughness and Metallic need ai)")
    ap.add_argument("--quality", type=int, default=9, help="MoGe resolution level 0..9")
    ap.add_argument("--depth_smooth", type=float, default=0.3)
    ap.add_argument("--depth_near", type=float, default=None)
    ap.add_argument("--depth_far", type=float, default=None)
    ap.add_argument("--depth_invert", action="store_true")
    ap.add_argument("--normal_convention", choices=("opengl", "directx"), default="opengl")
    ap.add_argument("--ao_radius", type=float, default=0.1)
    ap.add_argument("--ao_strength", type=float, default=1.0)
    ap.add_argument("--flat_strength", type=float, default=1.0)
    ap.add_argument("--spec_gain", type=float, default=1.0)
    ap.add_argument("--synthetic_wobble", type=float, default=0.0, help=argparse.SUPPRESS)
    ap.add_argument("--ffmpeg_bin", default="ffmpeg")
    return ap.parse_args(argv)


# ------------------------------------------------------------ GPU hygiene
def gpu_report(label: str) -> None:
    """Say how much graphics memory this process still holds (only when torch and a CUDA card are in use)."""
    torch = sys.modules.get("torch")
    try:
        if torch is not None and torch.cuda.is_available():
            print(f"[passes] {label}: this process holds {torch.cuda.memory_allocated() / 1e6:.0f} MB in use, {torch.cuda.memory_reserved() / 1e6:.0f} MB reserved", flush=True)
    except Exception:
        pass


def release_gpu() -> None:
    """Hand graphics memory back. The caller must already have dropped its own references to the model."""
    import gc

    gc.collect()
    torch = sys.modules.get("torch")
    try:
        if torch is not None and torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass


def is_oom(e: BaseException) -> bool:
    return type(e).__name__ in ("OutOfMemoryError", "CudaOutOfMemoryError") or "CUDA out of memory" in str(e)


def check_ready(a: argparse.Namespace, geometry: bool, lighting: bool, appearance: bool) -> None:
    """Fail fast, before any model is loaded, when something a stage needs is missing."""
    if a.backend == "synthetic":
        return
    import importlib.util

    engine = Path(a.engine_dir)
    if geometry:
        if a.backend == "da3":
            if importlib.util.find_spec("depth_anything_3") is None:
                raise SystemExit("error: a Python package for Depth Anything 3 is missing (depth_anything_3). Run: pip install depth-anything-3   (or install it from https://github.com/ByteDance-Seed/Depth-Anything-3, in the engine environment)")
            if not (engine / "vfms" / DA3Backend.FOLDER / "config.json").is_file():
                raise SystemExit(f"error: the Depth Anything 3 model is missing: {engine / 'vfms' / DA3Backend.FOLDER}. Open Models, Optional models, and download Depth Anything 3 (metric, large).")
        elif a.backend.startswith("da2_"):
            size = a.backend[4:]
            if importlib.util.find_spec("transformers") is None:
                raise SystemExit("error: a Python package for Depth Anything V2 is missing (transformers). Run: pip install transformers   (in the engine environment)")
            if not (engine / "vfms" / f"da2-{size}" / "config.json").is_file():
                raise SystemExit(f"error: the Depth Anything V2 {size} model is missing: {engine / 'vfms' / f'da2-{size}'}. Open Models, Optional models, and download Depth Anything V2 ({size}).")
        elif not (engine / "vfms" / "moge" / "model.pt").is_file():
            raise SystemExit(f"error: MoGe weights are missing: {engine / 'vfms' / 'moge' / 'model.pt'}. Open Models and download MoGe-2.")
    for need, kind in ((lighting, "lighting"), (appearance, "appearance")):
        if not need:
            continue
        if importlib.util.find_spec("diffusers") is None:
            raise SystemExit("error: a Python package for Marigold is missing (diffusers). Run: pip install diffusers accelerate   (in the engine environment)")
        if not (engine / "vfms" / f"marigold-iid-{kind}" / "model_index.json").is_file():
            raise SystemExit(f"error: the Marigold IID model is missing: {engine / 'vfms' / f'marigold-iid-{kind}'}. Open Models, Optional models, and download Marigold IID, {kind} v1.1.")


# --------------------------------------------------------------------- main
def main(argv: list[str] | None = None) -> int:
    """Passes run in separate stages. The geometry model is loaded when its stage starts and unloaded, with its graphics
    memory handed back, before the image maths begins, so nothing stays on the card while the rest is written:

        1 geometry    MoGe-2, Depth Anything 3 or Depth Anything V2 -> depth, normals, camera   (only if depth, normal, AO or fast flat colour is wanted)
        2 image maths (no model) -> writes depth, normal, AO, fast flat colour, fast specular
        3 lighting    Marigold IID lighting    -> AI flat colour and specular
        4 appearance  Marigold IID appearance  -> roughness and metallic

    A stage that is not needed is skipped: AI material passes alone never load the geometry model.
    """
    a = parse_args(argv)
    out = Path(a.output_dir)
    out.mkdir(parents=True, exist_ok=True)
    work = out / ".work"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    ww, wh = work_size(a.width, a.height, a.work_long_edge)
    fmt = a.format
    want = [p for p in PASSES if p in a.passes]
    if not want:
        print("[passes] nothing to do: no pass selected", flush=True)
        return 2
    ai = a.material == "ai"
    if any(k in want for k in AI_ONLY) and not ai:
        print("error: Roughness and Metallic are made by the AI method only (--material ai)", flush=True)
        return 2
    need_geometry = any(k in want for k in ("depth", "normal", "ao")) or ("flat" in want and not ai)
    need_lighting = ai and ("flat" in want or "specular" in want)
    need_appearance = any(k in want for k in AI_ONLY)
    need_maths = need_geometry or ("specular" in want and not ai)
    stages = [n for n, on in (("geometry", need_geometry), ("image maths", need_maths), ("lighting", need_lighting), ("appearance", need_appearance)) if on]
    try:
        check_ready(a, need_geometry, need_lighting, need_appearance)
    except SystemExit as e:
        print(str(e), flush=True)
        return 1

    print(f"[passes] working at {ww}x{wh}, writing {a.width}x{a.height} {fmt.upper()} sequences for: {', '.join(want)}", flush=True)
    print(f"[passes] stages: {' -> '.join(stages)} (one model on the graphics card at a time)", flush=True)

    previews: dict[str, PreviewWriter] = {}

    def preview(name: str, gray: bool) -> PreviewWriter:
        if name not in previews:
            previews[name] = PreviewWriter(a.ffmpeg_bin, out / ".previews" / f"{name}.mp4", ww, wh, a.fps, gray)
        return previews[name]

    def target(name: str, idx: int) -> Path:
        return out / f"{a.name}_{name}" / f"{a.name}_{name}.{idx:06d}.{fmt}"

    def to_full(arr: np.ndarray) -> np.ndarray:
        return arr if (arr.shape[1], arr.shape[0]) == (a.width, a.height) else cv2.resize(arr, (a.width, a.height), interpolation=cv2.INTER_LINEAR)

    state = {"stage": 0}

    def begin(name: str) -> None:
        state["stage"] += 1
        print(f"[passes] stage {state['stage']}/{len(stages)}: {name}", flush=True)

    def frames_of_stage():
        """Frames of the clip again for this stage. Stops quietly if the clip is shorter than asked."""
        for i, rgb in enumerate(read_frames(a, ww, wh)):
            yield i, rgb

    n_done = 0
    fovs: list[float] = []
    lo_hi: list[tuple[float, float]] = []
    Ks: list[tuple[float, float, float, float]] = []

    def run_stage(name: str, fn) -> None:
        """Run one stage; on any exit from it, unload and free graphics memory."""
        begin(name)
        try:
            fn()
        except SystemExit:
            raise
        except Exception as e:
            if is_oom(e):
                release_gpu()
                raise SystemExit(f"error: CUDA out of memory in the {name} stage. Lower the working size (for example 960) and try again.")
            raise
        finally:
            release_gpu()
            gpu_report(f"after the {name} stage")

    try:
        # -------------------------------------------------- 1 geometry
        def geometry_stage() -> None:
            nonlocal n_done
            if a.backend == "da3":
                print("[passes] loading the Depth Anything 3 geometry model", flush=True)
                backend = DA3Backend(Path(a.engine_dir), work)
            elif a.backend.startswith("da2_"):
                print(f"[passes] loading the Depth Anything V2 ({a.backend[4:]}) geometry model", flush=True)
                backend = DA2Backend(Path(a.engine_dir), a.backend[4:])
            elif a.backend == "synthetic":
                print("[passes] loading the MoGe-2 geometry model", flush=True)
                backend = SyntheticBackend(ww, wh, wobble=a.synthetic_wobble)
            else:
                print("[passes] loading the MoGe-2 geometry model", flush=True)
                backend = MoGeBackend(Path(a.engine_dir), a.quality)
            prev_depth = None
            try:
                for i, rgb in frames_of_stage():
                    geo = backend.infer(rgb, i)
                    fovs.append(2 * math.degrees(math.atan((ww / 2) / geo.K[0])))
                    depth, valid = fill_invalid_depth(geo.depth)
                    depth = smooth_depth(prev_depth, depth, a.depth_smooth)
                    prev_depth = depth
                    normal = finalize_normal(geo.normal, valid) if geo.normal is not None else normals_from_depth(depth, geo.K)
                    lo_hi.append((float(np.percentile(depth[valid], 1)), float(np.percentile(depth[valid], 99))) if valid.any() else (float(depth.min()), float(depth.max())))
                    Ks.append(geo.K)
                    np.save(work / f"depth_{i:06d}.npy", depth)
                    np.save(work / f"normal_{i:06d}.npy", normal.astype(np.float16))
                    np.save(work / f"valid_{i:06d}.npy", valid)
                    n_done = i + 1
                    print(f"[passes] frame {n_done}/{a.count}", flush=True)
            finally:
                del backend  # the model leaves the card here
            print("[passes] geometry model unloaded", flush=True)

        if need_geometry:
            run_stage("geometry", geometry_stage)
            if n_done == 0:
                print("[passes] error: no frames could be read from the input", flush=True)
                return 1
            near, far = depth_range([x[0] for x in lo_hi], [x[1] for x in lo_hi])
            if a.depth_near is not None:
                near = a.depth_near
            if a.depth_far is not None:
                far = a.depth_far
            if far - near < 1e-6:
                far = near + 1.0
            print(f"[passes] depth range over the clip: near {near:.3f}, far {far:.3f} (model units)", flush=True)
        else:
            near = far = 0.0

        # -------------------------------------------------- 2 image maths (no model)
        def maths_stage() -> None:
            nonlocal n_done
            coef_prev = None
            count = 0
            for i, rgb in frames_of_stage():
                idx = a.start + i
                srgb = rgb.astype(np.float32) / 255.0
                if need_geometry:
                    depth = np.load(work / f"depth_{i:06d}.npy")
                    normal = np.load(work / f"normal_{i:06d}.npy").astype(np.float32)
                    valid = np.load(work / f"valid_{i:06d}.npy")
                    if "depth" in want:
                        norm = normalize_depth(depth, near, far, a.depth_invert)
                        if fmt == "exr":
                            write_image(target("depth", idx), to_full(depth), "exr", half=False, channel="Z")  # true depth, float32
                        else:
                            write_image(target("depth", idx), to_full(norm), "png")
                        preview("depth", True).add(norm)
                    if "normal" in want:
                        enc = encode_normal(normal, a.normal_convention)
                        write_image(target("normal", idx), to_full(enc), fmt)
                        preview("normal", False).add(enc)
                    if "ao" in want:
                        ao = ambient_occlusion(depth, Ks[i], normal, a.ao_radius, a.ao_strength)
                        write_image(target("ao", idx), to_full(ao), fmt)
                        preview("ao", True).add(ao)
                    if "flat" in want and not ai:
                        coef = fit_shading(luminance(srgb_to_linear(srgb)), normal, valid)
                        coef_prev = coef if coef_prev is None else (0.7 * coef_prev + 0.3 * coef)  # lighting changes slowly
                        flat = flat_colour(srgb, normal, valid, coef_prev, a.flat_strength)
                        write_image(target("flat", idx), to_full(flat), fmt)
                        preview("flat", False).add(flat)
                if "specular" in want and not ai:
                    spec = specular_map(srgb, gain=a.spec_gain)
                    write_image(target("specular", idx), to_full(spec), fmt)
                    preview("specular", True).add(spec)
                count = i + 1
                print(f"[passes] frame {count}/{a.count}", flush=True)
            n_done = max(n_done, count)

        if need_maths:
            run_stage("image maths", maths_stage)

        # -------------------------------------------------- 3 lighting (AI flat colour and specular)
        def lighting_stage() -> None:
            nonlocal n_done
            print("[passes] loading the Marigold IID lighting model", flush=True)
            iid = SyntheticIID() if a.backend == "synthetic" else MarigoldIID(Path(a.engine_dir), "lighting")
            count = 0
            try:
                for i, rgb in frames_of_stage():
                    idx = a.start + i
                    albedo, resid = iid.decompose(rgb)
                    if "flat" in want:
                        srgb = rgb.astype(np.float32) / 255.0
                        flat = (srgb * (1 - a.flat_strength) + albedo * a.flat_strength).astype(np.float32)
                        write_image(target("flat", idx), to_full(flat), fmt)
                        preview("flat", False).add(flat)
                    if "specular" in want:
                        spec = specular_from_residual(resid, a.spec_gain)
                        write_image(target("specular", idx), to_full(spec), fmt)
                        preview("specular", True).add(spec)
                    count = i + 1
                    print(f"[passes] frame {count}/{a.count}", flush=True)
            finally:
                del iid
            n_done = max(n_done, count)
            print("[passes] lighting model unloaded", flush=True)

        if need_lighting:
            run_stage("lighting", lighting_stage)

        # -------------------------------------------------- 4 appearance (roughness, metallic)
        def appearance_stage() -> None:
            nonlocal n_done
            print("[passes] loading the Marigold IID appearance model", flush=True)
            mats = SyntheticMaterials() if a.backend == "synthetic" else MarigoldIID(Path(a.engine_dir), "appearance")
            count = 0
            try:
                for i, rgb in frames_of_stage():
                    idx = a.start + i
                    rough, metal = mats.materials(rgb)
                    if "roughness" in want:
                        write_image(target("roughness", idx), to_full(rough), fmt)
                        preview("roughness", True).add(rough)
                    if "metallic" in want:
                        write_image(target("metallic", idx), to_full(metal), fmt)
                        preview("metallic", True).add(metal)
                    count = i + 1
                    print(f"[passes] frame {count}/{a.count}", flush=True)
            finally:
                del mats
            n_done = max(n_done, count)
            print("[passes] appearance model unloaded", flush=True)

        if need_appearance:
            run_stage("appearance", appearance_stage)
    except SystemExit as e:
        # a model could not be loaded or ran out of memory: say so, close what was opened, keep going no further
        print(str(e), flush=True)
        for w_ in previews.values():
            try:
                w_.close()
            except Exception:
                pass
        shutil.rmtree(work, ignore_errors=True)
        return 1

    if n_done == 0:
        print("[passes] error: no frames could be read from the input", flush=True)
        return 1

    for w_ in previews.values():
        w_.close()
    shutil.rmtree(work, ignore_errors=True)

    manifest = {
        "tool": "Corridorkey2.0 studio-GUI passes", "version": VERSION, "clip": a.name, "backend": a.backend, "stages": stages,
        "sourceFrames": {"start": a.start, "count": n_done, "fps": a.fps}, "size": {"width": a.width, "height": a.height},
        "workingSize": {"width": ww, "height": wh}, "format": fmt,
        "passes": {p: {"pattern": f"{a.name}_{p}/{a.name}_{p}.%06d.{fmt}", "frames": n_done} for p in want},
        "depth": {"near": near, "far": far, "units": "metres (metric-scaled by Depth Anything 3)" if a.backend == "da3" else ("arbitrary units (relative depth from Depth Anything V2: no true distances)" if a.backend.startswith("da2_") else "model units (metric-scaled by MoGe-2)"), "invert": a.depth_invert,
                  "encoding": "float32 true depth" if fmt == "exr" else "16-bit, 1 = near" + (" (inverted: 1 = far)" if a.depth_invert else ""),
                  "smooth": a.depth_smooth} if "depth" in want else None,
        "normal": {"convention": a.normal_convention, "space": "camera", "encoding": "rgb = 0.5 + 0.5 * n",
                   "axes": "x right, y up, z toward viewer" if a.normal_convention == "opengl" else "x right, y down, z toward viewer"} if "normal" in want else None,
        "ao": {"radius": a.ao_radius, "strength": a.ao_strength, "encoding": "1 = open, 0 = occluded"} if "ao" in want else None,
        "flat": {"method": "marigold-iid-lighting (albedo)" if ai else "fast", "strength": a.flat_strength, "note": "AI albedo" if ai else "approximate: the lighting explained by surface orientation is divided out"} if "flat" in want else None,
        "specular": {"method": "marigold-iid-lighting (non-diffuse residual)" if ai else "fast", "gain": a.spec_gain, "note": "AI residual" if ai else "approximate: top-hat of the smallest colour channel"} if "specular" in want else None,
        "fieldOfViewDegrees": round(float(np.median(fovs)), 2) if fovs else None,
        "roughness": {"method": "marigold-iid-appearance", "encoding": "0 = smooth, 1 = rough"} if "roughness" in want else None,
        "metallic": {"method": "marigold-iid-appearance", "encoding": "0 = dielectric, 1 = metal"} if "metallic" in want else None,
        "colour": "8-bit display-referred sRGB source" if not a.linear else "scene-linear source shown through gamma 2.2",
    }
    manifest = {k: v for k, v in manifest.items() if v is not None}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(f"[passes] wrote {len(want)} pass(es) for {n_done} frame(s)", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
