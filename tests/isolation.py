"""Exercise the historical and engineering apps in sibling scopes on one origin."""
import json
import os
import shutil
import sys
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

fixture = json.loads(Path('tests/fixtures/full-v1.json').read_text())
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

def opened(page,url):
    page.goto(url)
    page.wait_for_function('!!window.VCDiagnostics')
    page.evaluate('navigator.serviceWorker.ready.then(()=>true)')
    page.wait_for_function('!!navigator.serviceWorker.controller')

def upload(page,selector,data):
    page.locator(selector).set_input_files({'name':'fixture.json','mimeType':'application/json',
                                           'buffer':json.dumps(data).encode()})

def update(page,folder,old,new):
    worker=folder/'sw.js'
    text=worker.read_text()
    assert old in text
    worker.write_text(text.replace(old,new,1))
    page.evaluate("""async()=>{const r=await navigator.serviceWorker.ready; await r.update()}""")
    page.wait_for_function("key=>caches.has(key)",arg=new.split("'")[-2] if folder.name=='via-classica' else page.evaluate('VCEnv.cachePrefix')+'test-update')

with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    root=Path(tmp)
    prod=root/'via-classica'
    shutil.copytree(sys.argv[1],prod,ignore=shutil.ignore_patterns('base.tar'))
    preview=root/'preview'
    preview.mkdir()
    for name in Path('runtime-files.txt').read_text().splitlines():
        shutil.copyfile(name,preview/name)
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=root))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    base=f'http://localhost:{server.server_port}'
    browser=pw.chromium.launch(executable_path=os.getenv('VC_CHROMIUM') or None)
    ctx=browser.new_context()
    old=ctx.new_page()
    opened(old,base+'/via-classica/')
    old.on('dialog',lambda d:d.accept())
    old.evaluate("""()=>{localStorage.setItem('viaClassicaProdOnly','private-fixture');
      sessionStorage.setItem('viaClassicaReturnTask','prod-task');
      navigator.locks.request('via-classica-data-access',()=>new Promise(()=>{}));}""")
    # Same tab, same native sessionStorage across paths.
    page=ctx.new_page()
    page.goto(base+'/via-classica/backup-before-update.html')
    page.evaluate("sessionStorage.setItem('viaClassicaReturnTask','prod-task')")
    opened(page,base+'/preview/')
    page.on('dialog',lambda d:d.accept())
    assert page.evaluate("VCData.session.getItem('viaClassicaReturnTask')") is None
    page.evaluate("VCData.session.setItem('viaClassicaReturnTask','preview-task')")
    assert page.evaluate("sessionStorage.getItem('viaClassicaReturnTask')")=='prod-task'
    assert 'viaClassicaProdOnly' not in page.evaluate('VCData.snapshot().localStorage')
    assert page.evaluate('navigator.serviceWorker.controller.scriptURL').startswith(base+'/preview/')
    prod_before=old.evaluate("Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('viaClassica')))")
    for _ in range(4):
        with page.expect_navigation():
            upload(page,'#importFullBackupFile',fixture)
        page.wait_for_function('!!window.VCDiagnostics')
    assert old.evaluate("Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('viaClassica')))")==prod_before
    retention=page.evaluate("""()=>{const p=VCEnv.namespace+'vc.gen.';
      return new Set(Object.keys(localStorage).filter(k=>k.startsWith(p)).map(k=>k.slice(p.length).split('.')[0])).size}""")
    assert retention==2
    before=page.evaluate('VCData.snapshot().localStorage')
    old.evaluate("document.querySelector('[data-page=data]').click()")
    with old.expect_download() as download:
        old.locator('#exportFullBackup').click()
    assert json.loads(download.value.path().read_text())['localStorage']=={
        k:v for k,v in prod_before.items() if k!='viaClassicaFullBackup_preimport'}
    with old.expect_navigation():
        upload(old,'#importFullBackupFile',fixture)
    old.wait_for_function('!!window.VCDiagnostics')
    assert page.evaluate('VCData.snapshot().localStorage')==before
    preview_cache=page.evaluate("VCEnv.cachePrefix+'vc03'")
    legacy_cache='via-classica-v15.2-r2-candidate'
    update(old,prod,repr(legacy_cache),repr('via-classica-fixture-update'))
    old.wait_for_function('k=>caches.has(k).then(v=>!v)',arg=legacy_cache)
    assert page.evaluate('k=>caches.has(k)',preview_cache)
    update(page,preview,"+ 'vc03'","+ 'test-update'")
    page.wait_for_function('k=>caches.has(k).then(v=>!v)',arg=preview_cache)
    assert old.evaluate("caches.has('via-classica-fixture-update')")
    assert page.evaluate('VCData.snapshot().localStorage')==before

    schedule={'format':'via-classica-schedule-v1','tasks':[{'id':'vc03-partial','text':'Fixture','date':'2027-03-01'}]}
    other=ctx.new_page()
    opened(other,base+'/preview/')
    upload(page,'#importPlannerScheduleFile',schedule)
    page.wait_for_function("document.querySelector('#plannerScheduleStatus').textContent.includes('вкладки')")
    assert page.evaluate('VCData.snapshot().localStorage')==before
    other.close()
    with page.expect_navigation():
        upload(page,'#importPlannerScheduleFile',schedule)
    page.wait_for_function('!!window.VCDiagnostics')
    after=page.evaluate('VCData.snapshot().localStorage')
    assert any(t['id']=='vc03-partial' for t in json.loads(after['viaClassicaV2'])['tasks'])
    assert after['viaClassicaEnglishV1']==before['viaClassicaEnglishV1']
    ctx.close()
    ctx=browser.new_context()
    ctx.add_init_script("Object.defineProperty(navigator,'locks',{value:undefined})")
    page=ctx.new_page()
    opened(page,base+'/preview/')
    page.on('dialog',lambda d:d.accept())
    before=page.evaluate('VCData.snapshot().localStorage')
    upload(page,'#importFullBackupFile',fixture)
    page.wait_for_function("document.querySelector('#fullBackupStatus').textContent.includes('Web Locks')")
    upload(page,'#importPlannerScheduleFile',schedule)
    page.wait_for_function("document.querySelector('#plannerScheduleStatus').textContent.includes('Web Locks')")
    assert page.evaluate('VCData.snapshot().localStorage')==before
    browser.close()
    server.shutdown()
print('PASS sibling scopes, bidirectional restore/update/cache cleanup, retention, partial import and no locks')
