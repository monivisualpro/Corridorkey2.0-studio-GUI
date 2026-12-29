# SPDX-License-Identifier: MIT
# Browser test of the viewer: mouse wheel zoom (towards the cursor) and middle-button pan.
import os, re, sys
from playwright.sync_api import sync_playwright, expect
base, assets = sys.argv[1], sys.argv[2]
errs = []; steps = []
def ok(msg): steps.append(msg); print('PASS', msg, flush=True)
try:
  with sync_playwright() as p:
      b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
      pg = b.new_page(viewport={'width': 1500, 'height': 950})
      pg.on('console', lambda m: errs.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
      pg.on('pageerror', lambda e: errs.append(f'pageerror: {e}'))
      pg.goto(base); pg.wait_for_timeout(1200)
      pg.set_input_files('input[aria-label="Choose video files or image frames"]', assets + '/green.mp4')
      expect(pg.get_by_role('heading', name='green', exact=True)).to_be_visible(timeout=15000)
      pg.wait_for_timeout(2500)
      stage = pg.locator('[aria-label^="Viewer."]')
      media = pg.get_by_test_id('viewer-media')
      def matrix():
          return pg.evaluate("() => { const m = new DOMMatrix(getComputedStyle(document.querySelector('[data-testid=viewer-media]')).transform); return {s: m.a, x: m.e, y: m.f}; }")
      def zoom_label(): return int(re.sub(r'\D', '', pg.locator('button[title^="Fit to window ("]').inner_text()))
      sb = stage.bounding_box()
      cx, cy = sb['x'] + sb['width'] / 2, sb['y'] + sb['height'] / 2
      assert abs(matrix()['s'] - 1) < 1e-6
      ok('starts fitted at 100%')

      pg.mouse.move(cx, cy); pg.mouse.wheel(0, -300); pg.wait_for_timeout(200)
      z1 = matrix()['s']; assert z1 > 1.3, z1
      assert zoom_label() == round(z1 * 100)
      ok('scrolling the wheel up zooms in, with no key held')
      pg.mouse.wheel(0, 300); pg.wait_for_timeout(200)
      assert matrix()['s'] < z1 - 0.2
      ok('scrolling down zooms out')

      # zoom towards the cursor: the picture point under the cursor stays put
      pg.get_by_role('button', name='Fit to window', exact=True).click(); pg.wait_for_timeout(200)
      mb = media.bounding_box()
      px, py = mb['x'] + mb['width'] * 0.2, mb['y'] + mb['height'] * 0.3          # a point on the picture
      u, v = (px - mb['x']) / mb['width'], (py - mb['y']) / mb['height']
      pg.mouse.move(px, py); pg.mouse.wheel(0, -500); pg.wait_for_timeout(250)
      mb2 = media.bounding_box()
      qx, qy = mb2['x'] + mb2['width'] * u, mb2['y'] + mb2['height'] * v
      assert abs(qx - px) < 3 and abs(qy - py) < 3, (px, py, qx, qy)
      assert mb2['width'] > mb['width'] * 1.5
      ok('zooming keeps the point under the cursor in place')

      # middle button pans, at any zoom level, and the cursor shows it
      m0 = matrix()
      pg.mouse.move(cx, cy); pg.mouse.down(button='middle')
      pg.mouse.move(cx + 120, cy + 60, steps=6)
      assert stage.evaluate("e => e.classList.contains('cursor-grabbing')")
      pg.mouse.up(button='middle'); pg.wait_for_timeout(150)
      m1 = matrix()
      assert abs((m1['x'] - m0['x']) - 120) < 2 and abs((m1['y'] - m0['y']) - 60) < 2, (m0, m1)
      assert abs(m1['s'] - m0['s']) < 1e-6
      assert not stage.evaluate("e => e.classList.contains('cursor-grabbing')")
      ok('dragging with the middle button pans the picture')

      pg.get_by_role('button', name='Fit to window', exact=True).click(); pg.wait_for_timeout(200)
      m2 = matrix(); assert abs(m2['s'] - 1) < 1e-6 and m2['x'] == 0
      pg.mouse.move(cx, cy); pg.mouse.down(button='middle'); pg.mouse.move(cx - 80, cy + 40, steps=4); pg.mouse.up(button='middle'); pg.wait_for_timeout(150)
      assert abs(matrix()['x'] + 80) < 2
      ok('the middle button pans even when the picture is not zoomed in')

      # the page behind does not scroll and a left click still works as before (compare slider)
      before = pg.evaluate('window.scrollY'); pg.mouse.wheel(0, 400); pg.wait_for_timeout(150)
      assert pg.evaluate('window.scrollY') == before
      ok('the wheel over the viewer does not scroll the page')

      # painting is not disturbed: the middle button pans over the painter too
      pg.get_by_text('Hint Mate (paint and select)', exact=True).click()
      pg.get_by_role('button', name='Paint on frame').click()
      surface = pg.locator('[aria-label^="Hint painting surface"]'); expect(surface).to_be_visible()
      pg.get_by_role('button', name='Brush: paint the subject').click()
      mm = matrix(); sbx = surface.bounding_box()
      pg.mouse.move(sbx['x'] + 200, sbx['y'] + 150); pg.mouse.down(button='middle'); pg.mouse.move(sbx['x'] + 260, sbx['y'] + 150, steps=4); pg.mouse.up(button='middle'); pg.wait_for_timeout(150)
      assert abs((matrix()['x'] - mm['x']) - 60) < 2
      assert pg.get_by_role('button', name='Save painting as first-frame hint').is_disabled(), 'nothing was painted'
      ok('middle-button panning over the painter does not paint')
      s0 = matrix()['s']
      pg.mouse.move(sbx['x'] + 300, sbx['y'] + 200); pg.mouse.wheel(0, -200); pg.wait_for_timeout(200)
      assert matrix()['s'] > s0 * 1.2, (s0, matrix())
      ok('the wheel zooms over the painter too')
      b.close()
except Exception as e:
  print('FAIL:', str(e).split('Call log')[0][:700])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 9 and not errs) else 1)
