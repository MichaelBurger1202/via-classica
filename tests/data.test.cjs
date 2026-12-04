const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../data-layer.js'),'utf8');
const fixture = require('./fixtures/full-v1.json');

function machine(map, interrupt = Infinity) {
  let writes = 0;
  function store(entries) {
    return {
      get length() { return entries.size; },
      key: i => [...entries.keys()][i],
      getItem: k => entries.get(k) ?? null,
      setItem(k,v) {
        if (++writes >= interrupt) throw Error('interrupted');
        entries.set(k,v);
      },
      removeItem(k) {
        if (writes >= interrupt) throw Error('stopped');
        entries.delete(k);
      }
    };
  }
  const window = {};
  vm.runInNewContext(source,{VCEnv:{namespace:"",lock:"production"},window,localStorage:store(map),sessionStorage:store(new Map()),
    navigator:{locks:{request:async (name,options,fn)=>fn({})}},crypto});
  return window.VCData;
}
test('legacy emergency input, rejected schemas and versions',()=>{
  const api=machine(new Map());
  const old=structuredClone(fixture);
  old.appVersion='pre-v14';
  old.localStorage.viaClassicaFullBackup_preimport='historical';
  assert.equal(api.parse(old).entries.viaClassicaFullBackup_preimport,'historical');
  for(const payload of [{}, {...old,formatVersion:2}, {...old,localStorage:{}},
    {...old,localStorage:{viaClassicaV2:'broken'}}, {...old,localStorage:{viaClassicaEnglishV1:'{"dict":42}'}},
    {...old,localStorage:{viaClassicaEnglishDiagnosticsV1:'{"schemaVersion":8,"attempts":[]}'}}])
    assert.throws(()=>api.parse(payload));
});
test('interruption at each staged write and commit, restart and retry',async()=>{
  for(let cut=1;cut<=12;cut++){
    const source={viaClassicaV2:'{"tasks":[]}',viaClassicaUnknown:'keep'};
    const map=new Map(Object.entries(source));
    const api=machine(map,cut);
    await api.begin();
    let committed=true;
    try {await api.restore(fixture,api.snapshot());} catch {committed=false;}
    const reopened=machine(map);
    await reopened.begin();
    const target={...fixture.localStorage,viaClassicaUnknown:'keep'};
    assert.deepEqual({...reopened.snapshot().localStorage},committed?target:source);
    if(!committed){
      await reopened.restore(fixture,reopened.snapshot());
      const again=machine(map);
      await again.begin();
      assert.deepEqual({...again.snapshot().localStorage},target);
    }
    assert.equal(map.get('viaClassicaUnknown'),'keep');
  }
});
