"""Run from the repository root. Set VC_BASELINE to a checkout to test r2."""
import json
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(os.getenv('VC_BASELINE', '.')).resolve()
fixture = json.loads(Path('tests/fixtures/full-v1.json').read_text())
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=root))
threading.Thread(target=server.serve_forever, daemon=True).start()
url = f'http://localhost:{server.server_port}/'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('VC_CHROMIUM') or None)
    context = browser.new_context()
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(url)
    page.wait_for_function("typeof window.showEnglishDictionary === 'function'")
    page.evaluate("document.querySelector('[data-page=data]').click()")
    page.on('dialog', lambda d: d.accept())

    def upload(payload):
        page.locator('#importFullBackupFile').set_input_files({
            'name':'synthetic.json','mimeType':'application/json','buffer':json.dumps(payload).encode()})

    if not os.getenv('VC_BASELINE'):
        other = context.new_page()
        other.goto(url)
        other.wait_for_function('!!window.VCDiagnostics')
        upload(fixture)
        page.wait_for_function("document.querySelector('#fullBackupStatus').textContent.includes('вкладки')")
        other.close()
        # Inject a quota exception at the native storage boundary in this test profile.
        page.evaluate("""() => { const original=Storage.prototype.setItem;
          window.resumeWrites=()=>Storage.prototype.setItem=original;
          Storage.prototype.setItem=function(k,v){
            if(k.startsWith(VCEnv.namespace+'vc.gen.'))throw new DOMException('Test quota','QuotaExceededError');
            return original.call(this,k,v);
          }; }""")
        upload(fixture)
        page.wait_for_function("document.querySelector('#fullBackupStatus').textContent.includes('(quota)')")
        assert page.evaluate("localStorage.getItem(VCEnv.namespace+'vc.data.active')") is None
        page.evaluate("() => { resumeWrites(); }")
        oversized = {**fixture, 'localStorage':{**fixture['localStorage'],'viaClassicaFixturePadding':'x'*(6*1024*1024)}}
        page.locator("#fullBackupStatus").evaluate("e => { e.textContent = ''; }")
        upload(oversized)
        page.wait_for_function("!document.querySelector('#importFullBackupFile').value && document.querySelector('#fullBackupStatus').classList.contains('bad') && /quota/i.test(document.querySelector('#fullBackupStatus').textContent)")
        assert page.evaluate("localStorage.getItem(VCEnv.namespace+'vc.data.active')") is None
    with page.expect_navigation():
        upload(fixture)
    page.wait_for_function("typeof window.showEnglishDictionary === 'function'")
    page.evaluate("document.querySelector('[data-page=data]').click()")
    with page.expect_download() as download:
        page.locator('#exportFullBackup').click()
    saved = json.loads(download.value.path().read_text())
    assert saved['localStorage']['viaClassicaLegacyFixture'] == 'opaque'
    english = json.loads(saved['localStorage']['viaClassicaEnglishV1'])
    assert english['dict'][0]['key'] == 'sample' and english['history'][0]['taskId'] == 'fixture'
    assert any(t['id']=='fixture-task' for t in json.loads(saved['localStorage']['viaClassicaV2'])['tasks'])
    page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
    page.wait_for_function("!!navigator.serviceWorker.controller")
    context.set_offline(True)
    page.reload()
    page.wait_for_function("typeof window.showEnglishDictionary === 'function'")
    context.set_offline(False)
    page.goto(url+'backup-before-update.html')
    with page.expect_download() as download:
        page.locator('#backup').click()
    emergency = json.loads(download.value.path().read_text())
    assert ('viaClassicaFullBackup_preimport' in emergency['localStorage']) == bool(os.getenv('VC_BASELINE'))
    if not os.getenv('VC_BASELINE'):
        page.goto(url)
        page.wait_for_function('!!window.VCDiagnostics')
        with page.expect_navigation():
            upload(emergency)
        page.wait_for_function('!!window.VCDiagnostics')
        legacy = {'format':fixture['format'], 'appVersion':'pre-v14', 'localStorage':{
            'viaClassicaPlannerV2':json.dumps({'recurring':[],'modes':{'2026-01-10':'vacation'}}),
            'viaClassicaV2':fixture['localStorage']['viaClassicaV2']}}
        with page.expect_navigation():
            upload(legacy)
        page.wait_for_function('!!window.VCDiagnostics')
        app = page.evaluate('VCData.snapshot().localStorage')
        assert app['viaClassicaPlannerV2'] == legacy['localStorage']['viaClassicaPlannerV2']
        assert json.loads(app['viaClassicaPlannerV3'])['modes']['2026-01-10'] == 'heavy'
    assert not errors, errors
    browser.close()
print('PASS browser workflow', 'baseline' if os.getenv('VC_BASELINE') else 'VC-02')
