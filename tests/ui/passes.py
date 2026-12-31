# SPDX-License-Identifier: MIT
# Browser test of the Passes panel: make passes, see them as viewer layers, depth colour ramp, manifest, remove.
import os, re, sys
from playwright.sync_api import sync_playwright, expect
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
      pg.wait_for_timeout(2500); ok('clip imported')

      pg.get_by_role('tab', name='Materials').click()
      for name in ('Normal', 'Ambient occlusion', 'Diffuse (flat colour)', 'Specular'):
          expect(pg.get_by_role('switch', name=re.compile('^' + re.escape(name)))).to_be_visible()
      ok('the material passes are offered')
      expect(pg.get_by_role('switch', name=re.compile('^Specular'))).to_be_checked()
      expect(pg.get_by_role('switch', name=re.compile('^Diffuse'))).to_be_checked(); ok('the material passes are on by default')

      expect(pg.get_by_role('switch', name=re.compile('^Roughness'))).to_be_disabled()
      expect(pg.get_by_text('No Hint Mate hint is involved').filter(visible=True).first).to_have_count(0); ok('roughness is locked while the Fast method is chosen')
      pg.get_by_role('radiogroup', name=re.compile('^Material method')).get_by_text('AI (Marigold IID)').click()
      expect(pg.get_by_role('switch', name=re.compile('^Roughness'))).to_be_enabled()
      expect(pg.get_by_text('No Hint Mate hint is involved').filter(visible=True).first).to_be_visible(); ok('choosing AI unlocks roughness and metallic, and says no hint is needed')
      expect(pg.get_by_text('Nothing is loaded until you press Make passes').filter(visible=True).first).to_be_visible()
      pg.get_by_role('radiogroup', name=re.compile('^Material method')).get_by_text('Fast (approximate)').click()
      dm = pg.get_by_label('Geometry model').filter(visible=True).first
      opts = dm.locator('option').all_inner_texts()
      assert any('Depth Anything V2 base (non-commercial)' in o for o in opts) and any('Depth Anything 3' in o for o in opts), opts
      dm.select_option(label='Depth Anything V2 large (non-commercial)')
      expect(pg.get_by_text(re.compile('NON-COMMERCIAL')).filter(visible=True).first).to_be_visible(); ok('the depth model can be chosen, and a non-commercial one is flagged')
      dm.select_option(label='MoGe-2')
      pg.get_by_role('switch', name=re.compile('^Specular')).check()
      pg.get_by_role('switch', name=re.compile('^Diffuse')).check()
      pg.get_by_text('Options for each pass').filter(visible=True).first.click()
      expect(pg.get_by_role('radiogroup', name='Normal convention')).to_be_visible(); ok('per-pass options appear for the chosen passes')
      pg.get_by_label('Working size').filter(visible=True).first.select_option(label='Fast (960 px)')
      pg.get_by_role('button', name=re.compile(r'^Make passes \(50 frames\)')).click()
      expect(pg.get_by_text(re.compile('Making 4 passes for 50 frames'))).to_be_visible(timeout=8000); ok('a run is queued from the panel')
      expect(pg.get_by_label('Pass runs for this clip').filter(visible=True).get_by_text('completed')).to_be_visible(timeout=90000); ok('the run completes')
      if shots: pg.screenshot(path=os.path.join(shots, 'p1-run.png'))

      pg.get_by_role('tab', name='Depth map').click()
      pg.get_by_role('button', name=re.compile(r'^Make passes')).click()
      expect(pg.get_by_label('Pass runs for this clip').filter(visible=True).get_by_text('completed')).to_be_visible(timeout=90000); ok('the depth map tab makes depth')
      # the passes become layers
      sel = pg.get_by_label('Layer B (after)')
      for label in ('Depth (Z)', 'Normal', 'Ambient occlusion', 'Diffuse (flat colour)', 'Specular'):
          sel.locator('option', has_text=label).wait_for(state='attached', timeout=5000)
      ok('every pass is available as a viewer layer')
      pg.get_by_label('Pass runs for this clip').filter(visible=True).get_by_role('button', name='Depth').click()
      expect(sel).to_have_value('pass-depth'); ok('Show selects the pass in the viewer')
      pg.wait_for_timeout(2500)
      filt = pg.evaluate("() => getComputedStyle(document.querySelector('video[aria-label^=\"B: Depth\"]')).filter")
      assert 'ck-cmap-turbo' in filt, filt
      ok('depth is shown through the colour ramp')
      if shots: pg.screenshot(path=os.path.join(shots, 'p2-depth.png'))
      pg.get_by_role('switch', name=re.compile('^Show depth in colour')).uncheck()
      pg.wait_for_timeout(500)
      filt = pg.evaluate("() => getComputedStyle(document.querySelector('video[aria-label^=\"B: Depth\"]')).filter")
      assert 'ck-cmap' not in filt, filt
      ok('the colour ramp can be turned off')
      sel.select_option(label='Normal'); pg.wait_for_timeout(2000)
      if shots: pg.screenshot(path=os.path.join(shots, 'p3-normal.png'))
      expect(pg.get_by_role('link', name='Manifest').first).to_have_attribute('href', re.compile(r'/media/passes/.+/manifest\.json\?download=1')); ok('the manifest can be downloaded')

      pg.get_by_role('tab', name='Keying').click()
      pg.get_by_role('button', name='Presets').click()
      box = pg.get_by_role('menu', name='Presets').bounding_box()
      panel = pg.get_by_role('complementary', name='Render settings')
      assert box['x'] >= 0 and box['x'] + box['width'] <= pg.viewport_size['width'], box
      pg.get_by_role('button', name='Presets').click(); ok('preset menu is fully on screen')
      before = panel.bounding_box()['width']
      h = pg.get_by_role('separator', name='Resize settings panel').bounding_box()
      pg.mouse.move(h['x'] + 2, h['y'] + 200); pg.mouse.down(); pg.mouse.move(h['x'] - 98, h['y'] + 200); pg.mouse.up()
      assert panel.bounding_box()['width'] > before + 60; ok('the settings panel can be dragged wider')
      pg.get_by_role('tab', name='Materials').click()
      # relight preview
      pg.get_by_role('button', name='Relight preview').first.click()
      dlg = pg.get_by_role('dialog')
      expect(dlg.get_by_text('Reading the passes')).to_be_hidden(timeout=20000); ok('relight preview reads the passes')
      def lum(x0, x1):
          return pg.evaluate('''([a,b]) => { const c=document.querySelector('[data-testid=relight-canvas]'); const g=c.getContext('2d'); const d=g.getImageData(a,150,b-a,60).data; let s=0; for(let i=0;i<d.length;i+=4) s+=d[i]+d[i+1]+d[i+2]; return s/(d.length/4*3); }''', [x0, x1])
      dlg.get_by_label('Light: left to right').fill('-0.9'); pg.wait_for_timeout(300)
      left_lit = (lum(240, 300), lum(340, 400))
      dlg.get_by_label('Light: left to right').fill('0.9'); pg.wait_for_timeout(300)
      right_lit = (lum(240, 300), lum(340, 400))
      assert left_lit[0] > left_lit[1] + 8, left_lit
      assert right_lit[1] > right_lit[0] + 8, right_lit
      ok('moving the light changes which side of the subject is lit')
      if shots: pg.screenshot(path=os.path.join(shots, 'p4-relight.png'))
      dlg.get_by_role('switch', name='Show the original').check(); pg.wait_for_timeout(300)
      orig = lum(240, 400)
      dlg.get_by_role('switch', name='Show the original').uncheck(); pg.wait_for_timeout(300)
      assert abs(lum(240, 400) - orig) > 3
      ok('the original can be compared with the relit picture')
      pg.keyboard.press('Escape'); expect(pg.get_by_role('dialog')).to_have_count(0); ok('the dialog closes with Escape')

      # depth slice as a hint
      pg.get_by_role('tab', name='Keying').click()
      pg.get_by_text('Hint Mate (paint and select)', exact=True).click()
      pg.get_by_role('button', name='Paint on frame').click()
      pg.get_by_role('button', name='Show on frame').nth(1).click()
      expect(pg.get_by_role('status').filter(has_text='The slice covers')).to_be_visible(timeout=15000); ok('the depth pass can be sliced into a hint')

      # remove
      pg.get_by_role('tab', name='Depth map').click()
      pg.get_by_role('button', name='Remove this pass run and its files').click()
      expect(pg.get_by_label('Pass runs for this clip').filter(visible=True)).to_have_count(0, timeout=8000); ok('a run can be removed')
      b.close()
except Exception as e:
  print('FAIL:', str(e)[:700])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 23 and not errs) else 1)
