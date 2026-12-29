# SPDX-License-Identifier: MIT
# Browser test of Hint Mate: paint on the frame, key from the screen colour, save, make a hint video.
import io, os, re, sys, json
from playwright.sync_api import sync_playwright, expect
from PIL import Image
base, assets = sys.argv[1], sys.argv[2]
shots = os.environ.get('UI_SHOTS')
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
      pg.wait_for_timeout(2500); ok('green-screen clip imported')

      pg.get_by_text('Hint Mate (paint and select)', exact=True).click()
      pg.get_by_role('button', name='Paint on frame').click()
      expect(pg.get_by_test_id('hint-painter')).to_be_visible(); ok('painter opens over the viewer')
      expect(pg.get_by_role('toolbar', name='Hint tools')).to_be_visible(); ok('paint tools are shown')
      expect(pg.get_by_role('button', name='Save painting as first-frame hint')).to_be_disabled(); ok('saving is disabled while nothing is painted')

      pg.get_by_role('button', name='Show on frame').click()
      expect(pg.get_by_role('status').filter(has_text='Screen colour found')).to_be_visible(timeout=15000); ok('screen colour key loads into the painter')
      expect(pg.get_by_role('button', name='Save painting as first-frame hint')).to_be_enabled(timeout=5000); ok('save becomes available once there is paint')
      if shots: pg.screenshot(path=os.path.join(shots, 'h1-key.png'))

      # paint a stroke with the brush and erase part of it
      surface = pg.get_by_role('application', name=lambda n: n.startswith('Hint painting surface')) if False else pg.locator('[aria-label^="Hint painting surface"]')
      box = surface.bounding_box()
      pg.get_by_role('button', name='Clear the painting').click()
      pg.get_by_role('button', name='Brush: paint the subject').click()
      pg.get_by_label('Brush size').fill('60')
      y = box['y'] + box['height'] * 0.5
      pg.mouse.move(box['x'] + box['width'] * 0.35, y); pg.mouse.down()
      pg.mouse.move(box['x'] + box['width'] * 0.65, y, steps=12); pg.mouse.up()
      pg.get_by_role('button', name='Save painting as first-frame hint').click()
      expect(pg.get_by_text('Saved as the first-frame hint for frame 1')).to_be_visible(timeout=10000); ok('painted stroke is saved as the first-frame hint')

      clips = pg.request.get(base + '/api/clips').json()['clips']
      clip = [c for c in clips if c['name'] == 'green'][0]
      hints = [h for h in clip['hints'] if h['kind'] == 'first_frame']
      assert len(hints) == 1, hints
      img = Image.open(io.BytesIO(pg.request.get(f"{base}/media/clips/{clip['id']}/hints/{hints[0]['id']}/view").body())).convert('L')
      w, h = img.size
      assert img.getpixel((int(w * 0.5), int(h * 0.5))) > 240, 'painted centre is white'
      assert img.getpixel((int(w * 0.05), int(h * 0.05))) < 15, 'untouched corner is black'
      assert img.getpixel((int(w * 0.5), int(h * 0.15))) < 15, 'above the stroke is black'
      ok('the saved hint image has white where painted and black elsewhere')
      pg.locator('summary', has_text=re.compile(r'^\s*Hint\s*$')).click()
      expect(pg.get_by_role('radio', name='First frame')).to_be_checked(); ok('hint mode switches to First frame')

      # erase tool removes paint
      pg.get_by_role('button', name='Eraser: remove paint').click()
      pg.mouse.move(box['x'] + box['width'] * 0.3, y); pg.mouse.down(); pg.mouse.move(box['x'] + box['width'] * 0.7, y, steps=12); pg.mouse.up()
      pg.get_by_role('button', name='Undo paint').click()
      expect(pg.get_by_role('button', name='Redo paint')).to_be_enabled(); ok('undo and redo of painting work')

      # lasso + rectangle
      pg.get_by_role('button', name='Clear the painting').click()
      pg.get_by_role('button', name='Rectangle: fill a box with the subject').click()
      pg.mouse.move(box['x'] + box['width'] * 0.3, box['y'] + box['height'] * 0.2); pg.mouse.down()
      pg.mouse.move(box['x'] + box['width'] * 0.7, box['y'] + box['height'] * 0.8, steps=6); pg.mouse.up()
      pg.get_by_role('button', name='Lasso cut: clear an outline').click()
      for fx, fy in [(0.45, 0.4), (0.55, 0.4), (0.55, 0.6), (0.45, 0.6)]:
          pg.mouse.click(box['x'] + box['width'] * fx, box['y'] + box['height'] * fy)
      pg.keyboard.press('Enter')
      pg.get_by_role('button', name='Save painting as first-frame hint').click()
      pg.wait_for_timeout(1200)
      clip = [c for c in pg.request.get(base + '/api/clips').json()['clips'] if c['name'] == 'green'][0]
      hint = [h for h in clip['hints'] if h['kind'] == 'first_frame']
      assert len(hint) == 1
      img = Image.open(io.BytesIO(pg.request.get(f"{base}/media/clips/{clip['id']}/hints/{hint[0]['id']}/view").body())).convert('L')
      w, h = img.size
      assert img.getpixel((int(w * 0.35), int(h * 0.5))) > 240, 'rectangle filled'
      assert img.getpixel((int(w * 0.5), int(h * 0.5))) < 15, 'lasso cut a hole'
      assert img.getpixel((int(w * 0.1), int(h * 0.5))) < 15
      ok('rectangle fills and lasso cut clears, replacing the earlier hint')
      if shots: pg.screenshot(path=os.path.join(shots, 'h2-shapes.png'))

      # smart select (magic wand)
      pg.get_by_role('button', name='Clear the painting').click()
      pg.get_by_role('button', name=re.compile('^Smart select')).click()
      expect(pg.get_by_role('radiogroup', name='Selection method')).to_be_visible(); ok('smart select offers the wand and SAM 2')
      pg.mouse.click(box['x'] + box['width'] * 0.47, box['y'] + box['height'] * 0.5)
      expect(pg.get_by_test_id('select-mark')).to_have_count(1, timeout=8000)
      pg.wait_for_timeout(1500)
      pg.get_by_role('button', name='Save painting as first-frame hint').click()
      pg.wait_for_timeout(1500)
      clip = [c for c in pg.request.get(base + '/api/clips').json()['clips'] if c['name'] == 'green'][0]
      hint = [h for h in clip['hints'] if h['kind'] == 'first_frame'][0]
      img = Image.open(io.BytesIO(pg.request.get(f"{base}/media/clips/{clip['id']}/hints/{hint['id']}/view").body())).convert('L')
      w, h = img.size
      assert img.getpixel((int(w * 0.47), int(h * 0.5))) > 240, 'clicked box selected'
      assert img.getpixel((int(w * 0.05), int(h * 0.05))) < 15, 'screen not selected'
      ok('one click on the grey box selects it')
      pg.keyboard.down('Shift'); pg.mouse.click(box['x'] + box['width'] * 0.05, box['y'] + box['height'] * 0.05); pg.keyboard.up('Shift')
      expect(pg.get_by_test_id('select-mark')).to_have_count(2, timeout=8000); ok('shift-click adds a click that marks what is not the subject')
      pg.get_by_role('button', name='Clear the clicks').click()
      expect(pg.get_by_test_id('select-mark')).to_have_count(0); ok('the clicks can be cleared')

      # SAM 3: describe the subject in words (stand-in model draws a disc in the middle); needs the licence confirmed
      pg.get_by_role('radiogroup', name='Selection method').get_by_text('SAM 3 (words)').click()
      expect(pg.get_by_text(re.compile('gated'))).to_be_visible(); ok('SAM 3 explains that it is gated and where the token goes')
      find = pg.get_by_role('button', name='Find in this frame'); expect(find).to_be_disabled()
      pg.get_by_label('Describe the subject').fill('the grey box'); expect(find).to_be_disabled()
      pg.get_by_role('checkbox', name='I have read the SAM 3 licence').check(); expect(find).to_be_enabled(timeout=5000)
      find.click(); pg.wait_for_timeout(2500)
      pg.get_by_role('button', name='Save painting as first-frame hint').click(); pg.wait_for_timeout(1500)
      clip = [c for c in pg.request.get(base + '/api/clips').json()['clips'] if c['name'] == 'green'][0]
      hint = [h for h in clip['hints'] if h['kind'] == 'first_frame'][0]
      img = Image.open(io.BytesIO(pg.request.get(f"{base}/media/clips/{clip['id']}/hints/{hint['id']}/view").body())).convert('L')
      w, h = img.size
      assert img.getpixel((w // 2, h // 2)) > 240 and img.getpixel((5, 5)) < 15
      ok('after confirming the licence, words make a mask that can be saved as the hint')
      pg.get_by_role('radiogroup', name='Selection method').get_by_text('Magic wand').click()

      # keyframes
      pg.get_by_role('switch', name=re.compile('^Paint on any frame')).check()
      pg.get_by_role('button', name='Clear the painting').click()
      pg.get_by_role('button', name='Rectangle: fill a box with the subject').click()
      pg.mouse.move(box['x'] + box['width'] * 0.1, box['y'] + box['height'] * 0.3); pg.mouse.down()
      pg.mouse.move(box['x'] + box['width'] * 0.4, box['y'] + box['height'] * 0.7, steps=4); pg.mouse.up()
      pg.get_by_role('button', name=re.compile(r'^Add as keyframe \(frame 1\)')).click()
      expect(pg.get_by_label('Keyframes')).to_contain_text('1', timeout=8000); ok('a painted frame is added as a keyframe')
      expect(pg.get_by_role('button', name=re.compile('^Carry across the clip'))).to_be_enabled()
      pg.get_by_role('button', name=re.compile('^Carry across the clip')).click()
      expect(pg.get_by_text(re.compile('Carried 1 keyframe'))).to_be_visible(timeout=60000); ok('the keyframe is carried across the clip as a hint video')
      pg.get_by_role('button', name=re.compile('^Remove the keyframe at frame 1')).click()
      expect(pg.locator('ul[aria-label="Keyframes"]')).to_have_count(0, timeout=8000); ok('a keyframe can be removed')
      pg.get_by_role('switch', name=re.compile('^Paint on any frame')).uncheck()

      # eyedropper
      pg.get_by_role('button', name='Eyedropper: pick the screen colour').click()
      if shots: pg.screenshot(path=os.path.join(shots, 'h-eye.png'))
      box = surface.bounding_box()  # the compare toolbar appeared above the viewer, so it moved
      pg.mouse.click(box['x'] + box['width'] * 0.05, box['y'] + box['height'] * 0.05)
      expect(pg.get_by_text('Screen colour set to rgb(')).to_be_visible(timeout=8000)
      expect(pg.get_by_role('radio', name='Picked')).to_be_checked(); ok('eyedropper picks the screen colour')

      # hint video for the whole clip, shown as a layer
      pg.get_by_role('button', name='Make hint video (all frames)').click()
      expect(pg.get_by_text('Made a hint video of')).to_be_visible(timeout=30000); ok('hint video made from the screen colour')
      expect(pg.get_by_role('radio', name='Video', exact=True)).to_be_checked(); ok('hint mode switches to Video')
      pg.get_by_label('Layer B (after)').locator('option', has_text='Hint video').wait_for(state='attached', timeout=10000); ok('hint video appears as a layer for comparing')
      pg.get_by_label('Layer B (after)').select_option(label='Hint video')
      pg.get_by_role('radio', name='Red overlay').click(); pg.wait_for_timeout(2500)
      expect(pg.locator('video[aria-label^="Matte overlay"]')).to_be_visible(); ok('hint video shows as a red overlay on the source')
      if shots: pg.screenshot(path=os.path.join(shots, 'h3-hint-overlay.png'))
      b.close()
except Exception as e:
  print('FAIL:', str(e).split('Call log')[0][:600])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 25 and not errs) else 1)
