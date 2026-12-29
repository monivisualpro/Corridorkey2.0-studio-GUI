# SPDX-License-Identifier: MIT
# Browser test of the Display controls (exposure, gamma, channel) and the Scopes dialog.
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
      pg.wait_for_timeout(2500)
      pg.get_by_role('button', name='Render clip').click()
      expect(pg.get_by_role('toolbar', name='Compare')).to_be_visible(timeout=60000); pg.wait_for_timeout(1500)
      ok('a render exists to look at')

      # ---- display controls act on the picture (checked on what the browser really draws)
      video_filter = lambda: pg.evaluate("() => getComputedStyle(document.querySelector('video[aria-label^=\"A:\"]')).filter")
      assert 'ck-view' not in video_filter(); ok('the display starts untouched (no filter)')
      pg.get_by_role('button', name=re.compile('^Display')).click()
      grp = pg.get_by_role('group', name='Display settings'); expect(grp).to_be_visible()
      grp.get_by_label('Exposure').fill('1.5'); pg.wait_for_timeout(300)
      assert 'ck-view' in video_filter(); ok('changing exposure applies the display filter to the picture')
      grp.get_by_role('radio', name='G', exact=True).click(); pg.wait_for_timeout(300)
      matrix = pg.evaluate("() => document.querySelector('#ck-view feColorMatrix').getAttribute('values')")
      assert matrix.split()[:5] == ['0', '1', '0', '0', '0'], matrix
      ok('the channel view is the green channel as grey')
      expo = pg.evaluate("() => document.querySelector('#ck-view feFuncR').getAttribute('amplitude')")
      assert abs(float(expo) - 2 ** 1.5) < 1e-3, expo; ok('exposure of 1.5 stops multiplies by 2^1.5')
      grp.get_by_role('button', name='Reset the display').click(); pg.wait_for_timeout(300)
      assert 'ck-view' not in video_filter(); ok('Reset removes the filter')
      pg.get_by_role('button', name=re.compile('^Display')).click()

      # ---- scopes
      pg.get_by_role('button', name='Scopes', exact=True).click()
      dlg = pg.get_by_role('dialog'); expect(dlg.get_by_test_id('scope-stats')).to_be_visible(timeout=15000)
      pg.wait_for_timeout(300)
      sel = dlg.get_by_label('Scope layer'); sel.select_option(label='Source'); pg.wait_for_timeout(1500)
      txt = dlg.get_by_test_id('scope-stats').inner_text()
      m = re.search(r'Mean R / G / B\s*([\d.]+) / ([\d.]+) / ([\d.]+)', txt)
      r, g, bl = map(float, m.groups())
      assert g > 130 and r < 90, (r, g, bl)
      ok('the statistics of the green-screen source show a strong green mean')
      for view in ('Waveform', 'RGB parade', 'Histogram', 'Vectorscope'):
          dlg.get_by_role('radio', name=view).click(); pg.wait_for_timeout(200)
          lit = pg.evaluate("() => { const c=document.querySelector('[data-testid=scope-canvas]'); const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let n=0; for(let i=0;i<d.length;i+=4) if(d[i]+d[i+1]+d[i+2]>120) n++; return n; }")
          assert lit > 300, (view, lit)
      ok('waveform, parade, histogram and vectorscope all draw')
      if shots: pg.screenshot(path=os.path.join(shots, 's1-scopes.png'))

      # ---- the matte scope
      labels = sel.locator('option').all_inner_texts()
      alpha = [l for l in labels if re.search('alpha', l, re.I) and 'refined' not in l][0]
      sel.select_option(label=alpha); pg.wait_for_timeout(1500)
      mt = dlg.get_by_test_id('matte-stats'); expect(mt).to_be_visible()
      t = mt.inner_text()
      mm = re.search(r'Opaque ([\d.]+)%, transparent ([\d.]+)%, partly transparent ([\d.]+)%', t)
      opaque, transp, semi = map(float, mm.groups())
      assert 20 < opaque < 40 and transp > 60 and semi < 8, (opaque, transp, semi)
      ok('the matte scope reports how much is opaque, transparent and partly transparent')
      sel.select_option(label='Source'); pg.wait_for_timeout(800)
      expect(dlg.get_by_test_id('matte-stats')).to_have_count(0); ok('the matte numbers appear only for matte layers')
      pg.keyboard.press('Escape'); expect(pg.get_by_role('dialog')).to_have_count(0); ok('the dialog closes with Escape')
      b.close()
except Exception as e:
  print('FAIL:', str(e).split('Call log')[0][:700])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 11 and not errs) else 1)
