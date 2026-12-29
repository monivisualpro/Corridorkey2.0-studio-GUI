# Plan: Hint Mate, compositing passes and what was still missing

This is the plan the 2.5 work follows. It was written before the code, then updated with what actually shipped (section 7).

## 1. The request, turned into problems

| You asked for | The real problem | Where it sits in the app |
|---|---|---|
| Depth, normal, AO, specular and colour-flat maps for 3D and 2D compositing | Give compositors the extra "AOV" layers that a keyed subject needs to sit in a new shot: relight it, fog it, defocus it, place it in 3D | New **Passes** section and layers in the viewer, a new job type next to Render |
| A hint mate, painted or masked on frames or images, to help keying and selection | Today a hint must be made in another program and uploaded. Make it inside the viewer, see it over the picture, and make it from the shot itself | New **Hint Mate** tools drawn over the viewer, feeding the existing `--hint_first_frame` / `--hint_video` |
| "What is left and not built yet" | Roadmap items that are cheap, safe and testable in this code base | Section 7 |
| Be creative, use open source and commercial ideas | Connect the pieces so each one improves another (depth helps selection, a render becomes the next hint) | Phase 4 |

## 2. Design rules (kept from the earlier versions)

1. **Nothing existing changes behaviour.** The engine folder stays untouched; new features are opt-in and write to their own folders.
2. **No fake features.** If something needs a model that is not installed, the button says so and links to Models. Where a classical (non-AI) method exists it ships as the always-available "fast" mode, labelled as approximate.
3. **Reuse what is already on the machine.** CorridorKey already downloads **MoGe-2 ViT-B (normal)** for its own features. That same model produces depth, normals and a point map. So depth and normal passes need **no extra download**.
4. **Everything testable without a GPU** is tested for real (pixels checked). Anything that needs real weights is isolated behind one small script and covered by a contract test with a stand-in backend. It is never described as "verified on real footage" unless it was.
5. **Licence first.** Only models whose licence allows free use together with this project are offered by default; non-commercial ones are listed but marked.

## 3. Research: what exists and what fits

> **Update (2.5):** every model below that was kept is offered with its licence shown (Commercial use OK / with terms / Non-commercial) and, where the licence is not plain permissive, a confirmation before download. See `docs/MODEL_LICENCES.md`.

### 3.1 Geometry passes (depth, normal)

| Option | Gives | Licence (checked Dec 2026) | Verdict |
|---|---|---|---|
| **MoGe-2 ViT-B normal** (Microsoft) | metric-scale point map, depth, **normal**, mask, field of view, one forward pass | MIT, **already installed with CorridorKey** | **Default.** Zero extra downloads |
| Depth Anything 3 (ByteDance): Small, Base, Mono-Large, Metric-Large | relative or metric depth, camera rays, sky mask | Apache-2.0 for those four. Large, Giant and Nested are CC-BY-NC | Optional better-depth backend (roadmap) |
| Video Depth Anything | temporally steady depth | Small is Apache-2.0, Base and Large are CC-BY-NC | Answer to depth flicker (roadmap). Phase 2 reduces flicker with a clip-wide range and temporal smoothing instead |
| Marigold depth and normals | diffusion based, very detailed | Apache-2.0 code, RAIL++-M weights | Slow per frame, kept for stills |

### 3.2 Material passes (colour-flat, specular)

| Option | Gives | Licence | Verdict |
|---|---|---|---|
| **Fast mode (built in)** | flat colour by shading removal, specular by highlight separation | MIT (our code) | Always available, approximate, runs on CPU |
| **Marigold IID "lighting" v1.1** (ETH PRS) | albedo, diffuse shading, **non-diffuse residual** | CreativeML Open RAIL++-M (use-restricted, commercial use allowed) | Best match: albedo = colour-flat, residual = specular. Optional download (Phase 5) |
| Marigold IID "appearance" v1.1 | albedo, roughness, metallic | same | Adds roughness and metallic later |
| RGB-to-X (Adobe) | albedo, normal, roughness, metallic, irradiance, and X-to-RGB (relight by diffusion) | research code | Reference only: shows where relighting is going |

### 3.3 Ambient occlusion

No model is needed. AO is a **geometry** result: with a point map and normals, a screen-space horizon-style estimate (sample the neighbourhood, count how much geometry sits above the surface) is the same technique game engines use. It is deterministic, fast, and fully testable.

### 3.4 Hint Mate (selection)

| Option | What it does | Licence | Verdict |
|---|---|---|---|
| **Paint, erase, lasso, rectangle** on the frame | Human intent, exactly what the engine's "hint quality" levels describe (clean matte, rough matte, scribble) | ours | Phase 1 |
| **Screen-colour auto hint** | Pick or auto-detect the screen colour, get a first matte, clean it up (fill holes, keep the largest island) | ours | Phase 1. No download, tested pixel by pixel |
| **Take to hint** | Turn a finished render's alpha into the hint for the next render (iterate) | ours | Phase 1 |
| SAM 2.1 (Meta) | click or box to select, video propagation | Apache-2.0 | Phase 5 optional |
| SAM 3 (Meta) | text and exemplar prompts ("the person in red") | SAM License, gated download, Python 3.12+ | Later, behind an access token |
| MatAnyone 2 | first-frame mask to a fine video matte | NTU S-Lab, **non-commercial** | Listed only. It overlaps with CorridorKey's job anyway |
| Commercial reference tools | Resolve Magic Mask, After Effects Roto Brush, Runway | paid | UX reference: paint over the picture, see the matte tinted red, propagate |

## 4. Phases

| Phase | Name | Delivers | Needs GPU? |
|---|---|---|---|
| 0 | Plan and research | this document | no |
| 1 | **Hint Mate** | paint/erase/lasso/rectangle on the frame, red overlay of the hint, screen-colour auto hint (frame and whole clip), take-to-hint, hint opacity and invert, server tests | no |
| 2 | **Passes engine** | `studio_tools/ck_passes.py`, pass jobs in the queue, depth, normal, AO, flat colour, specular, PNG16 or EXR sequences, previews, manifest, clip-wide depth range, temporal smoothing | MoGe step yes, rest no |
| 3 | **Passes in the app** | Passes section, viewer layers with depth colour ramp, normal check, export folder, host cheat sheet | no |
| 4 | **Creative links** | depth gate in Matte tools, depth slice as selection, 2.5D relight preview (normal + flat + specular + AO + a movable light) | no |
| 5 | **Optional models** | catalogue entries and scripts for SAM 2.1 click-to-select and Marigold IID (flat colour and specular by AI) | yes |
| 6 | **Quality and docs** | tests, CI, CHANGES, README, roadmap, licences | no |

## 5. What each pass means for a compositor

| Pass | Encoding written | Typical use |
|---|---|---|
| Depth | PNG16 (near = white, clip-wide range) or float EXR in model units | defocus, fog and atmosphere, depth-based colour, depth slice as a matte |
| Normal | RGB, 0.5 + 0.5 n, OpenGL (default) or DirectX convention, camera space | relight, rim light, environment reflection, 3D re-projection |
| AO | grey, white = open, black = occluded | contact shadow, multiply onto colour to ground the subject |
| Flat colour | sRGB, lighting removed | recolour, relight from scratch, texture work |
| Specular | grey or RGB highlights | add or remove shine, match to the new plate |

A relight is: `flat * (ambient * AO + sum(light * max(0, N.L))) + specular_term`. Phase 4 builds exactly that in the viewer so you can judge the passes before exporting them.

## 6. Risks and honest limits

* Depth from one image is an estimate. MoGe-2 is metric-scaled but each frame is estimated alone, so depth can shimmer a little between frames. Phase 2 reduces it (clip-wide range, optional smoothing). It is not a lidar.
* Fast-mode flat colour and specular are **approximations** (shading removal and highlight separation). The AI mode is better and slower.
* Passes are made from the RGB footage, **not from the matte**. They describe the whole frame; use the alpha to cut them.
* None of the GPU steps could be run in the build sandbox (no GPU, no weights). They are covered by contract tests with a stand-in backend.

## 7. What shipped (2.5.0)

| Phase | Result |
|---|---|
| 0 Plan and research | This document |
| 1 Hint Mate | Painter overlay (brush, eraser, lasso, rectangle, undo, red tint), screen-colour first guess for a frame and for the whole clip, depth-slice first guess, take-to-hint, hint video as a viewer layer, eyedropper. 23 server tests and a 16-step browser test |
| 2 Passes engine | `scripts/ck_passes.py` (depth, normal, AO, flat colour, specular), a built-in EXR writer, previews, manifest, clip-wide depth range and smoothing. Pass jobs in a queue that shares the GPU with renders. 22 Python tests, 11 server tests |
| 3 Passes in the app | Passes panel, five viewer layers, depth colour ramp, manifest download, run list. Part of a 17-step browser test |
| 4 Creative links | Depth slice to hint (frame and whole clip), 2.5D relight preview with a movable light |
| 5 Optional AI models | SAM 2.1 and SAM 3 click-to-select and text prompts (`scripts/ck_segment.py`), Depth Anything 3 and V2 as extra depth models, Marigold IID lighting and appearance for AI flat colour, specular, roughness and metallic (`scripts/ck_passes.py`), as optional entries on the Models page that never count as required. Tested against stand-ins that return what the libraries return, **not run with real weights** (no GPU here) |
| 5c Later additions | Depth Anything 3, scopes and display controls, viewer wheel zoom and middle-button pan, Hugging Face token and commercial-use labels |
| 5b Also | Keyframed hint videos by optical flow (`scripts/ck_propagate.py`, tested on moving footage), backdrop preview (colour, gradient, checker, picture, blur, light wrap) |
| 6 Quality and docs | Tests, CI, docs (`PASSES.md`, `HINT_MATE.md`), roadmap, integration docs |

Also built from the open roadmap items: audio passthrough (item 4) and finish notifications (item 15).
