# Corridorkey2.0 studio-GUI

A local desktop/web GUI for the [CorridorKey 2.0](https://corridorkey.com) AI keyer. Import green-screen footage, render alpha / foreground / checker / cutout passes, and review them with a source-vs-result wipe, all on your own GPU. Nothing leaves your computer.

GUI by **Moni Visual Pro**. The keying engine and weights are by **Corridor Digital** (see [Licences](#licences)).

## What is real in this version

Everything in the interface is backed by working code and covered by automated tests:

| Feature | How it works |
|---|---|
| Import clips | Streams the file to disk, probes it with `ffprobe` (real resolution, fps, frame count) and builds an 8-bit browser proxy so any codec previews smoothly |
| Render | Runs the real `engine/CorridorKey2.0/infer.py` as a child process, parses its log for live progress, supports cancel, one-at-a-time queue, run-again, test render (first 24 frames) |
| Results | Alpha, FG, Checker and Cutout passes with browser previews, wipe compare, frame-accurate scrubbing, zoom/pan, downloads |
| Hints | Upload a first-frame matte or a hint video, or make one in the app (**Hint Mate**: paint, screen-colour or depth first guess, a render as the next hint); sent to the engine with quality controls. See `docs/HINT_MATE.md` |
| Passes | Depth, normal, AO, flat colour and specular for 3D and 2D compositing (PNG 16-bit or EXR), viewer layers and a relight preview. See `docs/PASSES.md` |
| Models | Resumable downloads (HTTP Range), retry with back-off, pause/resume/cancel, SHA-256 / MD5 verification, free-disk check, relocate to another drive, mirror host |
| Engine install | One click creates a Python venv, installs PyTorch 2.9.1 (CUDA 12.8 or 12.6) and the requirements, then proves the GPU works |
| Checks | Honest pre-render check (Python, PyTorch + CUDA, ffmpeg, weights) with the exact fix for each problem |
| Projects | Named projects (top bar): each has its own clips, renders and settings, saved automatically on the server. New projects can start from the current project's settings; rename and delete are built in. Clips and renders from older versions move into the first project |
| Batch | Tick several clips and render them with the current settings; they run one after another |
| Presets | Four built-in output/format presets and your own saved ones (outputs, quality, despill, matte tools; never hints, ranges or garbage mattes) |
| Timeline | Filmstrip of thumbnails with a playhead, draggable **render range** handles (also `I` / `O` keys and arrow keys) and bars for ranges already rendered. Only the chosen frames are rendered; results line up with the source |
| Takes | Every finished render is a tab (Take A, Take B ...). Clip cards show READY, QUEUED, RENDERING, DONE or FAILED with the number of frames rendered |
| Status bar | Live GPU memory and load, free disk space for renders, free memory, queue state |
| Settings history | Undo and redo of render settings (Ctrl+Z / Ctrl+Y) |
| Compare | Slider (left/right or top/bottom), side by side, A only, B only and a red matte overlay; 1:1 pixel zoom. A and B can be any two layers: source, alpha, foreground, checker, cutout, their refined versions, or another render |
| Matte tools | Shrink/grow, feather, close holes, clip black/white, invert and a drawn **garbage matte** (keep or remove shapes). Live before/after of the paused frame; applied to the whole clip without touching the original files; optionally automatic after every render |
| Image sequences | Import EXR, PNG or JPEG frame folders (frame rate and linear-light choice), previewed and rendered like a video |
| Blue screen (experimental) | Blue and green channels are swapped around the engine and swapped back on the colour outputs |
| Automation | HTTP API, a one-file Python client (video, sequences, blue screen, matte tools) and a watch-folder script |

## Requirements

* NVIDIA RTX 30-series or newer GPU with a current driver (the engine refuses to run without CUDA). About 4 GB VRAM for up to 1440p, 6 GB for 4K.
* Node.js 20 or newer (to run the GUI), Python 3.10+, ffmpeg + ffprobe, Git (once, for installing the engine requirements).
* About 5 GB of disk for models plus space for renders.

## Quick start

```bash
./start.sh        # macOS / Linux
start.bat         # Windows
```

or manually:

```bash
npm install
npm run build
npm start         # http://localhost:3000
```

Then open **Setup → Install engine** and **Models → Download everything missing**. Both show live progress. When the badge in the top bar says *Engine ready*, import a clip in **Studio** and press **Render clip**.

Development mode with hot reload: `npm run dev`.

Desktop app: `npm run build && npm run electron`, or `npm run dist:win|mac|linux` to package.

## Scripts and API

```bash
python scripts/ck_client.py shot.mp4 --outputs alpha cutout --out ./keyed
python scripts/ck_watch_folder.py ./incoming --out ./keyed
```

The **Integrations** tab shows the full HTTP API with curl examples for your server address. For DaVinci Resolve, After Effects, Premiere or Nuke, use the watch folder: render to it, import the keyed files back.

## Configuration

Environment variables (see `.env.example`): `HOST`, `PORT`, `CK_DATA_DIR`, `CK_ENGINE_DIR`, `CK_MAX_UPLOAD_GB`, `CK_ALLOWED_HOSTS`. Everything else is under **Setup → Preferences**.

## Security

The server can start programs and write files, so by default it binds to `127.0.0.1` only, rejects requests with a foreign `Host` or `Origin` header (DNS-rebinding and cross-site protection), validates every setting, never accepts file paths from the browser (clips are referenced by id), sanitises upload names and serves job files only from inside their own folder. Setting `HOST=0.0.0.0` exposes it to your network and prints a warning.

## Quality checks

```bash
npm run check    # type-check + 102 automated tests + production build
npm run test:batch  # 14 install.bat scenarios
npm run test:ui     # 16-step browser test in Chromium (needs: pip install playwright && playwright install chromium)
```

The tests use a stand-in `infer.py` that writes real videos through ffmpeg, a mock Hugging Face server (Range, 500s, 404, corrupt files) and the real Python client scripts. The real model needs a GPU and ~5 GB of weights, so a render with the actual weights could not be run in the development sandbox: the command line passed to `infer.py` is tested against the engine's real `argparse` definition (`tests/engine-contract.test.ts`) instead.

## Project layout

```
server/        Express API, downloader, job runner, setup, diagnostics
shared/        Types shared by server and UI
src/           React UI (Tailwind CSS v4, Lucide icons)
scripts/       Python client, watch-folder, licence generator
engine/        CorridorKey 2.0 (unmodified upstream, own licence)
electron/      Desktop shell
tests/         node:test suites
```

## Licences

* **Commercial work**: your footage and results are yours. The engine and weights may not be resold, offered as a paid service or built into paid software without written permission; organisations over US$20M revenue need plugin seats. Some optional models are non-commercial. The licence text is what counts.
* **This GUI**: MIT, © 2026 Moni Visual Pro, see [`LICENSE`](LICENSE).
* **CorridorKey engine and weights**: Corridor Key Licence 2.0 (CC BY-NC-SA 4.0 + extra terms), see [`engine/CorridorKey2.0/LICENSE`](engine/CorridorKey2.0/LICENSE). Not MIT, not relicensed.
* **More**: build and release guide in [`docs/BUILDING.md`](docs/BUILDING.md), roadmap and gap analysis in [`docs/ROADMAP.md`](docs/ROADMAP.md).
* **Other models and libraries**: see [`NOTICE.md`](NOTICE.md), [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) and the engine's `THIRD_PARTY_NOTICES.md`. The same information is shown in the app's **Licenses** tab.

## Download progress
Models show size and KB/s. Engine setup shows an estimated KB/s, measured from pip's download folders (`data/pip`). `0 KB/s` can mean pip is unpacking or installing; check the log.

## Updates
The app reads `latest.json` from Moni Visual Pro's Firebase Hosting and Cloudflare Worker (softwareId `corridorkey-studio`), verifies SHA-256 and installs only when you click. To release: `npm version X.Y.Z --no-git-tag-version`, commit, push tag `vX.Y.Z`, publish the draft release, then approve it in the admin panel. A portable Windows copy is updated by hand.

## Installers and releases

* Windows installer (Inno Setup), portable build, macOS and Linux builds: `npm run installer:win`, or push a `vX.Y.Z` tag and let `.github/workflows/release.yml` build everything. Details in [`docs/BUILDING.md`](docs/BUILDING.md).
* `install.bat` installs Node, Python, Git and FFmpeg through winget and builds the app from source.
