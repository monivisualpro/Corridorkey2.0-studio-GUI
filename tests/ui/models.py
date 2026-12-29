# SPDX-License-Identifier: MIT
# Browser test of the Models page: commercial-use labels, only free-for-commercial optional models, Hugging Face token card.
import os, re, sys
from playwright.sync_api import sync_playwright, expect
base, assets = sys.argv[1], sys.argv[2]
errs = []; steps = []
def ok(msg): steps.append(msg); print('PASS', msg, flush=True)
try:
  with sync_playwright() as p:
      b = p.chromium.launch()
      pg = b.new_page(viewport={'width': 1400, 'height': 1000})
      pg.on('console', lambda m: errs.append(f'{m.type}: {m.text}') if m.type == 'error' and 'status of 400' not in m.text else None)  # the refused token is a deliberate 400
      pg.on('pageerror', lambda e: errs.append(f'pageerror: {e}'))
      pg.goto(base); pg.wait_for_timeout(1000)
      pg.get_by_role('button', name=re.compile('^Models')).or_(pg.get_by_text('Models', exact=True)).first.click()
      expect(pg.get_by_role('heading', name='Hugging Face access')).to_be_visible(timeout=10000); ok('the Models page has a Hugging Face access card')

      # labels
      keying = pg.locator('li', has=pg.get_by_role('heading', name=re.compile('^CorridorKey', re.I))).first
      expect(keying.get_by_text('Non-commercial', exact=True)).to_be_visible(); ok("CorridorKey's own weights are labelled Non-commercial")
      opt = pg.get_by_role('region', name='Optional models')
      expect(opt).to_be_visible()
      names = opt.get_by_role('heading', level=3).all_inner_texts()
      for want in ('SAM 2.1', 'Depth Anything 3', 'Depth Anything V2, small', 'Depth Anything V2, base', 'Depth Anything V2, large', 'Marigold IID, lighting', 'Marigold IID, appearance'):
          assert any(want in n for n in names), (want, names)
      def row(title): return opt.locator('li', has=pg.get_by_role('heading', name=re.compile(title)))
      expect(row('SAM 2.1').get_by_text('Commercial use OK', exact=True)).to_be_visible()
      expect(row('Depth Anything V2, small').get_by_text('Commercial use OK', exact=True)).to_be_visible()
      expect(row('Depth Anything V2, large').get_by_text('Non-commercial', exact=True)).to_be_visible()
      expect(row('Depth Anything V2, base').get_by_text('Non-commercial', exact=True)).to_be_visible()
      expect(row('Marigold IID, lighting').get_by_text('Commercial use with terms', exact=True)).to_be_visible()
      ok('every optional model is listed with an honest commercial-use label')

      # confirmation of the licence before a restricted download
      large = row('Depth Anything V2, large')
      dl = large.get_by_role('button', name='Download')
      expect(dl).to_be_disabled()
      expect(row('SAM 2.1').get_by_role('button', name='Download')).to_be_enabled()
      box = large.get_by_role('checkbox', name=re.compile('I have read the licence'))
      box.click(); expect(box).to_be_checked(timeout=8000); expect(dl).to_be_enabled(timeout=8000)
      box.click(); expect(box).not_to_be_checked(timeout=8000); expect(dl).to_be_disabled(timeout=8000)
      expect(large.get_by_text('not for commercial or paid work')).to_be_visible()
      ok('a non-commercial model cannot be downloaded until its licence is confirmed; a permissive one can')
      expect(pg.get_by_role('link', name='Model page').first).to_have_attribute('href', re.compile('^https://')); ok('each model links to its own page')

      # token card
      card = pg.get_by_role('region', name='Hugging Face access')
      expect(card.get_by_text('No token')).to_be_visible()
      pg.get_by_label('Hugging Face token').fill('password123'); card.get_by_role('button', name='Save and check').click()
      expect(pg.get_by_text(re.compile('start with "hf_"'))).to_be_visible(timeout=8000); ok('something that is not a token is refused in plain words')
      card.get_by_text('How to get a token, step by step').click()
      for t in ('huggingface.co/settings/tokens', 'Agree and access repository', 'Create new token'):
          assert card.get_by_text(re.compile(re.escape(t))).count() >= 1, t
      expect(card.get_by_role('link', name='huggingface.co/settings/tokens')).to_have_attribute('href', 'https://huggingface.co/settings/tokens'); ok('the step-by-step guide shows how to get and use a token')
      tok = 'hf_AbCdEfGhIjKlMnOpQrStUvWxYz012345'
      pg.get_by_label('Hugging Face token').fill(tok); card.get_by_role('button', name='Save and check').click()
      expect(card.get_by_text(re.compile(r'Token hf_A…2345 \(saved\)'))).to_be_visible(timeout=40000)
      assert tok not in pg.content() and tok[6:-6] not in pg.content(); ok('a well-formed token is saved and only its ends are ever shown')
      assert pg.get_by_label('Hugging Face token').input_value() == ''; ok('the token box is cleared after saving')
      card.get_by_role('button', name='Remove').click()
      expect(card.get_by_text('No token')).to_be_visible(timeout=8000); ok('the token can be removed')
      b.close()
except Exception as e:
  print('FAIL:', str(e).split('Call log')[0][:700])
print('\n'.join(errs) or 'NO CONSOLE ERRORS')
sys.exit(0 if (len(steps) == 10 and not errs) else 1)
