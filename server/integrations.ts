import fs from 'node:fs';
import path from 'node:path';
import type { IntegrationDoc } from '../shared/types';
import { APP_ROOT } from './env';

function readScript(name: string): string {
  try {
    return fs.readFileSync(path.join(APP_ROOT, 'scripts', name), 'utf-8');
  } catch {
    return `# ${name} was not found next to the app. Reinstall Corridorkey2.0 studio-GUI.`;
  }
}

export function integrationDocs(baseUrl: string): IntegrationDoc[] {
  const api = `# Corridorkey2.0 studio-GUI HTTP API

Base address: ${baseUrl}
The server only listens on this computer unless you start it with HOST=0.0.0.0.

## 1. Import a clip
curl -X POST --data-binary @shot.mp4 \\
  -H "Content-Type: application/octet-stream" \\
  "${baseUrl}/api/clips?name=shot.mp4"
  -> { "clip": { "id": "...", "frames": 150, "fps": 25, ... } }

## 2. Optional: attach a hint (first-frame matte or full hint video)
curl -X POST --data-binary @matte.png \\
  -H "Content-Type: application/octet-stream" \\
  "${baseUrl}/api/clips/CLIP_ID/hints?kind=first_frame&name=matte.png"
  -> { "hint": { "id": "..." } }

## 3. Start a job
curl -X POST ${baseUrl}/api/jobs \\
  -H "Content-Type: application/json" \\
  -d '{"clipId":"CLIP_ID","name":"Shot 010","params":{
        "outputs":["alpha","cutout"],"despillStrength":0.6,"outputFormat":"video"}}'
  -> 201 { "job": { "id": "...", "status": "queued" } }
  -> 422 { "error": "...", "issues": [ { "code": "weights_missing", ... } ] } when the engine is not ready

## 4. Follow progress
curl ${baseUrl}/api/jobs/JOB_ID
  -> status: queued | processing | completed | failed | cancelled, progress 0-100, stage, logs

## 5. Collect results
Every entry in job.outputs has a downloadUrl. EXR sequences are folders: use job.outputDir.

## Image sequences (EXR, PNG, JPEG: one file type per sequence)
curl -X POST ${baseUrl}/api/clips/sequence -H "Content-Type: application/json" \\
  -d '{"name":"plate","fps":24,"linear":true}'            -> { "clip": { "id": "CLIP_ID" } }
# then, for every frame in order (index 0, 1, 2 ...):
curl -X POST --data-binary @plate.0001.exr -H "Content-Type: application/octet-stream" \\
  "${baseUrl}/api/clips/CLIP_ID/frames?index=0&name=plate.0001.exr"
curl -X POST ${baseUrl}/api/clips/CLIP_ID/finalize       -> clip is ready to render

## Projects and presets
GET  /api/projects                list projects (id, name, clipCount, jobCount, settings)
POST /api/projects {"name":"Shoot 2","copySettingsFrom":"PROJECT_ID"}
Add ?project=PROJECT_ID when importing a clip (POST /api/clips) or listing clips and jobs. Without it the first project is used.
GET  /api/presets                 built-in and saved render-setting presets (draft = the params to send with a job)

## Render only part of a clip
Add "rangeStart" and "rangeEnd" (0-based, inclusive source frames) to the job params, for example 43 and 193.
The clip is trimmed before keying; job.startFrame tells you where the result begins in the source.

## Blue screen (experimental, video only)
Add "screenColor":"blue" to the job params. The blue and green channels are swapped around the engine.

## Matte tools (non-destructive; needs the alpha output as video)
curl -X POST ${baseUrl}/api/jobs/JOB_ID/refine -H "Content-Type: application/json" \\
  -d '{"shrink":4,"feather":1.5,"closeHoles":10,"clipBlack":0.05,"clipWhite":0.95,"invert":false,
       "garbage":[{"mode":"keep","points":[{"x":0.05,"y":0.05},{"x":0.95,"y":0.05},{"x":0.95,"y":0.95},{"x":0.05,"y":0.95}]}]}'
Results land in job.refine.outputs (originals are untouched). Pass the same object as params.autoRefine
when creating a job to run it automatically. DELETE /api/jobs/JOB_ID/refine removes the refined files.

## Passes for compositing: depth, normal, AO, flat colour, specular
curl -X POST ${baseUrl}/api/passes -H "Content-Type: application/json" \\
  -d '{"clipId":"CLIP_ID","params":{"kinds":["depth","normal","ao"],"format":"exr","rangeStart":0,"rangeEnd":99,
       "normalConvention":"opengl","workLongEdge":1280}}'      -> 201 { "run": { "id": "...", "status": "queued" } }
GET  /api/passes/RUN_ID            status, progress, outputs[] (one image sequence per pass), depth {near, far}
GET  ${baseUrl}/media/passes/RUN_ID/manifest.json   file patterns, depth range, normal convention, field of view
Sequences are written to run.outputDir as NAME_depth/NAME_depth.000000.exr (PNG 16-bit or EXR, at the clip's full size).
The geometry comes from MoGe-2, which CorridorKey already downloads. Runs share the graphics card with renders (one at a time).

## Hint Mate: make a hint without leaving the app
POST /api/clips/CLIP_ID/hint-mate/key        {"frame":0,"key":{"screen":"green","tolerance":0.16}}   -> a PNG of the guess
POST /api/clips/CLIP_ID/hint-mate/key-apply  {"kind":"first_frame"|"video","frame":0,"key":{...}}     -> becomes the hint
POST /api/clips/CLIP_ID/hint-mate/depth-apply {"runId":"RUN_ID","kind":"video","frame":0,"key":{"min":0.5,"max":1}}
POST /api/jobs/JOB_ID/take-to-hint           {"source":"raw"|"refined"}   -> the render's matte becomes the next hint video
POST /api/clips/CLIP_ID/hints?kind=first_frame&replace=1   upload a painted PNG and replace the current first-frame hint

## Hugging Face token (optional, for gated models)
GET    ${baseUrl}/api/hf-token                     -> { "set": true, "source": "saved", "masked": "hf_A…2345" }  (never the token itself)
PUT    ${baseUrl}/api/hf-token   {"token":"hf_..."} checked with Hugging Face first; changing it works only from the server's own computer
DELETE ${baseUrl}/api/hf-token
Models carry "commercial": "yes" | "terms" | "no", "commercialNote", "needsAcceptance" and "licenceAccepted" in GET /api/models. PUT /api/models/MODEL_ID/licence {"accepted":true} confirms a licence (a restricted model will not download without it).

## Other endpoints
GET  /api/preflight            can this machine render right now?
POST /api/jobs/JOB_ID/cancel   stop a queued or running job
GET  /api/models               model download state
`;
  return [
    {
      id: 'rest-api',
      name: 'HTTP API',
      description: 'Every action in the app is available over HTTP, so any script or pipeline tool can drive the keyer.',
      files: [{ name: 'api-reference.txt', language: 'bash', description: 'Endpoints with curl examples for this server.', content: api }],
    },
    {
      id: 'python-client',
      name: 'Python client',
      description: 'One-file client (standard library only): upload, key, wait, download.',
      files: [{ name: 'ck_client.py', language: 'python', description: 'python ck_client.py shot.mp4 --outputs alpha cutout', content: readScript('ck_client.py') }],
    },
    {
      id: 'watch-folder',
      name: 'Watch folder',
      description:
        'Drop clips into a folder and get keyed results back. Works with DaVinci Resolve, After Effects, Premiere, Nuke or anything else that can render a file to disk.',
      files: [{ name: 'ck_watch_folder.py', language: 'python', description: 'python ck_watch_folder.py ./incoming --out ./keyed', content: readScript('ck_watch_folder.py') }],
    },
  ];
}
