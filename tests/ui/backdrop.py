# SPDX-License-Identifier: MIT
# Browser test of the Backdrop preview: put the keyed subject over a colour, a picture, with blur and light wrap.
import os, re, sys, tempfile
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
      pg.wait_for_timeout(2500)
      pg.get_by_role('button', name='Render clip').click()
      expect(pg.get_by_role('toolbar', name='Compare')).to_be_visible(timeout=60000); pg.wait_for_timeout(1500); ok('a render with alpha and fg exists')

      pg.get_by_role('button', name='Backdrop preview').click()
      dlg = pg.get_by_role('dialog')
      expect(dlg.get_by_text('Reading the render')).to_be_hidden(timeout=20000); ok('the backdrop preview reads the render')

      def px(x, y):
          return pg.evaluate('''([x,y]) => { const c=document.querySelector('[data-testid=backdrop-canvas]'); const d=c.getContext('2d').getImageData(x,y,1,1).data; return [d[0],d[1],d[2]]; }''', [x, y])
      dlg.get_by_label('Backdrop colour').fill('#ff0000'); pg.wait_for_timeout(400)
      out = px(20, 20); inn = px(250, 150)
      assert out[0] > 240 and out[1] < 15 and out[2] < 15, out
      assert abs(inn[0] - 128) < 25 and abs(inn[1] - 128) < 25 and inn[0] < 200, inn
      ok('outside the matte shows the backdrop, inside shows the subject')
      if shots: pg.screenshot(path=os.path.join(shots, 'b1-red.png'))

      dlg.get_by_role('radio', name='Gradient').click(); pg.wait_for_timeout(300)
      dlg.get_by_label('Backdrop bottom colour').fill('#0000ff'); pg.wait_for_timeout(400)
      top, bottom = px(20, 5), px(20, 350)
      assert top[0] > 200 and bottom[2] > 200 and bottom[0] < 60, (top, bottom)
      ok('a gradient backdrop runs from the top colour to the bottom colour')

      img = os.path.join(tempfile.mkdtemp(), 'bg.png'); Image.new('RGB', (64, 36), (20, 30, 220)).save(img)
      dlg.get_by_role('radio', name='Picture').click()
      dlg.get_by_label('Backdrop picture').set_input_files(img); pg.wait_for_timeout(600)
      pic = px(20, 20); assert pic[2] > 200 and pic[0] < 60, pic
      ok('a chosen picture becomes the backdrop')

      dlg.get_by_role('radio', name='Colour').click()
      dlg.get_by_label('Backdrop colour').fill('#00ff00'); pg.wait_for_timeout(300)
      dlg.get_by_label('Light wrap').or_(dlg.get_by_role('slider', name=re.compile('Light wrap'))).first.fill('0'); pg.wait_for_timeout(400)
      edge_nowrap = px(170, 150)
      dlg.get_by_role('slider', name=re.compile('Light wrap')).first.fill('1'); pg.wait_for_timeout(600)
      edge_wrap = px(170, 150)
      assert edge_wrap[1] > edge_nowrap[1] + 5, (edge_nowrap, edge_wrap)
      ok('light wrap lets the backdrop colour spill onto the subject edge')

      dlg.get_by_role('switch', name='Show the matte').check(); pg.wait_for_timeout(300)
      white, black = px(250, 150), px(20, 20)
      assert white[0] > 240 and black[0] < 15, (white, black)
      ok('the matte can be shown on its own')
      pg.keyboard.press('Escape'); expect(pg.get_by_role('dialog')).to_have_count(0); ok('the dialog closes with Escape')
      b.close()
except Exception as e:
  print('FAIL:', str(e).split('Call log')[0][:700])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 8 and not errs) else 1)
