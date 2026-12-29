# SPDX-License-Identifier: MIT
"""scripts/ck_propagate.py on footage with a moving, textured box.   python3 tests/passes/test_propagate.py"""
import shutil, subprocess, sys, tempfile, unittest
from pathlib import Path
import numpy as np, cv2

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import ck_propagate as P

W, H, FRAMES = 320, 180, 50


def ff(*a): subprocess.run(['ffmpeg', '-y', '-v', 'error', *a], check=True)


def box_x(n): return int(20 + n * 2.4)


class Propagate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix='ck-prop-'))
        cls.video = cls.tmp / 'move.mp4'
        # textured background and a textured grey box that moves right 2.4 px per frame
        ff('-f', 'lavfi', '-i', f'color=c=0x30a050:s={W}x{H}:r=25:d=2,noise=alls=40:allf=u:all_seed=7[bg]'.replace('[bg]', ''),
           '-f', 'lavfi', '-i', 'color=c=0x909090:s=80x80:r=25:d=2,noise=alls=40:allf=u:all_seed=11',
           '-filter_complex', "[0][1]overlay=x='20+t*60':y=50,format=yuv420p", '-c:v', 'libx264', '-crf', '12', str(cls.video))

    @classmethod
    def tearDownClass(cls): shutil.rmtree(cls.tmp, ignore_errors=True)

    def mask_at(self, n):
        m = np.zeros((H, W), np.uint8); x = box_x(n); m[50:130, x:x + 80] = 255
        p = self.tmp / f'k{n}.png'; cv2.imwrite(str(p), m); return str(p)

    def run_cli(self, keys, out):
        import json
        return P.main(['--video', str(self.video), '--keyframes', json.dumps([{'frame': f, 'mask': self.mask_at(f)} for f in keys]), '--out', str(out), '--width', str(W), '--height', str(H), '--fps', '25'])

    def frames(self, f):
        r = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(f), '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], capture_output=True)
        return np.frombuffer(r.stdout, np.uint8).reshape(-1, H, W)

    def iou(self, mask, n):
        truth = np.zeros((H, W), bool); x = box_x(n); truth[50:130, x:x + 80] = True
        got = mask > 127
        return (got & truth).sum() / max(1, (got | truth).sum())

    def test_one_keyframe_follows_the_motion_both_ways(self):
        out = self.tmp / 'one.mp4'
        self.assertEqual(self.run_cli([20], out), 0)
        fr = self.frames(out)
        self.assertEqual(len(fr), FRAMES)
        for n in (20, 30, 40, 10, 2):
            self.assertGreater(self.iou(fr[n], n), 0.8, f'frame {n}')

    def test_two_keyframes_blend_and_stay_accurate_in_between(self):
        out = self.tmp / 'two.mp4'
        self.assertEqual(self.run_cli([0, 49], out), 0)
        fr = self.frames(out)
        for n in (0, 12, 25, 37, 49):
            self.assertGreater(self.iou(fr[n], n), 0.85, f'frame {n}')

    def test_a_keyframe_is_exact_and_bad_input_is_refused(self):
        out = self.tmp / 'exact.mp4'
        self.assertEqual(self.run_cli([0, 30, 49], out), 0)
        self.assertGreater(self.iou(self.frames(out)[30], 30), 0.97)
        self.assertEqual(self.run_cli([999], self.tmp / 'bad.mp4'), 1)
        self.assertEqual(P.main(['--video', str(self.video), '--keyframes', '[]', '--out', str(self.tmp / 'e.mp4'), '--width', str(W), '--height', str(H)]), 1)


if __name__ == '__main__':
    unittest.main(verbosity=1)
