# Gap analysis and roadmap

An honest look at what Corridorkey2.0 studio-GUI does well, what it lacks, and what other keying and roto tools offer that it does not. Competitor capabilities are described in general terms (they change between versions): check before quoting them.

## 0. Shipped in 2.5
Hint creation inside the app (item 20, without the segmentation model), audio passthrough (item 4), finish notifications (item 15), and compositing **passes** (depth, normal, AO, flat colour, specular) with a relight preview. See `docs/PASSES_AND_HINT_MATE_PLAN.md`.

**Also shipped in 2.5:** SAM 2.1 and magic-wand click-to-select, keyframed hint videos, backdrop preview, scopes and display controls (exposure, gamma, channel view), Depth Anything 3 as a depth model, a Hugging Face token for gated downloads, Depth Anything V2, Marigold IID, SAM 3, and commercial-use labels with a licence confirmation on every restricted model.

**Still open:** SAM 3 video tracking; Video Depth Anything; OCIO/ICC colour management; and verifying SAM 2.1, SAM 3, Depth Anything 3 and V2 and Marigold IID on a real GPU, which no test here could do. Licences are shown on every model and restricted ones need a confirmation (`docs/MODEL_LICENCES.md`).

## 0b. Shipped in 2.4
Projects (item 11, as saved workspaces rather than a portable file), batch rendering (item 3) and presets (item 1). Shipped in 2.3:
Timeline with a draggable render range (item 2), takes, side-by-side compare, undo/redo, a live GPU/disk status bar and thumbnails in the clip library cards (status badges). Also shipped in 2.2:
Garbage matte (static shapes), matte edge tools (shrink/grow, feather, close holes, clip levels, invert), red matte overlay, image-sequence input, experimental blue screen, and an A/B comparison slider. Still open from section 3: items 4, 5, 8 to 10, 13, 14 (partly: live VRAM is shown, advice is not), 15 to 22, plus keyframed or tracked garbage mattes.

## 1. Where we stand

**Strengths:** free and local (no uploads, no per-minute fees), a state-of-the-art green-screen model, a real review workflow (wipe, scrub, zoom), resumable verified model downloads, automation (HTTP API, Python client, watch folder), honest pre-flight checks, MIT GUI.

**Position among the alternatives**

| Class | Examples | What they are good at | Where we differ |
|---|---|---|---|
| Classic keyers | Keylight, Primatte, Ultimatte, Resolve Delta/3D Keyer, Premiere Ultra Key | Interactive control, any screen colour, instant feedback, garbage mattes, built into the host | We are far better on hair and spill, but slower and offer little manual control |
| AI roto / matting | Resolve Magic Mask, After Effects Roto Brush, SAM 2-based tools, Runway | Work without a green screen, click-to-select a subject | We need a green screen (the engine's README targets green) |
| Web one-click tools | Unscreen, CapCut, Runway | Zero setup, share links | We are local, private and free, but need an NVIDIA GPU and 5 GB of downloads |
| Official CorridorKey plugin | corridorkey.com | Runs inside the host application | We are a stand-alone app; do not claim host integration beyond the folder/API workflow |
| Node workflows | ComfyUI nodes, Nuke Cattery | Compositing inside a graph | We have no graph, only the API |

## 2. Free wins: engine features the GUI does not expose yet

The engine's `infer.py` already supports these; the GUI simply does not use them. Cheapest, highest value first.

| Feature | Engine option | Why it matters |
|---|---|---|
| **Image sequence input** (EXR/PNG/JPG folders) | `--input <dir>`, `--frame_dir_fps`, `--frame_dir_linear` | VFX pipelines work in sequences, not MP4. Upload a folder or zip, or point at a path on the local machine |
| **Test render from the middle** | `--start_mode middle|random_middle`, `--seed` | Our "first 24 frames" test often shows a static opening. A mid-clip sample is more representative |
| **Advanced engine panel** | `--model_scale`, `--linear_contrast_pivot`, `--preset`, `--ffmpeg_codec`, `--bitrate`, `--ffmpeg_threads`, `--stage2_batch`, `--low_vram_*` | Speed/quality tuning and codec choices (e.g. ProRes, HEVC) for power users |
| **Custom checkpoint** | `--weights` | Test fine-tuned or future weights without touching files |

## 3. Features other tools have that we do not

Effort: S = a few days, M = 1 to 2 weeks, L = more. Value is for a typical user.

| # | Feature | Who typically has it | Effort | Value |
|---|---|---|---|---|
| 1 | **Presets** (save/load/share render settings; "Hair detail", "Fast preview") | all pro tools | S | High |
| 2 | **In/out range** with a timeline selection instead of "first N frames" | Resolve, AE, Premiere | S | High |
| 3 | **Batch queue**: drop many clips or a folder, same settings, per-clip overrides | Resolve, Runway, plugins | S | High |
| 4 | **Audio passthrough**: the engine writes silent video. Remux original audio into the previews/results | any editor | S | High |
| 5 | **Single-frame preview** (render just the frame under the playhead) | Keylight, Resolve | M | High |
| 6 | **Garbage matte / region of interest** (crop or polygon to ignore studio edges, rigs) | Keylight, Primatte, Resolve | M | High |
| 7 | **Matte edge tools**: shrink/grow, feather, choke, hole fill, as a post-pass | Keylight, Primatte, Resolve | M | High |
| 8 | **Background replacement preview**: composite over a colour, image or video, with light wrap | Runway, Resolve, CapCut | M | High |
| 9 | **Scopes and overlays**: matte overlay in red, alpha histogram, waveform/vectorscope, pixel probe | Resolve, Nuke | M | Medium |
| 10 | **Colour management**: choose input transform (Rec.709, sRGB, log, ACES) rather than assuming | Resolve, Nuke | M | High for VFX |
| 11 | **Project files** (a clip + settings + results saved as one bundle) and undo/redo of settings | all NLEs | M | Medium |
| 12 | **Render comparison**: A/B two renders or two settings of the same clip, side by side | few tools | S | High (differentiator) |
| 13 | **Thumbnails / filmstrip** in the clip library and timeline | all | S | Medium |
| 14 | **GPU/VRAM monitor and smart suggestions** ("this 4K clip needs Low VRAM on your 6 GB card") | few tools | S | High (prevents failures) |
| 15 | **Notifications** (desktop + sound when a long render finishes), "shut down when done" | render managers | S | Medium |
| 16 | **Auto-update and crash log export** (opt-in, no telemetry by default) | all desktop apps | M | High for maintenance |
| 17 | **Host integrations**: DaVinci Resolve script, Premiere/AE CEP/UXP panel, Nuke gizmo calling the HTTP API | official plugin, Cattery | L | High, but overlaps the official paid plugin |
| 18 | **ComfyUI custom node** that calls the same API | community | M | Medium |
| 19 | **Multi-GPU and a remote worker** (send jobs to another machine on the LAN) | render farms | L | Medium |
| 20 | **Hint creation inside the app** (paint a first-frame matte, or click-to-select with a segmentation model) | Roto Brush, Magic Mask | L | High; today users must bring their own matte |
| 21 | **Blue-screen and any-colour support** | all classic keyers | L, depends on the model | Not possible in the GUI alone |
| 22 | **Localisation** (Arabic, Urdu, Spanish, Hindi, Chinese, ...) and RTL layout | many | M | Medium |

## 4. Quality and engineering gaps in this project

* **Real-model testing**: nothing has been rendered with the actual weights yet (no GPU was available when this was built). Add a self-hosted GPU runner or a manual "golden clip" check before each release.
* **End-to-end UI tests in CI**: a Playwright smoke test exists only as an ad-hoc script. Move it into `ci.yml`.
* **Windows CI**: tests run on Linux only (they call `python3`). Make the test helpers use `python` on Windows and add a Windows job so `install.bat`-adjacent code paths (junctions, `taskkill`) are exercised.
* **Code signing and SmartScreen**: required before a public Windows release (see `docs/BUILDING.md`).
* **Accessibility audit**: keyboard focus and labels are in place, but run axe or Lighthouse and test with a screen reader.
* **Large-file uploads**: clips are copied into the app's data folder. For multi-GB footage a "link to file in place" option (desktop only) would avoid the copy.
* **Job persistence across restart**: interrupted jobs are marked failed. Resuming a half-done render needs engine support.
* **Disk hygiene**: add a storage page (uploads, proxies, previews, temp) with one-click cleanup.
* **Docs**: short video/GIF tutorial, troubleshooting page for the five most common errors (driver too old, out of VRAM, ffmpeg missing, port in use, antivirus quarantine).

## 5. Licence constraints that shape the roadmap

The engine licence is share-alike and non-commercial in spirit: anything built on it that you publish must be free of charge, the name "CorridorKey" must stay, and companies above the revenue threshold must buy seats from Corridor Digital. Consequences:

* A paid "Pro" tier, a paid cloud render service, or selling the bundle is **not allowed** without a separate agreement (contact@corridordigital.com).
* Donations and sponsorship links are allowed as long as everything stays usable for free.
* Features 17 and 19 (host plug-ins, remote workers) overlap Corridor Digital's commercial plug-in business, so discuss them with the licensor first.

## 6. Suggested order

**v2.2 "Daily driver"**: presets (1), in/out range (2), batch (3), audio passthrough (4), middle-of-clip test render, image sequence input, GPU/VRAM monitor (14), notifications (15), advanced engine panel.

**v2.3 "Review and polish"**: A/B render compare (12), single-frame preview (5), matte edge tools (7), background replacement preview (8), scopes and overlays (9), thumbnails (13).

**v2.4 "Pipeline"**: colour management (10), garbage matte / ROI (6), project files (11), auto-update and crash logs (16), Windows CI and Playwright in CI.

**v3 "Creation"**: hint creation inside the app (20), ComfyUI node (18), localisation (22).
