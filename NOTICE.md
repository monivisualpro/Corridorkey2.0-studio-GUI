# Notice: which licence covers what

Corridorkey2.0 studio-GUI is made of three kinds of material. They are **not** all under the same licence.

| Part | Where | Licence | Holder |
|---|---|---|---|
| The GUI: web interface, local server, scripts, Electron wrapper, tests | everything **outside** `engine/` | **MIT** (see `LICENSE`) | Moni Visual Pro |
| The CorridorKey 2.0 engine (Python code) and its model weights | `engine/CorridorKey2.0/` and the downloaded `weights/` | **Corridor Key Licence 2.0** (CC BY-NC-SA 4.0 plus additional terms), see `engine/CorridorKey2.0/LICENSE` | Corridor Digital LLC |
| Third-party models fetched on demand | `engine/CorridorKey2.0/vfms/` (not shipped) | NVIDIA Open Model Licence (C-RADIOv4), MIT (MoGe-2), Apache-2.0 / CC BY 4.0 (DeepMind RVM) | NVIDIA, Microsoft, Google DeepMind |
| Vendored third-party code | `engine/CorridorKey2.0/third_party/` | MIT and Apache-2.0, see `THIRD_PARTY_NOTICES.md` in the engine folder. Three files (`moge/utils/geometry_torch.py`, `geometry_numpy.py`, `tools.py`) were restored from microsoft/MoGe (MIT) | Microsoft, Meta |
| npm libraries | bundled into `dist/` | MIT / ISC / Apache-2.0 / BSD, see `THIRD_PARTY_LICENSES.md` | their authors |

## Why the GUI can be MIT while the engine is not

The GUI never links to the engine's code. It starts `infer.py` as a separate program and talks to it over command-line arguments and log output. The GUI source therefore stays your own work and can carry the MIT licence.

The engine folder is **unchanged upstream material**. Its licence file is kept intact and it is not relicensed. If you redistribute this repository as a whole, the engine part still has to follow its own licence, which among other things requires that:

* anything you publish that builds on the engine is free of charge (donations are fine),
* public derivatives keep the same or equivalent licence terms and the name "CorridorKey",
* the engine and weights are not resold, repackaged as a paid product, or offered as a paid service,
* organisations above US$20 million annual revenue buy a CorridorKey seat per user (<https://corridorkey.com>),
* commercial software that wants to embed the engine needs a written agreement (contact@corridordigital.com).

Images and videos *you produce* with the tool belong to you and may be used commercially.

This file is a plain-language summary and not legal advice. If in doubt, read the full licence texts or ask a lawyer.

## Attribution

* **CorridorKey** was created by Zachary Harris and Corridor Digital. Weights: <https://huggingface.co/nikopueringer/CorridorKey2.0>
* **C-RADIOv4-SO400M** by NVIDIA. **MoGe-2** by Microsoft. **RVM / representations4d** by Google DeepMind. **DINOv2** by Meta.
* The GUI uses React, Express, Tailwind CSS and Lucide icons (see `THIRD_PARTY_LICENSES.md`).

## Sample clip

`public/assets/greenscreen_sample.mp4` is a synthetic test pattern that came with the original GUI project. Its original author is not recorded. Replace it with a clip you own if you plan to redistribute the repository.
