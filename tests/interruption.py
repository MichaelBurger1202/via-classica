"""Stop a Chromium page at a native write boundary, then reopen its origin."""
import json
import os
import threading
from pathlib import Path
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

fixture = json.loads(Path('tests/fixtures/emergency-v1.json').read_text())
server = ThreadingHTTPServer(('127.0.0.1',0), Quiet)
threading.Thread(target=server.serve_forever,daemon=True).start()
url = f'http://localhost:{server.server_port}/backup-before-update.html'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('VC_CHROMIUM') or None)
    for phase in ['staging','published']:
        ctx = browser.new_context()
        page = ctx.new_page()
        page.goto(url)
        page.wait_for_function("!!document.querySelector('#backup').onclick")
        page.evaluate("VCData.storage.setItem('viaClassicaV2', JSON.stringify({tasks:[]}))")
        source = page.evaluate('VCData.snapshot().localStorage')
        cdp = ctx.new_cdp_session(page)
        cdp.send('Debugger.enable')
        page.evaluate("""phase => {
          const original=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v){
            original.call(this,k,v);
            if((phase==='staging' && k.startsWith(VCEnv.namespace+'vc.gen.')) ||
               (phase==='published' && k===VCEnv.namespace+'vc.data.active')) { debugger; }
          };
        }""",phase)
        paused = []
        cdp.on('Debugger.paused', lambda _: paused.append(True))
        page.evaluate("p => {setTimeout(()=>VCData.restore(p,VCData.snapshot()),0)}",fixture)
        for _ in range(100):
            if paused: break
            page.wait_for_timeout(100)
        assert paused, phase
        page.close()
        resumed = ctx.new_page()
        resumed.goto(url)
        resumed.wait_for_function("!!document.querySelector('#backup').onclick")
        state = resumed.evaluate('VCData.snapshot().localStorage')
        target = {k:v for k,v in fixture['localStorage'].items() if k!='viaClassicaFullBackup_preimport'}
        assert state == (source if phase=='staging' else target)
        if phase=='staging':
            resumed.evaluate("p=>VCData.restore(p,VCData.snapshot())",fixture)
            resumed.reload()
            resumed.wait_for_function("!!document.querySelector('#backup').onclick")
            assert resumed.evaluate('VCData.snapshot().localStorage') == target
        with resumed.expect_download() as d:
            resumed.locator('#previous').click()
        assert json.loads(d.value.path().read_text())['localStorage']==source
        ctx.close()
        print('PASS interruption',phase)
    browser.close()
