# Model licences and commercial use

Every model in the Models page is labelled **Commercial use OK**, **Commercial use with terms** or **Non-commercial**. Hover the label (or read the line under the description) for the reason. This page is a summary, not legal advice: read each licence before you rely on it.

**Confirmation before download.** An optional model whose licence is not plain permissive (non-commercial, or with use restrictions) does not download until you tick *I have read the licence and accept its terms* on its card. SAM 3 has the same tick in the Smart select panel. Permissive models need no tick. The confirmation is remembered in the data folder and can be withdrawn.

## The optional models

| Model | Used for | Licence | Commercial |
|---|---|---|---|
| Meta SAM 2.1 (small) | click-to-select in Hint Mate | Apache-2.0 | **yes** |
| Depth Anything 3, metric (large) | depth model for the passes (metres) | Apache-2.0 | **yes** |
| Depth Anything V2, small | depth model for the passes (relative) | Apache-2.0 | **yes** |
| Depth Anything V2, base | depth model for the passes (relative) | CC BY-NC 4.0 | **no, non-commercial** |
| Depth Anything V2, large | depth model for the passes (relative) | CC BY-NC 4.0 | **no, non-commercial** |
| Marigold IID, lighting v1.1 | AI flat colour and specular | CreativeML Open RAIL++-M | with terms: commercial use allowed, with use-based restrictions |
| Marigold IID, appearance v1.1 | roughness and metallic | CreativeML Open RAIL++-M | with terms |
| Meta SAM 3 (downloaded by its own package) | text prompts in Hint Mate | SAM License, gated on Hugging Face | with terms: commercial use allowed with its conditions |

If you work commercially, pick the ones marked yes or with terms. The Depth Anything V2 base and large models are flagged in red wherever they can be chosen.

## The models CorridorKey itself needs

| Model | Licence | Commercial |
|---|---|---|
| CorridorKey 2.0 weights and its foundation statistics | Corridor Key Licence 2.0 (CC BY-NC-SA 4.0 with extra terms) | **no**: non-commercial |
| NVIDIA C-RADIOv4 | NVIDIA Open Model License | with terms |
| MoGe-2 ViT-B normal | MIT | yes |
| Robust Video Matting (small) | Apache-2.0 code, CC BY 4.0 weights | yes (attribution) |

**Important:** the keying model the whole app is built around is published under a **non-commercial** licence. This app cannot change that and does not hide it: the Models page shows it in red. If you work commercially, check the licence terms (and the revenue threshold they mention) with the publisher before you use CorridorKey's output in paid work.

## Not offered

MatAnyone 2 (non-commercial, and it overlaps with CorridorKey's own job), Depth Anything 3 Large/Giant and Video Depth Anything Base/Large (CC BY-NC), RGB-to-X (research code).

## Hugging Face token

Some models are *gated*: you must sign in and accept their licence on Hugging Face before they download (SAM 3 is one). See `docs/HF_TOKEN.md`.
