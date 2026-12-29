#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Moni Visual Pro
"""Command line client for a running Corridorkey2.0 studio-GUI server.

Uploads a clip, starts a keying job, waits for it and downloads the results.
Uses only the Python standard library.

    python ck_client.py shot.mp4 --outputs alpha cutout --out ./keyed
    python ck_client.py shot.mp4 --hint-first-frame matte.png --despill 0.7
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

CHUNK = 1024 * 1024


class StudioError(RuntimeError):
    pass


def _request(method: str, url: str, body: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode())
        except Exception:
            payload = {}
        msg = payload.get("error", e.reason)
        issues = payload.get("issues") or []
        if issues:
            msg += "\n  - " + "\n  - ".join(i["message"] for i in issues)
        raise StudioError(f"HTTP {e.code}: {msg}") from None
    except urllib.error.URLError as e:
        raise StudioError(f"Cannot reach the server at {url}: {e.reason}") from None


def upload(server: str, path: str, route: str, query: dict) -> dict:
    """Stream a file to the server without loading it into memory."""
    parsed = urllib.parse.urlparse(server)
    conn_cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    conn = conn_cls(parsed.netloc, timeout=600)
    size = os.path.getsize(path)
    qs = urllib.parse.urlencode(query)
    try:
        conn.putrequest("POST", f"{route}?{qs}")
        conn.putheader("Content-Type", "application/octet-stream")
        conn.putheader("Content-Length", str(size))
        conn.endheaders()
        sent = 0
        with open(path, "rb") as f:
            while True:
                chunk = f.read(CHUNK)
                if not chunk:
                    break
                conn.send(chunk)
                sent += len(chunk)
                print(f"\r  uploading {sent / size:6.1%}", end="", file=sys.stderr, flush=True)
        print(file=sys.stderr)
        resp = conn.getresponse()
    except OSError as e:
        raise StudioError(f"Cannot reach the server at {server}: {e}") from None
    payload = json.loads(resp.read().decode() or "{}")
    conn.close()
    if resp.status >= 400:
        raise StudioError(f"Upload failed (HTTP {resp.status}): {payload.get('error', 'unknown error')}")
    return payload


def download(server: str, url: str, dest: str) -> None:
    with urllib.request.urlopen(server + url, timeout=600) as resp, open(dest, "wb") as out:
        while True:
            chunk = resp.read(CHUNK)
            if not chunk:
                break
            out.write(chunk)


SEQ_EXT = {".exr", ".png", ".jpg", ".jpeg"}


def _natural(s: str):
    import re
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def upload_sequence(server: str, folder: str, fps: float, linear: bool | None, project: str | None = None) -> dict:
    """Import a folder of EXR/PNG/JPEG frames as one clip (frames are renumbered in natural order)."""
    files = sorted((f for f in os.listdir(folder) if os.path.splitext(f)[1].lower() in SEQ_EXT), key=_natural)
    if len(files) < 2:
        raise StudioError(f"{folder} needs at least two .exr/.png/.jpg frames.")
    exts = {os.path.splitext(f)[1].lower() for f in files}
    if len(exts) > 1:
        raise StudioError(f"{folder} mixes {', '.join(sorted(exts))}. A sequence must use one file type.")
    if linear is None:
        linear = exts == {".exr"}
    name = os.path.basename(os.path.abspath(folder))
    clip = _request("POST", f"{server}/api/clips/sequence", {"name": name, "fps": fps, "linear": linear, "project": project})["clip"]
    for i, f in enumerate(files):
        upload(server, os.path.join(folder, f), f"/api/clips/{clip['id']}/frames", {"index": i, "name": f})
        print(f"\r  frame {i + 1}/{len(files)}", end="", file=sys.stderr, flush=True)
    print(file=sys.stderr)
    return _request("POST", f"{server}/api/clips/{clip['id']}/finalize", {})["clip"]


def run_job(server: str, clip_path: str, params: dict, out_dir: str | None, wait: bool = True,
            hint_first_frame: str | None = None, hint_video: str | None = None,
            fps: float = 24.0, linear: bool | None = None, project: str | None = None) -> dict:
    server = server.rstrip("/")
    name = os.path.basename(os.path.abspath(clip_path))
    if os.path.isdir(clip_path):
        print(f"Importing image sequence {name}", file=sys.stderr)
        clip = upload_sequence(server, clip_path, fps, linear, project)
    else:
        print(f"Importing {name}", file=sys.stderr)
        q = {"name": name}
        if project:
            q["project"] = project
        clip = upload(server, clip_path, "/api/clips", q)["clip"]

    if hint_first_frame:
        asset = upload(server, hint_first_frame, f"/api/clips/{clip['id']}/hints",
                       {"kind": "first_frame", "name": os.path.basename(hint_first_frame)})["hint"]
        params.update(hintMode="first_frame", hintAssetId=asset["id"])
    elif hint_video:
        asset = upload(server, hint_video, f"/api/clips/{clip['id']}/hints",
                       {"kind": "video", "name": os.path.basename(hint_video)})["hint"]
        params.update(hintMode="video", hintAssetId=asset["id"])

    job = _request("POST", f"{server}/api/jobs", {"clipId": clip["id"], "name": name, "params": params})["job"]
    print(f"Job {job['id']} queued", file=sys.stderr)
    if not wait:
        return job

    last = ""
    while job["status"] in ("queued", "processing"):
        time.sleep(1.5)
        job = _request("GET", f"{server}/api/jobs/{job['id']}")["job"]
        line = f"  {job['status']:<10} {job['progress']:3d}%  {job['stage']}"
        if line != last:
            print(line, file=sys.stderr)
            last = line
    if job["status"] != "completed":
        raise StudioError(f"Job {job['status']}: {job.get('error') or 'see the Queue tab for the log'}")

    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
        for o in job["outputs"]:
            if o.get("downloadUrl"):
                dest = os.path.join(out_dir, o["fileName"])
                print(f"  saving {dest}", file=sys.stderr)
                download(server, o["downloadUrl"], dest)
        print(f"EXR sequences stay in {job['outputDir']} on the server machine.", file=sys.stderr)
    return job


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("clip", help="Video file, or a folder of EXR/PNG/JPEG frames, to key")
    ap.add_argument("--server", default=os.environ.get("CK_SERVER", "http://127.0.0.1:3000"))
    ap.add_argument("--out", default="./keyed", help="Folder for downloaded results")
    ap.add_argument("--outputs", nargs="+", default=["alpha", "fg"], choices=["alpha", "fg", "checker", "cutout"])
    ap.add_argument("--despill", type=float, default=0.5)
    ap.add_argument("--format", dest="fmt", choices=["video", "exr"], default="video")
    ap.add_argument("--frames", type=int, default=-1, help="Only process the first N frames (of the range)")
    ap.add_argument("--start", type=int, help="First frame to render (1 = first frame of the clip)")
    ap.add_argument("--end", type=int, help="Last frame to render")
    ap.add_argument("--low-vram", action="store_true")
    ap.add_argument("--hint-first-frame")
    ap.add_argument("--hint-video")
    ap.add_argument("--project", help="Project id (see GET /api/projects). Default: the first project")
    ap.add_argument("--no-wait", action="store_true")
    ap.add_argument("--fps", type=float, default=24.0, help="Frame rate of an image sequence")
    ap.add_argument("--linear", action="store_true", help="Image sequence is scene-linear (default for .exr)")
    ap.add_argument("--screen", choices=["green", "blue"], default="green", help="blue is experimental")
    ap.add_argument("--auto-refine", metavar="JSON", help='Matte tools, e.g. \'{"shrink":3,"closeHoles":8}\'')
    a = ap.parse_args(argv)
    params = {"outputs": a.outputs, "despillStrength": a.despill, "outputFormat": a.fmt,
              "numFrames": a.frames, "lowVram": a.low_vram, "screenColor": a.screen}
    if a.start is not None or a.end is not None:
        params["rangeStart"] = max(0, (a.start or 1) - 1)
        if a.end is not None:
            params["rangeEnd"] = a.end - 1
    if a.auto_refine:
        params["autoRefine"] = json.loads(a.auto_refine)
    try:
        job = run_job(a.server, a.clip, params, a.out, not a.no_wait, a.hint_first_frame, a.hint_video, a.fps, True if a.linear else None, a.project)
    except StudioError as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1
    print(json.dumps({"id": job["id"], "status": job["status"], "outputDir": job.get("outputDir")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
