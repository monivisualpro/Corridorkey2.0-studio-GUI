# SPDX-License-Identifier: MIT
"""Starts the real server against the stand-in engine and runs tests/ui/smoke.py in Chromium.

    npm run build && python3 tests/ui/run.py      (UI_SHOTS=/some/dir to keep screenshots,
                                                   UI_SCRIPT=hintmate.py to run another script)
"""
import os, shutil, subprocess, sys, tempfile, time, urllib.request

root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
tmp = tempfile.mkdtemp(prefix='ck-ui-')
engine = os.path.join(tmp, 'engine')
shutil.copytree(os.path.join(root, 'tests', 'fixtures', 'fake-engine'), engine)
for rel in ['weights/corridorkey_v2.safetensors', 'weights/foundation_stats.safetensors', 'vfms/cradio/C-RADIOv4-SO400M/model.safetensors',
            'vfms/cradio/C-RADIOv4-SO400M/config.json', 'vfms/moge/model.pt', 'vfms/rvm/pretrain_rvm_small16_256_204031069.npz']:
    p = os.path.join(engine, rel); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'wb').write(b'\0' * 2048)

assets = os.path.join(tmp, 'assets'); os.makedirs(os.path.join(assets, 'frames'))
ff = lambda *a: subprocess.run(['ffmpeg', '-y', '-v', 'error', *a], check=True)
ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=25:d=2,format=yuv420p', os.path.join(assets, 'shot.mp4'))
ff('-f', 'lavfi', '-i', 'color=c=0x00b141:s=320x180:r=25:d=2', '-vf', 'drawbox=x=100:y=40:w=110:h=100:color=0x808080:t=fill,format=yuv420p', os.path.join(assets, 'green.mp4'))
ff('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=0.24', os.path.join(assets, 'frames', 'plate_%04d.png'))

port = os.environ.get('PORT', '3199')
env = dict(os.environ, NODE_ENV='production', PORT=port, CK_DATA_DIR=os.path.join(tmp, 'data'), CK_ENGINE_DIR=engine, CK_SKIP_GPU_CHECK='1', CK_PASSES_BACKEND='synthetic', CK_SEGMENT_BACKEND='synthetic')
srv = subprocess.Popen(['npx', 'tsx', 'server/index.ts'], cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
code = 1
try:
    for _ in range(60):
        try: urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=1); break
        except Exception: time.sleep(0.5)
    code = subprocess.run([sys.executable, os.path.join(root, 'tests', 'ui', os.environ.get('UI_SCRIPT', 'smoke.py')), f'http://127.0.0.1:{port}', assets]).returncode
finally:
    try: os.killpg(srv.pid, 15)
    except ProcessLookupError: pass
    shutil.rmtree(tmp, ignore_errors=True)
sys.exit(code)
