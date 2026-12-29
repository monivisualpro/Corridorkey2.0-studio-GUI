# What changed from the original AI Studio export, and why

## Fake features replaced with real ones
* **Model downloader** simulated progress with timers and never wrote a file. Now it downloads for real (resume, retry, checksums, disk check).
* **Render jobs** were a timer that "finished" with no output. Now they run `infer.py`, track real progress and collect real results.
* **Clip import** created a browser blob URL that never reached the server, so no render could use it. Now clips are uploaded and probed.
* **GPU detection** returned a hard-coded "RTX Hardware (CUDA Ready)". Now it uses `nvidia-smi` and a real PyTorch probe.
* **"1-click engine install"** only returned a script text. Now it runs the install and shows the log.
* **Alpha / depth / normal viewer modes and brush-stroke hinting** were CSS mock-ups using bundled stock images. Replaced by real result playback; hints are uploaded matte files, which is what the engine actually accepts.

## Wrong information corrected
* Engine builds for ROCm, DirectML, CPU and TensorRT were offered, but the engine hard-requires CUDA. Only the tested CUDA 12.8 and experimental 12.6 builds remain.
* The model list contained an unused MoGe ViT-L file and truncated placeholder checksums. The list now matches `scripts/download_weights.py` (pinned revisions), and C-RADIO downloads its full repository listing, not one file.
* Host "integration" files (Resolve macro, Nuke gizmo, After Effects script) were non-functional stubs. Replaced by the HTTP API, a tested Python client and a watch-folder script.

## Security and robustness
* Server bound to all interfaces; now loopback only with Host/Origin checks.
* `PATCH` config accepted arbitrary keys; now whitelisted and validated. Render parameters are range-checked.
* Job inputs referenced arbitrary file paths; now clip ids only.
* Job history persists; interrupted jobs are marked failed; cancelling kills the whole process tree.

## Removed
* `@google/genai`, Gemini API key plumbing and the unused AI Studio metadata.
* The engine zip that was shipped inside `public/` (served to every visitor, duplicated the engine).
* Five stock images of unknown origin and the Inno Setup / batch installers that referenced removed files.

## Licensing
Added MIT licence for the GUI, `NOTICE.md`, generated `THIRD_PARTY_LICENSES.md`, SPDX headers on scripts, and a Licenses tab in the app. The engine's licence is untouched.

## Hotfix: `No module named 'moge.utils.geometry_torch'`
Your project zip shipped the vendored MoGe package without three files that its model code imports: `moge/utils/geometry_torch.py`, `geometry_numpy.py` and `tools.py`. The engine only reaches those imports while loading the model, so the render failed after it had started.

* **Fixed:** the three files were restored into `engine/CorridorKey2.0/third_party/MoGe/moge/utils/` from Microsoft's MoGe repository (MIT, already covered by `third_party/MoGe/LICENSE`). The engine folder is therefore no longer byte-identical to the zip you received; this is the only change to it.
* **Prevented:** `scripts/check_engine_imports.py` statically verifies every first-party import of the engine. The app runs it before every render (new pre-render check "engine files"), shows it in Setup, and **Setup, Repair engine files** downloads any missing MoGe file automatically.
* **Clearer error:** a missing module now says whether an engine file or a Python package is missing and which button fixes it.
* **Electron:** an installed app copy of the engine is refreshed when the bundled engine revision changes (weights, models and the Python environment are kept), so already-installed users get the fix too.
* **Tests:** 7 new tests, including a regression test that removes the files again and checks that the problem is detected and repaired.

Limits: the restored files were checked by static import resolution and against the pinned `utils3d` API, not executed (no GPU or PyTorch in the build sandbox). If a render still fails after this, send me the new "Why it failed" text.

## 2.2.0: matte tools, image sequences, blue screen, comparison slider
Nothing in the existing workflow changed: every new feature is opt-in and the engine's own output files are never modified.

* **Compare** (replaces the old three-way Source/Wipe/Result switch): pick any layer as A and as B, then view A, a draggable slider (left/right or top/bottom, arrow keys, double-click to centre), B, or a red matte overlay (shows removed or kept areas). Works across renders and refined versions.
* **Matte tools** ("refine"): shrink/grow, feather, close holes, clip black/white, invert, and a garbage matte drawn on the viewer (keep or remove shapes, draggable corners). Runs on a finished render into a separate `refined/` folder (alpha, rebuilt cutout alpha, rebuilt checker), with an instant single-frame before/after. Can run automatically after each render.
* **Image sequences**: EXR/PNG/JPEG folders, renumbered in natural order on import, with frame rate and linear-light options; passed to the engine with `--frame_dir_fps` / `--frame_dir_linear`.
* **Blue screen (experimental)**: channel swap before the engine and swap back on foreground, checker and cutout. Video only.
* Bug found by pixel tests and fixed: ffmpeg's `lutyuv` caps gray at 235, which would have dimmed whites in clip levels; plain `lut` is used instead.
* Tests: 81 TypeScript tests (pixel-level checks of every matte tool, blue-screen colour round trip, sequence import), 14 install.bat scenarios and a 38-step Chromium test.

Limits: the garbage matte is one static shape for the whole clip (no keyframes or tracking); matte tools need the video Alpha output (not EXR); blue-screen quality is unproven on real footage; none of this was run with the real model weights.

## 2.3.0: timeline, render range, takes, status bar
* **Render range**: choose in and out frames on a filmstrip timeline (drag, arrow keys, `I` / `O`). The engine can only render "the first N frames", so the clip is trimmed with ffmpeg into a temporary near-lossless copy first (videos and image sequences, combined with blue-screen mode and with a hint video, which is trimmed to the same range). Test renders now start at the range start.
* **Frame alignment**: every rendered layer knows which source frame it starts at, so compare views stay in sync and say so when the playhead is outside a rendered range.
* **Takes**: finished renders are tabs, Take A, Take B and so on, instead of a drop-down. Clip cards show a status badge.
* **Side-by-side** compare mode and a 1:1 pixel zoom.
* **Status bar** with live GPU memory and load, free disk, memory and queue (`/api/system/live`).
* **Undo / redo** of render and matte-tool settings.
* Tests: 91 TypeScript tests (range videos identified by colour, sequence trimming, hint trimming, filmstrip, GPU parsing) and a 38-step Chromium test.

Not built: saved projects, a left icon rail, a viewer-type dropdown (A and B selectors cover it), and any "fits in GPU memory" estimate, which needs the engine's own planner.

## 2.5.0: Hint Mate, compositing passes, audio, notifications
Plan and research: `docs/PASSES_AND_HINT_MATE_PLAN.md`. User guides: `docs/PASSES.md`, `docs/HINT_MATE.md`.

* **Hint Mate** (roadmap item 20, the painted and masked hint): paint on the frame with brush, eraser, lasso and rectangle (add or cut), undo and redo, a red tint over the picture, an eyedropper. First guesses from the **screen colour** (green, blue or picked; tolerance, softness, clean-up, fill holes, keep the largest region, feather) or from a **slice of the depth pass**, for one frame or the whole clip, loaded into the painter so they can be fixed by hand. **Use a render as the hint** turns a take (or its refined matte) into the hint video for the next render, padded to line up with the source. A hint video shows as a viewer layer.
* **Passes** for 3D and 2D compositing: **depth, normal, ambient occlusion, flat colour, specular** from `scripts/ck_passes.py`. Geometry comes from MoGe-2, which CorridorKey already downloads, so there is nothing new to install. PNG 16-bit or EXR (own writer, float32 true depth in channel `Z`), full clip size, frame ranges, clip-wide depth range, temporal smoothing, OpenGL or DirectX normals, a `manifest.json`. Pass runs queue next to renders and share the GPU (one at a time). Viewer layers per pass, depth colour ramp, **relight preview** with a movable light.
* **Smart select** in Hint Mate: click the subject (Shift or right-click for what is not): **magic wand** (always) or **SAM 2.1** (Apache-2.0, optional model). **Keyframed hint videos**: paint a few frames, the motion carries the hint between them (optical flow with interior-motion edge correction).
* **Backdrop preview**: the keyed subject over a colour, gradient, checker or your own picture, with backdrop blur and light wrap, from the render's fg and (refined) matte.
* **Models and licences**: every model on the Models page shows **Commercial use OK / with terms / Non-commercial** with the reason, and an optional model whose licence is not plain permissive (Depth Anything V2 base and large: CC BY-NC; Marigold IID: RAIL use restrictions; SAM 3: SAM License) does not download until you tick that you have read its licence; the server enforces it. SAM 2.1, Depth Anything 3 and Depth Anything V2 small are Apache-2.0. CorridorKey's own weights are shown as Non-commercial, which is what their licence says (see `docs/MODEL_LICENCES.md`).
* **More models, as asked**: **Marigold IID** (lighting and appearance) for AI Flat colour and Specular and new **Roughness** and **Metallic** passes; **Depth Anything V2** small, base and large as depth models (relative depth; base and large are non-commercial); **SAM 3** text prompts in Hint Mate. All written to the libraries' documented APIs and tested against stand-ins; **not run with real weights** (no GPU here).
* **Hugging Face token** (for gated models such as SAM 3, and fewer rate limits): paste it on the Models page (checked with Hugging Face, shown only as its first and last characters), or set `HF_TOKEN`. Stored in the data folder readable by the owner only, sent only to the Hugging Face address, never logged, changeable only from the server's own computer. Gated models without a token, or refused with one, now say exactly what to do. Step-by-step guide on the page and in `docs/HF_TOKEN.md`.
* **Viewer navigation**: the **mouse wheel zooms** (no key needed) towards the cursor, so the point under the pointer stays put (0.1× to 32×, smooth on trackpads); the **middle mouse button pans** at any zoom level and over the painter and matte tools without painting. Ctrl + wheel and left-drag pan still work as before.
* **Depth Anything 3 as the depth model** (Apache-2.0, optional): choose it next to MoGe-2 in the Passes panel. Metric depth in metres; normals are worked out from the depth. Written to the model's documented API (`DepthAnything3.from_pretrained(...).inference([path])`, `metres = focal x output / 300`).
* **Scopes and display controls** (roadmap items 9 and, in part, 10): a **Scopes** dialog with waveform, RGB parade, histogram and vectorscope of the frame under the playhead for any layer, with channel statistics, and for matte layers the share of **opaque, transparent and partly transparent** pixels (a quick measure of how decisive a key is). A **Display** panel with exposure (stops), gamma and a channel view (R, G, B, luma) that change what you see, not the files; the settings are remembered. Not a full colour-management system: there is no OCIO or ICC support, and previews are the 8-bit sRGB preview videos.
* **Passes load their model only when asked**: the passes script works in stages (geometry model, then image maths). The model is loaded for its stage, unloaded and the card cleaned (garbage collection, CUDA cache) before the rest is written, also when a stage fails or runs out of memory. A stage that is not needed is skipped (Specular alone loads no model), and a missing model or package is reported before anything loads.
* **Audio passthrough** (roadmap item 4): the engine writes silent video; the original sound is put back into the picture results for the rendered range (the matte stays silent). Switch off with "Keep the original sound".
* **Notifications** (roadmap item 15): "Notify when done" in the status bar gives a chime and a desktop notice when a render finishes while the window is in the background.
* Internals: a shared GPU gate between renders and pass runs; a queued render that is cancelled while waiting for the card no longer starts.
* API: `/api/passes`, `/api/clips/:id/hint-mate/*`, `/api/jobs/:id/take-to-hint`, `replace=1` on hint upload (documented in Integrations).
* Tests: 174 TypeScript tests, 53 Python tests (the passes maths on an exact synthetic scene, EXR read back by an independent decoder, the model wrappers against stand-ins, optical-flow propagation on moving footage), and seven Chromium scripts (38, 25, 20, 8, 9, 11 and 10 steps). The tests no longer write into the real data folder.
* Bug found while testing and fixed: two chained `tpad` filters silently dropped frames when padding a hint video, and padding in 16-bit grey made "black" not black. Padding now uses one filter after conversion, checked by pixel values.
* The fake engine used by the tests now writes silent video like the real one (it used to copy the source audio, which hid the audio feature).

**Honest limits**
* The geometry step (MoGe-2 on a GPU) was **not run with the real model**: there is no GPU here. The model loading follows the engine's own code path and the weights CorridorKey already requires; everything around it was tested with an exact synthetic scene (a sphere in front of a wall).
* With the Fast method, flat colour and specular are **approximations** (lighting removal by surface orientation; a top-hat of the smallest colour channel).
* Depth from a single image can shimmer between frames; smoothing helps, it is not a scan.

Not built: OCIO/ICC colour management, SAM 3 video tracking, Video Depth Anything.
The AI models (SAM 2.1, SAM 3, Depth Anything 3 and V2, Marigold IID) were **not run with real weights** (no GPU here). Their wrappers follow the libraries' documented APIs and were tested against stand-ins.

## 2.4.0: projects, batch rendering, presets
* **Projects**: a switcher in the top bar. Every project has its own clips, renders (Queue shows the project name when there are several), render settings, per-clip render ranges and selected clip, all auto-saved on the server. Deleting a project removes its clips and renders (files only if you agree) and is refused while something renders or when it is the last project. Clips and renders created by older versions are moved into the first project automatically (tested with a legacy data folder).
* **Batch**: select clips and render them all with the current settings. Clips that cannot use the settings (for example a hint is required but missing) are skipped with the reason.
* **Presets**: built-in and saved presets, applied from the inspector. Saving under an existing name replaces it; at most 50 saved presets.
* **Bug found by the new browser test and fixed**: switching projects quickly could load a stale copy of the settings and auto-save it over the newer one. Pending edits are now saved before a switch, the project list is refreshed afterwards, and the Studio stays mounted while you visit other tabs.
* API: `/api/projects`, `/api/presets`, `?project=` filters, `--project` in the Python client.
* Tests: 102 TypeScript tests and a 38-step Chromium test.

Not built: moving a clip between projects, duplicating a project together with its media, importing or exporting a project file.
