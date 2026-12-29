#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Moni Visual Pro
"""Key every clip that appears in a folder, using a running Corridorkey2.0 studio-GUI.

    python ck_watch_folder.py ./incoming --out ./keyed --outputs alpha cutout

Finished clips move to <folder>/processed, failures to <folder>/failed.
Works with any host application that can drop or render a file into a folder
(DaVinci Resolve, After Effects, Premiere, Nuke, ...).
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ck_client import StudioError, run_job  # noqa: E402

VIDEO = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".mxf", ".mpg", ".mpeg"}


def stable_files(folder: str, seen: dict[str, tuple[int, float]]) -> list[str]:
    """Return files whose size has not changed since the previous poll (finished copying)."""
    ready = []
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if not os.path.isfile(path) or os.path.splitext(name)[1].lower() not in VIDEO:
            continue
        size = os.path.getsize(path)
        prev = seen.get(path)
        seen[path] = (size, time.time())
        if prev and prev[0] == size and size > 0:
            ready.append(path)
    return ready


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder")
    ap.add_argument("--server", default=os.environ.get("CK_SERVER", "http://127.0.0.1:3000"))
    ap.add_argument("--out", default="./keyed")
    ap.add_argument("--outputs", nargs="+", default=["alpha", "fg"], choices=["alpha", "fg", "checker", "cutout"])
    ap.add_argument("--despill", type=float, default=0.5)
    ap.add_argument("--interval", type=float, default=3.0)
    ap.add_argument("--once", action="store_true", help="Process what is there, then exit")
    a = ap.parse_args(argv)

    os.makedirs(a.folder, exist_ok=True)
    done_dir = os.path.join(a.folder, "processed")
    fail_dir = os.path.join(a.folder, "failed")
    os.makedirs(done_dir, exist_ok=True)
    os.makedirs(fail_dir, exist_ok=True)
    print(f"Watching {a.folder} (Ctrl+C to stop)", file=sys.stderr)

    seen: dict[str, tuple[int, float]] = {}
    try:
        while True:
            for path in stable_files(a.folder, seen):
                params = {"outputs": a.outputs, "despillStrength": a.despill}
                try:
                    run_job(a.server, path, params, a.out)
                    shutil.move(path, os.path.join(done_dir, os.path.basename(path)))
                    print(f"Done: {os.path.basename(path)}", file=sys.stderr)
                except StudioError as e:
                    print(f"Failed: {os.path.basename(path)}: {e}", file=sys.stderr)
                    shutil.move(path, os.path.join(fail_dir, os.path.basename(path)))
                seen.pop(path, None)
            if a.once and not seen:
                return 0
            time.sleep(a.interval)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
