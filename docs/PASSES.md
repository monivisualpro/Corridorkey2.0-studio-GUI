# Passes for compositing

Passes are extra layers made from your footage: **depth, normal, ambient occlusion (AO), flat colour and specular**. They let you put a keyed subject into a 3D scene, relight it, add fog or defocus, or ground it with a contact shadow.

They describe the **whole picture**, not only the subject. Cut them with the matte from a render (multiply, or use the alpha in your compositor).

## Make them

Studio, right panel, **Passes**: tick the passes, choose PNG (16-bit) or EXR (float), press **Make passes**. The run waits for any render that is using the graphics card, then works through the clip (or only the render range). Each pass becomes a layer in the viewer so you can compare it with the source. Depth can be shown through a colour ramp (viewer only).

The geometry comes from **MoGe-2** by default, the same model CorridorKey already downloads (Models, "MoGe-2"). Nothing extra is needed. You can choose another depth model instead (see below).

## What is in each file

| Pass | PNG 16-bit | EXR | Notes |
|---|---|---|---|
| Depth | grey, near = white over the whole clip (or far = white if you switch that on) | **float32 true depth** in channel `Z`, model units | The range is the clip-wide near and far (see `manifest.json`). EXR keeps real values |
| Normal | RGB = 0.5 + 0.5 × n, camera space | RGB (half float) | **OpenGL**: x right, y up, z toward the viewer. **DirectX**: green flipped. Pick in the options |
| AO | grey, white = open, black = occluded | `Y` (half float) | Computed from depth and normals. "Reach" is a share of the median scene depth |
| Flat colour | RGB sRGB | RGB (half float) | **Approximate.** The lighting that the surface shape explains is divided out |
| Specular | grey | `Y` (half float) | **Approximate** with the Fast method (small bright highlights); from the non-diffuse residual with the AI method |
| Roughness | grey, 0 = smooth, 1 = rough | `Y` (half float) | **AI method only** (Marigold IID appearance) |
| Metallic | grey, 0 = dielectric, 1 = metal | `Y` (half float) | **AI method only** |

Files are written at the **full size of the clip**, named like `shot_depth/shot_depth.000042.exr` (the number is the source frame). A `manifest.json` next to them records the frame range, depth range, conventions, field of view and the settings.

## Using them in a compositor

| Host | Depth | Normal | AO / flat / specular |
|---|---|---|---|
| **Nuke** | Read the EXR; channel `Z`. ZDefocus, ZBlur and ZMerge accept it. For PNG, Grade to the range in the manifest | Read the EXR as RGB; use Relight / a PositionToPoints-style node with the camera field of view from the manifest | Read as normal images; multiply AO over colour |
| **Fusion / Resolve** | Z channel of the EXR feeds Depth Blur, Fog, Z to World Position | Normal map into a Shader or "Fast Noise"-free relight with Shader / Reflect nodes | Merge nodes; AO as Multiply |
| **After Effects** | Use the PNG as a Depth Matte for Lens Blur or Fast Box blur and fog | Use as a Map for relighting with Shine or a light layer | Use as layers with blend modes (Multiply for AO, Add for specular) |
| **Blender** | Use as a Z pass or displace map; EXR depth in the compositor | OpenGL normal map into a Normal Map input (switch to DirectX in the options if it looks inverted) | Image Texture nodes |

Tip: for 3D placement, the field of view in the manifest is the one the model estimated.

## Depth model: MoGe-2 or Depth Anything 3

| | MoGe-2 (default) | Depth Anything 3 metric, large |
|---|---|---|
| Download | already installed | optional model (Models page, about 1.4 GB) |
| Python package | none | `pip install depth-anything-3` in the engine environment |
| Gives | depth, normals and the camera in one pass | metric depth in metres (`focal x output / 300`, as the model's documentation says); normals are worked out from the depth |
| Licence | MIT | Apache-2.0 |

Both work one frame at a time. Try both on your footage and keep the steadier one; the clip-wide range and the smoothing option apply to either.

## Depth model

| | MoGe-2 (default) | Depth Anything 3 metric | Depth Anything V2 small / base / large |
|---|---|---|---|
| Download | already installed | optional (about 1.4 GB) | optional (0.1 / 0.4 / 1.3 GB) |
| Python package | none | `pip install depth-anything-3` | `pip install transformers` |
| Gives | depth, normals and camera | metric depth in metres; normals worked out from it | **relative** depth only (no true distances, arbitrary units, a 60 degree view assumed); normals worked out from it |
| Licence | MIT, commercial OK | Apache-2.0, commercial OK | small Apache-2.0 (commercial OK); **base and large CC BY-NC 4.0: non-commercial** |

Pick the model in the Passes panel (the non-commercial ones are marked in red). All work one frame at a time; the clip-wide range and the smoothing option apply to each. Relative depth is fine for grading, fog and depth slices; use MoGe-2 or Depth Anything 3 when real distances or normals matter.

## Fast or AI for the material passes

**Fast** is built in: no download, quick, approximate. **AI (Marigold IID)** uses two optional models from the Models page: *lighting* gives albedo for **Flat colour** and the non-diffuse residual for **Specular**; *appearance* gives **Roughness** and **Metallic**. They need `pip install diffusers accelerate` in the engine environment and use the graphics card, so lower the working size if memory runs out. Their licence (CreativeML Open RAIL++-M) allows commercial use with use-based restrictions: you confirm you have read it before the download. See `docs/MODEL_LICENCES.md`.

## Graphics memory: one model at a time, only when you ask

Nothing is loaded when the app starts. Pressing **Make passes** starts a separate Python process that works in **stages**; each model is loaded for its own stage, **unloaded and its memory handed back (garbage collection, CUDA cache cleared) before the next one loads**, and the process exits at the end, which returns everything to the card:

1. **geometry** (MoGe-2, Depth Anything 3 or V2): depth, normals, camera. Skipped when you only ask for AI material passes or Specular.
2. **image maths** (no model): writes depth, normal, AO, and the Fast flat colour and specular.
3. **lighting** (Marigold IID): AI flat colour and specular. Skipped for the Fast method.
4. **appearance** (Marigold IID): roughness and metallic.

The log shows each load and unload and how much memory the process still holds after each stage. Missing models or packages are detected **before** any stage starts. If a stage runs out of memory, the card is cleaned and the message says to lower the working size.

The three kinds of work are separate and take turns on the card (one at a time): **keying** (the CorridorKey render), **passes**, and **click-to-select** (SAM 2, which loads for the click and unloads right after). Matte tools, Hint Mate painting, the magic wand, keyframe carrying, the relight preview and the backdrop preview use **no** graphics card.

## Relight preview

The **Relight preview** button in a finished pass run opens a quick relight of the current frame: flat colour (or the source if there is no flat pass) lit by one movable light with the normals, AO and specular. Drag on the picture to move the light. It is a preview made in your browser from the passes, so you can judge them before you export. It is not a renderer.

## Limits (please read)

* Depth from one image is an **estimate**. MoGe-2 gives metric-scaled depth, but each frame is estimated on its own, so it can shimmer a little. The clip-wide range and the **depth smoothing** option reduce it. It is not a scan.
* With the Fast method, Flat colour and Specular are **approximations** from classical image processing. They work best on clean, evenly lit footage. The AI method is better but was **not run with the real model** here (no GPU): its wrapper was tested against a stand-in that returns what the `diffusers` Marigold pipeline returns.
* The geometry models need the same NVIDIA GPU as CorridorKey. If there is not enough memory, lower the working size.
* The geometry step was not run with the real model in the environment this was built in (no GPU). The maths around it, the file writers, the queue and the interface were tested end to end with an exact synthetic scene, and EXR files were read back with an independent decoder.

## Use depth to make a hint

In **Hint Mate → First guess from depth**, choose the band of depth that is the subject. See `docs/HINT_MATE.md`.
