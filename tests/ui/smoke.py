# SPDX-License-Identifier: MIT
# Browser smoke test of the Studio (needs: pip install playwright && playwright install chromium).
import sys
from playwright.sync_api import sync_playwright, expect
import os
base, assets = sys.argv[1], sys.argv[2]
shots = os.environ.get('UI_SHOTS')
errs=[]; steps=[]
def ok(msg): steps.append('PASS '+msg); print('PASS', msg, flush=True)
try:
  with sync_playwright() as p:
      b=p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
      pg=b.new_page(viewport={'width':1500,'height':950})
      pg.on('console', lambda m: errs.append(f'{m.type}: {m.text}') if m.type=='error' else None)
      pg.on('pageerror', lambda e: errs.append(f'pageerror: {e}'))
      pg.goto(base); pg.wait_for_timeout(1200)

      # 1. import + render
      pg.set_input_files('input[aria-label="Choose video files or image frames"]', assets + '/shot.mp4')
      expect(pg.get_by_role('heading', name='shot', exact=True)).to_be_visible(timeout=15000); ok('video imported')
      pg.get_by_role('button', name='Render clip').click()
      expect(pg.get_by_role('toolbar', name='Compare')).to_be_visible(timeout=60000); ok('render finished, compare toolbar appears')
      pg.wait_for_timeout(1500)
      expect(pg.get_by_text('DONE', exact=True).first).to_be_visible(); ok('clip card shows a DONE badge')
      expect(pg.get_by_role('tab', name='Take A')).to_be_visible(); ok('finished render appears as Take A')
      expect(pg.get_by_role('contentinfo')).to_contain_text('Disk'); ok('status bar shows disk space')
      bg = pg.locator('[aria-label="Timeline and render range"] div').first.evaluate("e => getComputedStyle(e).backgroundImage")
      assert 'filmstrip.jpg' in bg, bg; ok('timeline uses the filmstrip thumbnails')
      pg.screenshot(path=os.path.join(shots, '1-slider.png')) if shots else None

      # 2. slider: keyboard + drag
      handle=pg.get_by_role('slider', name='Comparison position'); expect(handle).to_be_visible()
      v0=int(handle.get_attribute('aria-valuenow'))
      handle.focus(); pg.keyboard.press('ArrowRight'); pg.keyboard.press('ArrowRight')
      assert int(handle.get_attribute('aria-valuenow'))==v0+4, 'keyboard moves slider'; ok('slider moves with arrow keys')
      box=pg.locator('video[aria-label^="A:"]').bounding_box()
      pg.mouse.move(box['x']+box['width']*0.5, box['y']+box['height']*0.5); pg.mouse.down(); pg.mouse.move(box['x']+box['width']*0.2, box['y']+box['height']*0.5, steps=6); pg.mouse.up()
      v1=int(handle.get_attribute('aria-valuenow')); assert 10<=v1<=30, f'drag moved slider to {v1}'; ok(f'slider drags with mouse (now {v1}%)')
      handle.dblclick(); assert int(handle.get_attribute('aria-valuenow'))==50; ok('double-click resets slider to 50%')
      pg.get_by_role('radio', name='Top / Bottom').click(); pg.wait_for_timeout(300)
      assert handle.get_attribute('aria-orientation')=='vertical'; ok('top/bottom direction')
      pg.screenshot(path=os.path.join(shots, '2-horizontal.png')) if shots else None
      pg.get_by_role('radio', name='Left | Right').click()

      # 3. A / B / overlay
      pg.get_by_role('radio', name='B', exact=True).click(); pg.wait_for_timeout(500)
      expect(pg.locator('video[aria-label^="B:"]')).to_be_visible(); ok('B only view')
      pg.get_by_role('radio', name='Red overlay').click(); pg.wait_for_timeout(1200)
      expect(pg.locator('video[aria-label^="Matte overlay"]')).to_be_visible(); ok('red overlay view')
      pg.screenshot(path=os.path.join(shots, '3-overlay.png')) if shots else None
      pg.get_by_role('radio', name='Slider').click()
      pg.get_by_label('Layer B (after)').select_option(label='Cutout'); pg.wait_for_timeout(800)
      pg.get_by_role('button', name='Swap A and B').click(); ok('layers selectable and swappable')

      # 4. matte tools: sliders + garbage shape + live preview + apply
      pg.get_by_label('Layer B (after)').select_option(label='Alpha')
      pg.get_by_text('Matte tools', exact=True).click()
      pg.get_by_label('Shrink / grow edge').fill('6'); pg.get_by_label('Close small holes').fill('14')
      pg.get_by_label('Preview this frame before and after').check()
      expect(pg.get_by_alt_text('Matte after')).to_be_visible(timeout=15000); ok('live before/after matte preview')
      pg.get_by_role('button', name='Draw keep shape').click()
      video=pg.locator('video[aria-label^="A:"]').bounding_box()
      for fx,fy in [(0.05,0.05),(0.5,0.05),(0.5,0.95),(0.05,0.95)]:
          pg.mouse.click(video['x']+video['width']*fx, video['y']+video['height']*fy)
      pg.keyboard.press('Enter'); pg.wait_for_timeout(400)
      expect(pg.get_by_text('Keep shape 1')).to_be_visible(); ok('garbage matte polygon drawn (4 corners, Enter closes)')
      pg.screenshot(path=os.path.join(shots, '4-garbage.png')) if shots else None
      pg.get_by_role('button', name='Apply to whole clip').click()
      pg.get_by_label('Layer B (after)').locator('option', has_text='Alpha (refined)').wait_for(state='attached', timeout=60000); ok('matte tools applied, refined layer appears')
      pg.get_by_label('Layer B (after)').select_option(label='Alpha (refined)'); pg.wait_for_timeout(1200)
      pg.get_by_label('Layer A (before)').select_option(label='Alpha'); pg.wait_for_timeout(1200)
      pg.screenshot(path=os.path.join(shots, '5-raw-vs-refined.png')) if shots else None; ok('raw alpha vs refined alpha slider')

      # 5. screen colour
      pg.get_by_text('Screen colour', exact=True).click()
      pg.get_by_role('radio', name='Blue (experimental)').click()
      expect(pg.get_by_text('swaps the blue and green channels')).to_be_visible(); ok('blue-screen option shows its experimental notice')
      pg.get_by_role('radio', name='Green screen').click()

  
      # 5b. timeline range, I/O keys, range render, side by side, undo
      start = pg.get_by_role('slider', name='Render range start'); end = pg.get_by_role('slider', name='Render range end')
      start.focus()
      for _ in range(3): pg.keyboard.press('ArrowRight')
      assert start.get_attribute('aria-valuenow') == '4', start.get_attribute('aria-valuenow')
      end.focus()
      for _ in range(2): pg.keyboard.press('ArrowLeft')
      assert end.get_attribute('aria-valuenow') == '48', end.get_attribute('aria-valuenow')
      expect(pg.get_by_text('Render range').first).to_be_visible(); ok('range handles move with arrow keys (frames 4 to 48)')
      pg.get_by_label('Playhead', exact=True).fill('9'); pg.wait_for_timeout(300)
      pg.locator('body').click(position={'x': 5, 'y': 400}); pg.keyboard.press('i'); pg.wait_for_timeout(300)
      assert start.get_attribute('aria-valuenow') == '10', start.get_attribute('aria-valuenow'); ok('I key sets the range start at the playhead (frame 10)')
      pg.screenshot(path=os.path.join(shots, '5b-timeline.png')) if shots else None
      pg.get_by_role('button', name='Test render (24 frames from 10)').click()
      expect(pg.get_by_role('tab', name='Take B')).to_be_visible(timeout=60000); ok('range render finished as Take B')
      pg.get_by_role('tab', name='Take B').click()
      pg.get_by_label('Layer A (before)').select_option(index=0)
      pg.get_by_label('Layer B (after)').select_option(index=1)
      pg.get_by_label('Playhead', exact=True).fill('0'); pg.wait_for_timeout(500)
      expect(pg.get_by_role('status').filter(has_text='covers source frames 10 to 33')).to_be_visible(); ok('playhead before the rendered range says which source frames it covers')
      pg.get_by_label('Playhead', exact=True).fill('20'); pg.wait_for_timeout(500)
      expect(pg.get_by_role('status').filter(has_text='covers source frames')).to_have_count(0); ok('inside the range the note disappears')
      pg.get_by_role('radio', name='Side by side').click(); pg.wait_for_timeout(700)
      ba = pg.locator('video[aria-label^="A:"]').bounding_box(); bb = pg.locator('video[aria-label^="B:"]').bounding_box()
      assert abs(ba['width'] - bb['width']) < 3 and bb['x'] >= ba['x'] + ba['width'] - 1, (ba, bb); ok('side-by-side shows two equal pictures next to each other')
      pg.screenshot(path=os.path.join(shots, '5c-side-by-side.png')) if shots else None
      pg.get_by_role('radio', name='Slider').click()
      despill = pg.get_by_label('Despill strength'); before_v = despill.input_value()
      despill.fill('0.9'); pg.wait_for_timeout(900)
      pg.get_by_role('button', name='Undo settings change (Ctrl+Z)').click(); pg.wait_for_timeout(300)
      assert despill.input_value() == before_v, despill.input_value(); ok('undo restores the previous despill value')
      pg.get_by_role('button', name='Redo settings change (Ctrl+Y)').click(); pg.wait_for_timeout(300)
      assert despill.input_value() == '0.9'; ok('redo re-applies it')

      # 6. image sequence
      import glob
      pg.set_input_files('input[aria-label="Choose video files or image frames"]', sorted(glob.glob(assets + '/frames/*.png')))
      expect(pg.get_by_role('dialog', name='Import image sequence')).to_be_visible(timeout=5000); ok('sequence dialog opens for 6 PNG frames')
      pg.screenshot(path=os.path.join(shots, '6-seq-dialog.png')) if shots else None
      pg.get_by_role('button', name='Import 6 frames').click()
      expect(pg.get_by_text('6 frames').first).to_be_visible(timeout=20000); ok('sequence imported as a clip')
      pg.wait_for_timeout(1500)
      pg.screenshot(path=os.path.join(shots, '7-sequence-clip.png')) if shots else None

      # 7. batch render of the two clips (video + sequence), presets, projects
      pg.on('dialog', lambda d: d.accept())
      pg.get_by_role('button', name='Select all').click()
      pg.get_by_role('button', name='Render 2 clips').click()
      expect(pg.get_by_text('Queued 2 clips')).to_be_visible(timeout=10000); ok('batch render queues both selected clips')
      for _ in range(120):
          pg.wait_for_timeout(500)
          if pg.get_by_text('DONE', exact=True).count() >= 2: break
      assert pg.get_by_text('DONE', exact=True).count() >= 2; ok('both clips finish and show DONE')

      pg.get_by_role('button', name='Presets').click()
      pg.get_by_role('menuitem', name='Quick preview (alpha + checker, 8-bit)').click()
      import re
      sw = lambda n: pg.get_by_role('switch', name=re.compile('^' + n))
      assert not sw('Foreground').is_checked() and sw('Alpha matte').is_checked() and sw('Checker preview').is_checked() and not sw(r'Cutout \(RGBA\)').is_checked(); ok('built-in preset changes the outputs')
      pg.get_by_label('Despill strength').fill('0.9'); pg.wait_for_timeout(300)
      pg.get_by_role('button', name='Presets').click()
      pg.get_by_role('menuitem', name='Save current settings as…').click()
      pg.get_by_label('Preset name').fill('UI preset'); pg.get_by_role('button', name='Save preset').click()
      expect(pg.get_by_text('Saved preset "UI preset"')).to_be_visible(timeout=5000)
      pg.get_by_label('Despill strength').fill('0.2')
      pg.get_by_role('button', name='Presets').click(); pg.get_by_role('menuitem', name='UI preset').click(); pg.wait_for_timeout(300)
      assert pg.get_by_label('Despill strength').input_value() == '0.9'; ok('a saved preset restores its values')

      pg.wait_for_timeout(1500)   # let the project auto-save
      menu = pg.locator('button[aria-haspopup="menu"]').first
      menu.click(); pg.get_by_role('menuitem', name='New project…').click()
      pg.get_by_label('Project name').fill('Second shoot'); pg.get_by_role('button', name='Create project').click()
      expect(pg.get_by_role('heading', name='Key your first clip')).to_be_visible(timeout=10000)
      assert pg.get_by_label('Despill strength').input_value() == '0.9'; ok('new project is empty but starts with the previous settings')
      pg.get_by_label('Despill strength').fill('0.3'); pg.wait_for_timeout(1500)
      pg.locator('button[aria-haspopup="menu"]').first.click(); pg.get_by_role('menuitemradio', name='My project').click()
      expect(pg.get_by_role('heading', name='shot', exact=True)).to_be_visible(timeout=10000)
      assert pg.get_by_label('Despill strength').input_value() == '0.9'; ok('switching back restores that project\'s own clips and settings')
      pg.locator('button[aria-haspopup="menu"]').first.click(); pg.get_by_role('menuitemradio', name='Second shoot').click()
      expect(pg.get_by_role('heading', name='Key your first clip')).to_be_visible(timeout=10000)
      assert pg.get_by_label('Despill strength').input_value() == '0.3'; ok('the second project kept its own settings')

      pg.screenshot(path=os.path.join(shots, '8-projects.png')) if shots else None
      pg.get_by_role('button', name='Queue').click(); pg.wait_for_timeout(800)
      expect(pg.get_by_text('My project', exact=True).first).to_be_visible(); ok('queue labels renders with their project')
      pg.get_by_role('button', name='Studio').click()
      pg.locator('button[aria-haspopup="menu"]').first.click(); pg.get_by_role('menuitem', name='Rename…').click()
      pg.get_by_label('Project name').fill('Renamed shoot'); pg.get_by_role('button', name='Rename', exact=True).click()
      expect(pg.locator('button[aria-haspopup="menu"]').first).to_contain_text('Renamed shoot'); ok('project can be renamed')
      pg.locator('button[aria-haspopup="menu"]').first.click(); pg.get_by_role('menuitem', name='Delete project…').click()
      expect(pg.locator('button[aria-haspopup="menu"]').first).to_contain_text('My project', timeout=10000); ok('deleting a project switches to another one')
      b.close()
except Exception as e:
  print('FAIL:', str(e).split('Call log')[0][:500])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 38 and not errs) else 1)
