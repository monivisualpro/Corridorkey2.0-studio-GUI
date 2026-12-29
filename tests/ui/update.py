import json, sys
from playwright.sync_api import sync_playwright, expect

state = {'status': 'available', 'current': '0.0.0', 'latest': '0.0.1', 'auto': True, 'platform': 'win32', 'notes': 'Fixes',
         'download': {'state': 'downloading', 'version': '0.0.1', 'received': 5e6, 'total': 1e7}}
calls = []

def api(route):
    action = route.request.url.split('/api/update')[1]
    if action:
        calls.append(action)
    if action == '/cancel': state.update(auto=False, download={'state': 'idle'})
    if action == '/download': state['download'] = {'state': 'ready', 'version': '0.0.1'}
    if action == '/later': state['download']['later'] = True
    route.fulfill(content_type='application/json', body=json.dumps(state))

with sync_playwright() as p:
    pg = p.chromium.launch().new_page()
    state['asset'] = {'sha256': 'a' * 64, 'sizeBytes': 1e7}
    pg.route('**/api/update**', api)
    pg.goto(sys.argv[1])
    card = pg.get_by_role('status', name='Software update')
    expect(card).to_contain_text('5 MB of 10 MB')
    card.get_by_role('button', name='Cancel').click()
    card.get_by_role('button', name='Download').click()
    expect(card).to_contain_text('Update ready')
    expect(card.get_by_role('button', name='Install and restart')).to_be_visible()
    card.get_by_role('button', name='Later').click()
    expect(card).to_have_count(0)
    assert calls == ['/cancel', '/download', '/later'], calls
    print('PASS update cards: progress, cancel, download, ready, later')
