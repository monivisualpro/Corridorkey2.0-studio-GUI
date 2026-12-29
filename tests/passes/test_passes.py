# SPDX-License-Identifier: MIT
"""Tests for scripts/ck_passes.py. The maths is checked on an exact synthetic scene (a sphere in front of a wall),
the command line is run end to end with the synthetic backend and real ffmpeg. No GPU or model is needed.

    python3 tests/passes/test_passes.py
"""
import json, math, os, re, shutil, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import numpy as np
import cv2
import ck_passes as P

W, H = 160, 120


def scene(wobble=0.0, index=0):
    be = P.SyntheticBackend(W, H, wobble=wobble)
    g = be.infer(np.zeros((H, W, 3), np.uint8), index)
    depth, valid = P.fill_invalid_depth(g.depth)
    return g, depth, P.finalize_normal(g.normal, valid)


class Normals(unittest.TestCase):
    def test_encoding_and_conventions(self):
        g, depth, n = scene()
        gl = P.encode_normal(n, 'opengl'); dx = P.encode_normal(n, 'directx')
        c = gl[H // 2, W // 2]
        np.testing.assert_allclose(c, [0.5, 0.5, 1.0], atol=0.03)          # facing the viewer: flat blue
        # a point on the upper part of the sphere leans up: OpenGL green > 0.5, DirectX green < 0.5
        y = int(H * 0.38)
        self.assertGreater(gl[y, W // 2, 1], 0.55); self.assertLess(dx[y, W // 2, 1], 0.45)
        np.testing.assert_allclose(gl[..., 0], dx[..., 0]); np.testing.assert_allclose(gl[..., 2], dx[..., 2])
        # right side of the sphere leans right in both
        self.assertGreater(gl[H // 2, int(W * 0.58), 0], 0.6)

    def test_flat_wall_and_unknown_pixels_face_the_camera(self):
        n = P.finalize_normal(np.zeros((4, 4, 3), np.float32), np.ones((4, 4), bool))
        np.testing.assert_allclose(n[..., 2], -1.0)
        flipped = P.finalize_normal(np.tile(np.array([0, 0, 1], np.float32), (2, 2, 1)), np.ones((2, 2), bool))
        np.testing.assert_allclose(flipped[..., 2], -1.0)

    def test_normals_from_depth_match_the_exact_ones(self):
        g, depth, n = scene()
        est = P.normals_from_depth(depth, g.K)
        m = (np.abs(n[..., 2]) < 0.9) & (n[..., 2] > -0.99)  # sloped part of the sphere, away from the silhouette
        m[:, :3] = m[:, -3:] = False
        m &= cv2.erode((np.abs(n[..., 2] + 1) > 1e-3).astype(np.uint8), np.ones((5, 5))) > 0
        err = np.degrees(np.arccos(np.clip((est * n).sum(-1), -1, 1)))[m]
        self.assertGreater(m.sum(), 200)
        self.assertLess(float(np.median(err)), 6.0)


class Depth(unittest.TestCase):
    def test_normalise_near_is_white_and_clamps(self):
        d = np.array([[1.0, 2.0, 3.0, 9.0, 0.1]], np.float32)
        np.testing.assert_allclose(P.normalize_depth(d, 1.0, 3.0), [[1, 0.5, 0, 0, 1]])
        np.testing.assert_allclose(P.normalize_depth(d, 1.0, 3.0, invert=True), [[0, 0.5, 1, 1, 0]])

    def test_range_ignores_one_odd_frame(self):
        near, far = P.depth_range([4.0, 4.1, 3.9, 0.2, 4.0], [8.0, 8.1, 7.9, 80.0, 8.0])
        self.assertAlmostEqual(near, 4.0); self.assertAlmostEqual(far, 8.0)
        near, far = P.depth_range([5.0], [5.0])
        self.assertGreater(far, near)

    def test_unknown_depth_becomes_far(self):
        d = np.array([[1.0, np.inf], [np.nan, 3.0]], np.float32)
        f, v = P.fill_invalid_depth(d)
        self.assertTrue(np.isfinite(f).all()); self.assertEqual(v.sum(), 2); self.assertGreaterEqual(f[0, 1], 2.9)

    def test_smoothing_reduces_flicker(self):
        raw = [scene(0.08, i)[1] for i in range(30)]
        def jitter(seq): return float(np.mean([abs(np.median(a) - np.median(b)) for a, b in zip(seq[1:], seq[:-1])]))
        smoothed, prev = [], None
        for d in raw:
            prev = P.smooth_depth(prev, d, 0.6); smoothed.append(prev)
        self.assertLess(jitter(smoothed), jitter(raw) * 0.6)
        self.assertIs(P.smooth_depth(None, raw[0], 0.5), raw[0])
        self.assertIs(P.smooth_depth(raw[0], raw[1], 0.0), raw[1])


class AmbientOcclusion(unittest.TestCase):
    def test_contact_shadow_next_to_the_sphere_and_open_far_away(self):
        g, depth, n = scene()
        ao = P.ambient_occlusion(depth, g.K, n, radius=0.6, strength=1.0)
        self.assertEqual(ao.shape, depth.shape)
        self.assertTrue(((ao >= 0) & (ao <= 1)).all())
        near_sphere = ao[H // 2, W // 2 + 27]                     # wall, just beside the sphere's silhouette (radius is about 25 px)
        far_corner = ao[3, 3]
        top_of_sphere = ao[H // 2, W // 2]                          # convex front of the sphere: open
        self.assertLess(near_sphere, far_corner - 0.05)
        self.assertGreater(top_of_sphere, 0.93)
        self.assertGreater(far_corner, 0.93)

    def test_strength_darkens_and_zero_strength_is_white(self):
        g, depth, n = scene()
        a1 = P.ambient_occlusion(depth, g.K, n, 0.6, 0.4); a2 = P.ambient_occlusion(depth, g.K, n, 0.6, 1.0)
        self.assertLessEqual(float(a2.mean()), float(a1.mean()))
        np.testing.assert_allclose(P.ambient_occlusion(depth, g.K, n, 0.6, 0.0), 1.0)

    def test_distant_background_does_not_darken_a_near_subject(self):
        d = np.full((60, 80), 2.0, np.float32); d[:, 40:] = 50.0   # near left half, far right half
        K = (80.0, 80.0, 40.0, 30.0)
        n = P.normals_from_depth(d, K)
        ao = P.ambient_occlusion(d, K, n, radius=0.1)
        self.assertGreater(float(ao[30, 10:30].min()), 0.95)


class FlatColour(unittest.TestCase):
    def lit_sphere(self, albedo):
        g, depth, n = scene()
        L = np.array([-0.5, -0.6, -0.62], np.float32); L /= np.linalg.norm(L)
        lam = np.clip((n * L).sum(-1), 0, 1)
        shade = 0.15 + 0.85 * lam
        lin = np.clip(albedo[None, None, :] * shade[..., None], 0, 1)
        return P.linear_to_srgb(lin), n, ~(np.abs(n[..., 2] + 1) < 1e-4) | True, g

    def test_removes_the_lighting_from_a_uniform_sphere(self):
        srgb, n, valid, g = self.lit_sphere(np.array([0.5, 0.35, 0.2], np.float32))
        sphere = np.abs(n[..., 2] + 1) > 1e-3
        sphere = cv2.erode(sphere.astype(np.uint8), np.ones((5, 5))) > 0
        lum = P.luminance(P.srgb_to_linear(srgb))
        coef = P.fit_shading(lum, n, np.ones(lum.shape, bool))
        flat = P.flat_colour(srgb, n, np.ones(lum.shape, bool), coef, 1.0)
        def cv(x): v = P.luminance(P.srgb_to_linear(x))[sphere]; return float(v.std() / v.mean())
        self.assertGreater(cv(srgb), 0.2)
        self.assertLess(cv(flat), cv(srgb) * 0.4)
        # the colour (hue ratio) is kept
        px = flat[sphere].mean(0); self.assertGreater(px[0], px[1]); self.assertGreater(px[1], px[2])

    def test_strength_zero_leaves_the_picture_alone(self):
        srgb, n, valid, g = self.lit_sphere(np.array([0.5, 0.5, 0.5], np.float32))
        lum = P.luminance(P.srgb_to_linear(srgb)); coef = P.fit_shading(lum, n, np.ones(lum.shape, bool))
        out = P.flat_colour(srgb, n, np.ones(lum.shape, bool), coef, 0.0)
        np.testing.assert_allclose(out, srgb, atol=0.01)

    def test_keeps_a_painted_pattern(self):
        a = np.array([0.6, 0.6, 0.6], np.float32); srgb, n, v, g = self.lit_sphere(a)
        stripes = ((np.arange(W) // 8) % 2 == 0).astype(np.float32)[None, :, None] * 0.5 + 0.5
        lin = P.srgb_to_linear(srgb) * stripes
        img = P.linear_to_srgb(lin)
        coef = P.fit_shading(P.luminance(lin), n, np.ones((H, W), bool))
        flat = P.flat_colour(img, n, np.ones((H, W), bool), coef, 1.0)
        row = P.luminance(P.srgb_to_linear(flat))[H // 2, int(W * 0.4):int(W * 0.6)]
        self.assertGreater(row.max() / max(row.min(), 1e-3), 1.4, 'stripes survive')


class Specular(unittest.TestCase):
    def test_small_bright_spot_is_found_and_large_white_area_is_not(self):
        img = np.full((H, W, 3), 0.45, np.float32)
        img[40:46, 60:66] = 1.0                      # a small highlight on a mid surface
        img[80:120, 100:160] = 0.95                  # a large white area (a shirt)
        s = P.specular_map(img, long_edge=0)
        self.assertGreater(s[43, 63], 0.3)
        self.assertLess(float(s[:30, :30].max()), 0.02)
        self.assertLess(float(s[95:115, 110:150].max()), 0.05)

    def test_gain_scales(self):
        img = np.full((H, W, 3), 0.4, np.float32); img[40:44, 60:64] = 0.9
        a, b = P.specular_map(img, gain=1.0, long_edge=0), P.specular_map(img, gain=0.3, long_edge=0)
        self.assertGreater(float(a.max()), float(b.max()))


class DepthAnything3Wrapper(unittest.TestCase):
    def test_network_output_becomes_metres_and_the_camera_follows_the_resize(self):
        net = np.full((20, 40), 3.0, np.float32)                       # the network worked at 40 x 20
        K = np.array([[60.0, 0, 20.0], [0, 60.0, 10.0], [0, 0, 1]], np.float32)
        g = P.DA3Backend.to_geometry(net, K[None], 160, 80)            # the frame is 160 x 80
        self.assertEqual(g.depth.shape, (80, 160))
        np.testing.assert_allclose(g.depth, 60.0 * 3.0 / 300.0, rtol=1e-5)   # metres = focal * output / 300
        self.assertEqual(g.K, (240.0, 240.0, 80.0, 40.0))              # scaled by 4 in both directions
        self.assertIsNone(g.normal)

    def test_without_intrinsics_a_sixty_degree_view_is_assumed(self):
        g = P.DA3Backend.to_geometry(np.ones((10, 20), np.float32), None, 20, 10)
        self.assertAlmostEqual(2 * math.degrees(math.atan(10 / g.K[0])), 60, delta=0.01)

    def test_infer_calls_the_documented_api_with_a_file_path(self):
        calls = []
        class Pred: pass
        class Model:
            def inference(self, images):
                calls.append(images); p = Pred(); p.depth = np.full((1, 12, 16), 2.0, np.float32)
                p.intrinsics = np.array([[[30.0, 0, 8.0], [0, 30.0, 6.0], [0, 0, 1]]], np.float32); return p
        b = P.DA3Backend.__new__(P.DA3Backend); b.model = Model(); b.frame = Path(tempfile.mkdtemp()) / 'f.png'
        g = b.infer(np.zeros((24, 32, 3), np.uint8), 0)
        self.assertEqual(calls, [[str(b.frame)]]); self.assertTrue(b.frame.exists())
        self.assertEqual(g.depth.shape, (24, 32)); self.assertAlmostEqual(float(g.depth[0, 0]), 30.0 * 2.0 / 300.0, places=5)

    def test_missing_package_and_model_are_reported_before_anything_loads(self):
        out = Path(tempfile.mkdtemp()); eng = Path(tempfile.mkdtemp())
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = P.main(['--input', 'x.mp4', '--width', '64', '--height', '36', '--count', '1', '--output_dir', str(out), '--passes', 'depth', '--backend', 'da3', '--engine_dir', str(eng)])
        self.assertEqual(rc, 1); self.assertRegex(buf.getvalue(), r'Depth Anything 3 is missing|depth_anything_3'); self.assertNotIn('loading', buf.getvalue())


class FakeAppearance:
    target_properties = {'albedo': {'prediction_space': 'srgb'}, 'roughness': {'prediction_space': 'linear'}, 'metallicity': {'prediction_space': 'linear'}}
    def __call__(self, image, **kw):
        w, h = image.size
        pred = np.zeros((3, h, w, 3), np.float32); pred[1] = 0.8; pred[2] = 0.2
        class O: pass
        o = O(); o.prediction = pred; return o


class FakePipe:
    """Looks like diffusers.MarigoldIntrinsicsPipeline: predictions for albedo, shading and residual."""
    def __init__(self, space):
        self.target_properties = {'albedo': {'prediction_space': space[0]}, 'shading': {'prediction_space': 'linear'}, 'residual': {'prediction_space': space[1]}}
        self.calls = []
    def __call__(self, image, **kw):
        self.calls.append(kw)
        w, h = image.size
        pred = np.zeros((3, h, w, 3), np.float32)
        pred[0] = 0.25; pred[1] = 0.5; pred[2] = 0.1
        class Out: pass
        o = Out(); o.prediction = pred
        return o


class MarigoldWrapper(unittest.TestCase):
    def make(self, space):
        m = P.MarigoldIID.__new__(P.MarigoldIID)
        m.pipe = FakePipe(space); m.steps = 4; m.kind = 'lighting'
        return m

    def test_albedo_and_residual_are_picked_by_name_and_converted_to_the_right_space(self):
        m = self.make(('srgb', 'linear'))
        a, r = m.decompose(np.zeros((6, 8, 3), np.uint8))
        self.assertEqual(a.shape, (6, 8, 3)); np.testing.assert_allclose(a, 0.25, atol=1e-6); np.testing.assert_allclose(r, 0.1, atol=1e-6)
        m = self.make(('linear', 'srgb'))
        a, r = m.decompose(np.zeros((6, 8, 3), np.uint8))
        np.testing.assert_allclose(a, P.linear_to_srgb(np.full((6, 8, 3), 0.25, np.float32)), atol=1e-5)
        np.testing.assert_allclose(r, P.srgb_to_linear(np.full((6, 8, 3), 0.1, np.float32)), atol=1e-5)
        self.assertEqual(m.pipe.calls[0]['num_inference_steps'], 4)

    def test_channel_first_output_and_wrong_model_are_handled(self):
        m = self.make(('srgb', 'linear'))
        class CF(FakePipe):
            def __call__(self, image, **kw):
                o = FakePipe.__call__(self, image, **kw); o.prediction = o.prediction.transpose(0, 3, 1, 2); return o
        m.pipe = CF(('srgb', 'linear'))
        a, r = m.decompose(np.zeros((6, 8, 3), np.uint8)); self.assertEqual(a.shape, (6, 8, 3))
        m.pipe.target_properties = {'albedo': {}, 'roughness': {}, 'metallicity': {}}
        with self.assertRaises(SystemExit) as ctx: m.decompose(np.zeros((6, 8, 3), np.uint8))
        self.assertIn('lighting model', str(ctx.exception))

    def test_appearance_model_gives_roughness_and_metallic_maps(self):
        m = P.MarigoldIID.__new__(P.MarigoldIID); m.pipe = FakeAppearance(); m.steps = 4; m.kind = 'appearance'
        r, k = m.materials(np.zeros((5, 7, 3), np.uint8))
        self.assertEqual(r.shape, (5, 7)); np.testing.assert_allclose(r, 0.8, atol=1e-6); np.testing.assert_allclose(k, 0.2, atol=1e-6)
        m.kind = 'lighting'; m.pipe = FakePipe(('srgb', 'linear'))
        with self.assertRaises(SystemExit) as ctx: m.materials(np.zeros((5, 7, 3), np.uint8))
        self.assertIn('roughness', str(ctx.exception))

    def test_missing_package_and_model_say_what_to_do(self):
        with self.assertRaises(SystemExit) as ctx:
            P.MarigoldIID(Path(tempfile.mkdtemp()))
        self.assertRegex(str(ctx.exception), r'pip install diffusers|torch|Models')

    def test_residual_becomes_a_grey_specular_map(self):
        r = np.zeros((4, 4, 3), np.float32); r[1, 1] = 0.5
        s = P.specular_from_residual(r, 1.0)
        self.assertGreater(s[1, 1], 0.5); self.assertEqual(float(s[0, 0]), 0.0)
        self.assertGreater(P.specular_from_residual(r, 2.0)[1, 1], s[1, 1])


class DepthAnythingV2Wrapper(unittest.TestCase):
    def test_relative_disparity_becomes_depth_with_the_nearest_about_one(self):
        disp = np.tile(np.linspace(10.0, 1.0, 40, dtype=np.float32), (20, 1))     # near on the left (bigger disparity)
        g = P.DA2Backend.to_geometry(disp, 40, 20)
        self.assertEqual(g.depth.shape, (20, 40)); self.assertIsNone(g.normal)
        self.assertLess(float(g.depth[0, 0]), float(g.depth[0, -1]), 'bigger disparity is nearer')
        self.assertAlmostEqual(float(g.depth[0, 0]), 1.0, delta=0.2)
        self.assertAlmostEqual(2 * math.degrees(math.atan(20 / g.K[0])), 60, delta=0.01)

    def test_a_flat_or_empty_prediction_does_not_blow_up(self):
        g = P.DA2Backend.to_geometry(np.zeros((6, 8), np.float32), 8, 6)
        self.assertTrue(np.isfinite(g.depth).all())
        g = P.DA2Backend.to_geometry(np.full((6, 8), -3.0, np.float32), 8, 6)
        self.assertTrue(np.isfinite(g.depth).all() and (g.depth > 0).all())

    def test_missing_package_and_model_are_reported_before_anything_loads(self):
        import io, contextlib
        out = Path(tempfile.mkdtemp()); eng = Path(tempfile.mkdtemp())
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = P.main(['--input', 'x.mp4', '--width', '64', '--height', '36', '--count', '1', '--output_dir', str(out), '--passes', 'depth', '--backend', 'da2_large', '--engine_dir', str(eng)])
        self.assertEqual(rc, 1); self.assertRegex(buf.getvalue(), r'Depth Anything V2|transformers'); self.assertNotIn('loading', buf.getvalue())


class Writers(unittest.TestCase):
    def test_png16_roundtrip_and_rgb_order(self):
        with tempfile.TemporaryDirectory() as t:
            rgb = np.zeros((4, 6, 3), np.float32); rgb[..., 0] = 1.0   # pure red in RGB order
            P.write_image(Path(t) / 'a.png', rgb, 'png')
            img = cv2.imread(str(Path(t) / 'a.png'), cv2.IMREAD_UNCHANGED)
            self.assertEqual(img.dtype, np.uint16); self.assertEqual(int(img[0, 0, 2]), 65535); self.assertEqual(int(img[0, 0, 0]), 0)  # BGR on disk

    def decode(self, f, pix, w, h, planes=1):
        r = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(f), '-f', 'rawvideo', '-pix_fmt', pix, '-'], capture_output=True)
        self.assertEqual(r.returncode, 0, r.stderr.decode())
        return np.frombuffer(r.stdout, np.float32).reshape(planes, h, w) if planes > 1 else np.frombuffer(r.stdout, np.float32).reshape(h, w)

    def test_exr_is_readable_by_an_independent_decoder(self):
        with tempfile.TemporaryDirectory() as t:
            y, x = np.mgrid[0:37, 0:53]
            d = (1.0 + x * 0.1 + y * 0.05).astype(np.float32)
            P.write_image(Path(t) / 'f.exr', d, 'exr', half=False, channel='Y')           # float, grey
            np.testing.assert_allclose(self.decode(Path(t) / 'f.exr', 'grayf32le', 53, 37), d, rtol=1e-6)
            P.write_image(Path(t) / 'h.exr', d / 10, 'exr', half=True, channel='Y')       # half, grey
            np.testing.assert_allclose(self.decode(Path(t) / 'h.exr', 'grayf32le', 53, 37), d / 10, rtol=2e-3)
            rgb = np.stack([d / 10, np.full_like(d, 0.25), np.full_like(d, 0.75)], -1)
            P.write_image(Path(t) / 'c.exr', rgb, 'exr', half=False)                       # colour
            planes = self.decode(Path(t) / 'c.exr', 'gbrpf32le', 53, 37, planes=3)         # ffmpeg order: G, B, R
            np.testing.assert_allclose(planes[0], 0.25); np.testing.assert_allclose(planes[1], 0.75); np.testing.assert_allclose(planes[2], d / 10, rtol=1e-6)

    def test_exr_header_names_the_depth_channel_z(self):
        with tempfile.TemporaryDirectory() as t:
            P.write_image(Path(t) / 'z.exr', np.ones((8, 8), np.float32), 'exr', half=False, channel='Z')
            head = (Path(t) / 'z.exr').read_bytes()[:200]
            self.assertTrue(head.startswith(b'v/1\x01\x02\x00\x00\x00')); self.assertIn(b'channels\x00chlist\x00', head); self.assertIn(b'Z\x00\x02\x00\x00\x00', head)


def read_exr_single(path, w, h):
    """Reads the one float channel of a ZIPS-compressed EXR written by ck_passes (name, then data)."""
    import struct, zlib
    b = Path(path).read_bytes()
    assert b[:4] == b'v/1\x01'
    pos = 8
    name = None
    while b[pos] != 0:
        end = b.index(b'\0', pos); key = b[pos:end].decode(); pos = end + 1
        end = b.index(b'\0', pos); pos = end + 1
        size = struct.unpack_from('<i', b, pos)[0]; pos += 4
        if key == 'channels':
            name = b[pos:b.index(b'\0', pos)].decode()
            ptype = struct.unpack_from('<i', b, b.index(b'\0', pos) + 1)[0]
        pos += size
    pos += 1
    offsets = struct.unpack_from(f'<{h}Q', b, pos)
    bpp = 4 if ptype == 2 else 2
    out = np.zeros((h, w), np.float32)
    for y, off in enumerate(offsets):
        yy, size = struct.unpack_from('<ii', b, off)
        data = b[off + 8: off + 8 + size]
        if size < w * bpp:
            t = bytearray(zlib.decompress(data))
            for i in range(1, len(t)): t[i] = (t[i - 1] + t[i] - 128) & 0xFF
            half = len(t) // 2
            raw = bytearray(len(t)); raw[0::2] = t[:half]; raw[1::2] = t[half:]
            data = bytes(raw)
        out[yy] = np.frombuffer(data, '<f4' if bpp == 4 else '<f2')
    return name, out


def ff(*a): subprocess.run(['ffmpeg', '-y', '-v', 'error', *a], check=True)
def count_frames(f): return int(subprocess.run(['ffprobe', '-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', str(f)], capture_output=True, text=True).stdout.strip())


class CommandLine(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix='ck-passes-'))
        cls.clip = cls.tmp / 'shot.mp4'
        ff('-f', 'lavfi', '-i', 'testsrc2=s=200x120:r=25:d=0.6', '-pix_fmt', 'yuv420p', str(cls.clip))   # 15 frames
        cls.frames = cls.tmp / 'frames'; cls.frames.mkdir()
        ff('-f', 'lavfi', '-i', 'testsrc2=s=200x120:r=25:d=0.24', str(cls.frames / 'frame_%06d.png'))
    @classmethod
    def tearDownClass(cls): shutil.rmtree(cls.tmp, ignore_errors=True)

    def run_cli(self, out, extra=(), kind='video'):
        src = self.clip if kind == 'video' else self.frames
        argv = ['--input', str(src), '--input_kind', kind, '--width', '200', '--height', '120', '--fps', '25', '--output_dir', str(out), '--name', 'shot',
                '--backend', 'synthetic', '--work_long_edge', '160', *extra]
        return P.main(argv)

    def test_all_passes_as_png_with_previews_and_manifest(self):
        out = self.tmp / 'png'
        self.assertEqual(self.run_cli(out, ['--count', '10', '--start', '2', '--passes', *P.PASSES[:5]]), 0)
        for p in P.PASSES[:5]:
            files = sorted((out / f'shot_{p}').glob('*.png'))
            self.assertEqual(len(files), 10, p)
            self.assertEqual(files[0].name, f'shot_{p}.000002.png'); self.assertEqual(files[-1].name, f'shot_{p}.000011.png')
            img = cv2.imread(str(files[0]), cv2.IMREAD_UNCHANGED)
            self.assertEqual(img.dtype, np.uint16); self.assertEqual(img.shape[:2], (120, 200)); self.assertEqual(img.ndim, 3 if p in ('normal', 'flat') else 2)
            self.assertEqual(count_frames(out / '.previews' / f'{p}.mp4'), 10, f'{p} preview')
        m = json.loads((out / 'manifest.json').read_text())
        self.assertEqual(m['sourceFrames'], {'start': 2, 'count': 10, 'fps': 25.0}); self.assertEqual(m['size'], {'width': 200, 'height': 120})
        self.assertLess(m['depth']['near'], m['depth']['far']); self.assertEqual(m['normal']['convention'], 'opengl'); self.assertAlmostEqual(m['fieldOfViewDegrees'], 60, delta=1)
        self.assertFalse((out / '.work').exists(), 'scratch files are removed')
        # depth png: the sphere is nearer than the wall, so it is whiter
        d = cv2.imread(str(out / 'shot_depth' / 'shot_depth.000002.png'), cv2.IMREAD_UNCHANGED).astype(np.float32) / 65535
        self.assertGreater(d[60, 100], d[5, 5] + 0.3)
        # normal png: the middle of the sphere is the flat-blue facing colour (stored BGR)
        n = cv2.imread(str(out / 'shot_normal' / 'shot_normal.000002.png'), cv2.IMREAD_UNCHANGED).astype(np.float32) / 65535
        np.testing.assert_allclose(n[60, 100][::-1], [0.5, 0.5, 1.0], atol=0.05)

    def test_exr_depth_is_true_depth_and_normal_is_directx_when_asked(self):
        out = self.tmp / 'exr'
        self.assertEqual(self.run_cli(out, ['--count', '3', '--passes', 'depth', 'normal', '--format', 'exr', '--normal_convention', 'directx']), 0)
        name, d = read_exr_single(out / 'shot_depth' / 'shot_depth.000000.exr', 200, 120)
        self.assertEqual(name, 'Z')
        self.assertAlmostEqual(float(d[5, 5]), 6.0, delta=0.15); self.assertAlmostEqual(float(d[60, 100]), 4.1, delta=0.2)
        self.assertTrue((out / 'shot_normal' / 'shot_normal.000002.exr').exists())
        m = json.loads((out / 'manifest.json').read_text()); self.assertEqual(m['normal']['convention'], 'directx'); self.assertIn('float32', m['depth']['encoding'])

    def test_image_sequence_input_and_invert_and_fixed_range(self):
        out = self.tmp / 'seq'
        self.assertEqual(self.run_cli(out, ['--count', '6', '--passes', 'depth', '--depth_invert', '--depth_near', '4', '--depth_far', '6'], kind='sequence'), 0)
        d = cv2.imread(str(out / 'shot_depth' / 'shot_depth.000000.png'), cv2.IMREAD_UNCHANGED).astype(np.float32) / 65535
        self.assertLess(d[60, 100], 0.2); self.assertGreater(d[5, 5], 0.95)      # inverted: wall (far) is white
        self.assertEqual(len(list((out / 'shot_depth').glob('*.png'))), 6)
        m = json.loads((out / 'manifest.json').read_text()); self.assertEqual((m['depth']['near'], m['depth']['far']), (4, 6))

    def test_ai_material_mode_uses_the_decomposition_for_flat_and_specular(self):
        out = self.tmp / 'ai'
        self.assertEqual(self.run_cli(out, ['--count', '3', '--passes', 'flat', 'specular', '--material', 'ai']), 0)
        m = json.loads((out / 'manifest.json').read_text())
        self.assertIn('marigold', m['flat']['method']); self.assertIn('marigold', m['specular']['method'])
        self.assertEqual(len(list((out / 'shot_flat').glob('*.png'))), 3)
        fast = self.tmp / 'fast'
        self.assertEqual(self.run_cli(fast, ['--count', '3', '--passes', 'flat']), 0)
        self.assertEqual(json.loads((fast / 'manifest.json').read_text())['flat']['method'], 'fast')

    def test_roughness_and_metallic_need_the_ai_method(self):
        out = self.tmp / 'mat'
        self.assertEqual(self.run_cli(out, ['--count', '3', '--passes', 'roughness', 'metallic']), 2)
        self.assertEqual(self.run_cli(out, ['--count', '3', '--passes', 'roughness', 'metallic', '--material', 'ai']), 0)
        for k in ('roughness', 'metallic'):
            self.assertEqual(len(list((out / f'shot_{k}').glob('*.png'))), 3)
            self.assertEqual(count_frames(out / '.previews' / f'{k}.mp4'), 3)
        m = json.loads((out / 'manifest.json').read_text())
        self.assertIn('roughness', m['passes']); self.assertEqual(m['roughness']['method'], 'marigold-iid-appearance')

    def test_every_model_is_unloaded_and_the_card_cleaned_before_the_next_one_loads(self):
        calls = []
        orig = P.release_gpu
        P.release_gpu = lambda: calls.append(1)
        try:
            rc, log = self.capture((self.tmp / 'four', ['--count', '2', '--passes', 'depth', 'flat', 'roughness', '--material', 'ai']))
        finally:
            P.release_gpu = orig
        self.assertEqual(rc, 0)
        self.assertIn('[passes] stages: geometry -> image maths -> lighting -> appearance (one model on the graphics card at a time)', log)
        text = [l for l in log if re.search(r'loading the|model unloaded', l)]
        def at(sub): return next(i for i, l in enumerate(text) if sub in l)
        self.assertLess(at('geometry model unloaded'), at('loading the Marigold IID lighting model'))
        self.assertLess(at('lighting model unloaded'), at('loading the Marigold IID appearance model'))
        self.assertEqual(len(calls), 4, 'the card is cleaned after each of the four stages')

    def test_ai_material_passes_alone_never_load_the_geometry_model(self):
        orig = P.SyntheticBackend
        def boom(*a, **k): raise AssertionError('the geometry model must not be loaded')
        P.SyntheticBackend = boom
        try:
            rc, log = self.capture((self.tmp / 'aionly', ['--count', '2', '--passes', 'flat', 'specular', 'roughness', 'metallic', '--material', 'ai']))
        finally:
            P.SyntheticBackend = orig
        self.assertEqual(rc, 0, log[-3:])
        self.assertIn('[passes] stages: lighting -> appearance (one model on the graphics card at a time)', log)

    def test_missing_marigold_models_are_found_before_anything_is_loaded(self):
        empty = self.tmp / 'engine2'; empty.mkdir(exist_ok=True)
        rc, log = self.capture((self.tmp / 'nomarigold', ['--count', '2', '--passes', 'roughness', '--material', 'ai', '--backend', 'moge', '--engine_dir', str(empty)]))
        self.assertEqual(rc, 1); self.assertTrue(any('Marigold' in l and 'missing' in l for l in log))
        self.assertFalse(any('loading' in l for l in log))

    # ---- the model is loaded only when needed, unloaded before the rest, and the card is cleaned after each stage
    def capture(self, argv):
        import io, contextlib
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = self.run_cli(*argv)
        return rc, buf.getvalue().splitlines()

    def test_the_model_is_unloaded_and_the_card_cleaned_before_the_image_maths(self):
        calls = []
        orig = P.release_gpu
        P.release_gpu = lambda: calls.append(1)
        try:
            rc, log = self.capture((self.tmp / 'stages', ['--count', '2', '--passes', 'depth', 'flat', 'specular']))
        finally:
            P.release_gpu = orig
        self.assertEqual(rc, 0)
        self.assertIn('[passes] stages: geometry -> image maths (one model on the graphics card at a time)', log)
        text = [l for l in log if re.search(r'loading the|model unloaded|stage \d/2', l)]
        def at(sub): return next(i for i, l in enumerate(text) if sub in l)
        self.assertLess(at('loading the MoGe'), at('geometry model unloaded'))
        self.assertLess(at('geometry model unloaded'), at('stage 2/2: image maths'))
        self.assertEqual(len(calls), 2, 'the card is cleaned after each of the two stages')

    def test_a_run_that_needs_no_model_loads_none(self):
        orig = P.SyntheticBackend
        def boom(*a, **k): raise AssertionError('no model may be loaded for the specular pass alone')
        P.SyntheticBackend = boom
        try:
            rc, log = self.capture((self.tmp / 'specular_only', ['--count', '2', '--passes', 'specular']))
        finally:
            P.SyntheticBackend = orig
        self.assertEqual(rc, 0, log[-3:])
        self.assertIn('[passes] stages: image maths (one model on the graphics card at a time)', log)
        self.assertFalse(any('loading' in l for l in log))

    def test_a_failing_stage_frees_the_card_and_reports_out_of_memory_plainly(self):
        calls = []
        orig_release, orig_cls = P.release_gpu, P.SyntheticBackend
        P.release_gpu = lambda: calls.append(1)
        class OutOfMemoryError(RuntimeError): pass
        class Boom:
            def __init__(self, *a, **k): pass
            def infer(self, rgb, i): raise OutOfMemoryError('CUDA out of memory. Tried to allocate 2.00 GiB')
        P.SyntheticBackend = Boom
        try:
            rc, log = self.capture((self.tmp / 'oom', ['--count', '2', '--passes', 'depth']))
        finally:
            P.release_gpu, P.SyntheticBackend = orig_release, orig_cls
        self.assertEqual(rc, 1)
        self.assertTrue(any('out of memory in the geometry stage' in l and 'Lower the working size' in l for l in log), log[-3:])
        self.assertGreaterEqual(len(calls), 1, 'the card is cleaned after the failing stage too')
        self.assertFalse((self.tmp / 'oom' / '.work').exists(), 'scratch files are removed')

    def test_a_missing_geometry_model_is_found_before_anything_is_loaded(self):
        empty = self.tmp / 'engine'; empty.mkdir(exist_ok=True)
        rc, log = self.capture((self.tmp / 'nomodel', ['--count', '2', '--passes', 'depth', '--backend', 'moge', '--engine_dir', str(empty)]))
        self.assertEqual(rc, 1); self.assertTrue(any('MoGe weights are missing' in l for l in log))
        self.assertFalse(any('loading' in l for l in log))

    def test_asking_for_nothing_or_missing_input_fails_cleanly(self):
        out = self.tmp / 'bad'
        self.assertEqual(self.run_cli(out, ['--count', '3', '--start', '500', '--passes', 'ao']), 1)   # no such frames


if __name__ == '__main__':
    unittest.main(verbosity=1)
