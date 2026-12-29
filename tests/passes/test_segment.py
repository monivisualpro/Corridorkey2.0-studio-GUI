# SPDX-License-Identifier: MIT
"""scripts/ck_segment.py: the SAM 3 text-prompt wrapper against a stand-in with the documented interface.   python3 tests/passes/test_segment.py"""
import sys, types, tempfile, unittest, io, contextlib
from pathlib import Path
import numpy as np, cv2

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import ck_segment as S


def install_fake_sam3(masks, scores, raises=None):
    """Registers modules shaped like the documented sam3 package: build_sam3_image_model, Sam3Processor.set_image / set_text_prompt."""
    calls = {}
    class Proc:
        def __init__(self, model): calls['model'] = model
        def set_image(self, image): calls['size'] = image.size; return {'state': 1}
        def set_text_prompt(self, state, prompt):
            calls['prompt'] = prompt
            if raises: raise raises
            return {'masks': masks, 'boxes': np.zeros((len(scores), 4)), 'scores': scores}
    mb = types.ModuleType('sam3.model_builder'); mb.build_sam3_image_model = lambda: object()
    pr = types.ModuleType('sam3.model.sam3_image_processor'); pr.Sam3Processor = Proc
    pkg = types.ModuleType('sam3'); model = types.ModuleType('sam3.model')
    sys.modules.update({'sam3': pkg, 'sam3.model_builder': mb, 'sam3.model': model, 'sam3.model.sam3_image_processor': pr})
    return calls


def remove_fake():
    for k in [k for k in sys.modules if k == 'sam3' or k.startswith('sam3.')]: del sys.modules[k]


class Sam3(unittest.TestCase):
    def tearDown(self): remove_fake()

    def test_instances_the_model_is_sure_about_become_one_mask(self):
        a = np.zeros((1, 8, 8), np.float32); a[0, :4, :4] = 1
        b = np.zeros((1, 8, 8), np.float32); b[0, 4:, 4:] = 1
        c = np.zeros((1, 8, 8), np.float32); c[0, :, 7] = 1
        calls = install_fake_sam3(np.stack([a, b, c]), np.array([0.9, 0.7, 0.2], np.float32))
        m = S.sam3(np.zeros((8, 8, 3), np.uint8), 'the person in red')
        self.assertEqual(calls['prompt'], 'the person in red'); self.assertEqual(calls['size'], (8, 8))
        self.assertTrue(m[0, 0] and m[7, 4] and not m[0, 7]); self.assertEqual(m.dtype, bool)

    def test_when_nothing_is_sure_the_best_instance_is_kept(self):
        a = np.zeros((2, 8, 8), np.float32); a[0, :2] = 1; a[1, 6:] = 1
        install_fake_sam3(a, [0.3, 0.4])
        m = S.sam3(np.zeros((8, 8, 3), np.uint8), 'thing')
        self.assertTrue(m[7, 0] and not m[0, 0])

    def test_no_match_says_so_in_plain_words(self):
        install_fake_sam3(np.zeros((0, 1, 8, 8), np.float32), [])
        with self.assertRaises(SystemExit) as ctx: S.sam3(np.zeros((8, 8, 3), np.uint8), 'unicorn')
        self.assertIn('found nothing', str(ctx.exception))

    def test_a_gated_model_explains_how_to_get_access_and_to_save_the_token(self):
        install_fake_sam3(None, [], raises=RuntimeError('401 Client Error: gated repo, access to model facebook/sam3 is restricted'))
        with self.assertRaises(SystemExit) as ctx: S.sam3(np.zeros((8, 8, 3), np.uint8), 'x')
        self.assertIn('Hugging Face access', str(ctx.exception)); self.assertIn('facebook/sam3', str(ctx.exception))

    def test_missing_package_says_what_to_install(self):
        remove_fake()
        with self.assertRaises(SystemExit) as ctx: S.sam3(np.zeros((8, 8, 3), np.uint8), 'x')
        self.assertIn('Python package for SAM 3', str(ctx.exception)); self.assertIn('github.com/facebookresearch/sam3', str(ctx.exception))

    def test_command_line_end_to_end_with_the_documented_interface(self):
        tmp = Path(tempfile.mkdtemp())
        cv2.imwrite(str(tmp / 'f.png'), np.zeros((40, 60, 3), np.uint8))
        m = np.zeros((1, 1, 40, 60), np.float32); m[0, 0, 10:30, 20:50] = 1
        install_fake_sam3(m, [0.95])
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = S.main(['--image', str(tmp / 'f.png'), '--points', '[]', '--text', 'a box', '--out', str(tmp / 'o.png'), '--backend', 'sam3'])
        self.assertEqual(rc, 0, buf.getvalue())
        out = cv2.imread(str(tmp / 'o.png'), cv2.IMREAD_GRAYSCALE)
        self.assertEqual(out[20, 30], 255); self.assertEqual(out[2, 2], 0)

    def test_command_line_refuses_an_empty_request_and_reports_errors_as_lines(self):
        tmp = Path(tempfile.mkdtemp()); cv2.imwrite(str(tmp / 'f.png'), np.zeros((10, 10, 3), np.uint8))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.assertEqual(S.main(['--image', str(tmp / 'f.png'), '--points', '[]', '--out', str(tmp / 'o.png'), '--backend', 'sam3']), 1)
            remove_fake()
            self.assertEqual(S.main(['--image', str(tmp / 'f.png'), '--points', '[]', '--text', 'x', '--out', str(tmp / 'o.png'), '--backend', 'sam3']), 1)
        self.assertIn('error: click the subject first', buf.getvalue()); self.assertIn('error: the Python package for SAM 3', buf.getvalue())


if __name__ == '__main__':
    unittest.main(verbosity=1)
