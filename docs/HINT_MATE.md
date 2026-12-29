# Hint Mate

A **hint** tells CorridorKey where the subject is. A rough hint is enough: CorridorKey still does the real keying (hair, motion blur, spill). Hint Mate makes one without leaving the app, and shows it as a red tint over your picture.

Open **Hint Mate** in the right panel. The hint is for the **first frame of the render range** (frame 1 when there is no range); Studio moves the playhead there when you start painting.

## Ways to make a hint

| Way | When it helps |
|---|---|
| **Paint** with brush, eraser, lasso (add or cut), rectangle (add or cut) | Any footage; you know what the subject is |
| **First guess from the screen colour** (green, blue or a picked colour) | Green or blue screen. Tolerance, softness, clean-up, fill holes, keep the largest region |
| **First guess from depth** | The subject is clearly nearer than the background and you made the Depth pass (see `docs/PASSES.md`) |
| **Smart select** (click the subject; Shift-click or right-click what is not) | **Magic wand** always works (colour area, tolerance slider). **SAM 2.1** (AI, Apache-2.0) when its optional model is installed; **SAM 3** lets you describe the subject in words |
| **Keyframes** | Paint a few frames, let the motion of the picture carry the hint between them (optical flow, no model). Add a keyframe where it drifts |
| **Use a render as the hint** | Iterate: take the matte (or the refined matte) of a finished take and steer the next render with it |

Every first guess is loaded into the painter, so you can fix mistakes with the brush before you save it. **Save painting as first-frame hint** replaces the current first-frame hint.

For a hint that follows the whole clip, use **Make hint video** (screen colour or depth) or **Use shown take**. The hint video appears in the viewer as a layer (use the red overlay mode to check it).

## Keys

`[` and `]` change the brush size. In a lasso: Enter, double-click or click the first corner to finish; Backspace removes the last corner; Esc cancels. Undo and redo are in the panel.

## Tips

* Set **Hint quality** lower for a rough hint, higher for a clean one.
* A hint video made from the screen colour measures the screen colour once, on the hint frame, so the matte does not flicker.
* Hints from a render (**Use shown take**) are padded with black outside the rendered range, so they line up with the source frames.
* The screen-colour measure ignores shadows on the screen (it uses colour, not brightness), but strongly spilled or very dark areas can still be wrong. Paint over them.

## Smart select

Pick the **Smart select** tool, then click the subject. Each click is sent with the earlier ones; the mask is loaded into the painter so you can fix it by hand. **Magic wand** grows from the clicked colour (connected, with a tolerance). **SAM 2 (AI)** finds the whole object; it needs the optional *Meta SAM 2.1 (small)* model from the Models page and the Python package `sam2` in the engine environment (`pip install sam2`). SAM 2 loads for every click (a few seconds); the click is not kept in memory between clicks.

## Keyframes

Switch on **Paint on any frame**, paint the subject, press **Add as keyframe**, move to another frame and repeat. **Carry across the clip** writes a hint video: between two keyframes the mask is carried forward from the first and backward from the second and blended; before the first and after the last it is carried one way. The carrying follows ordinary motion of the picture and keeps the mask's edge from lagging; it does not understand objects, so check the result (red overlay) and add a keyframe where it drifts. Click a keyframe number to load it back into the painter.

## SAM 3: describe the subject in words

Choose **SAM 3 (words)** in Smart select, type what you want ("the person in red", "the car"), tick that you have read the SAM License, and press **Find in this frame**. SAM 3 finds every match (the ones it is sure about, or the best one) and loads them as one mask into the painter. It needs the Python package `sam3` (Python 3.12+, PyTorch 2.7+) in the engine environment. The checkpoints are a **gated** download: ask for access to `facebook/sam3` on Hugging Face and save your token under *Models, Hugging Face access* (`docs/HF_TOKEN.md`); the app passes it to SAM 3 for that one step and the package downloads the model the first time. The SAM License allows commercial use with conditions; read it.

## Not included

SAM 3 video tracking: the image model is used, one frame at a time. Use keyframes to carry a hint across the clip.
