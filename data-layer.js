// A committed generation is selected by one atomic localStorage write.
// Original native keys and earlier generations stay available for recovery.
(() => {
  'use strict';
  const pointer = 'vc.data.active';
  const pending = 'vc.data.staging';
  const safety = 'viaClassicaFullBackup_preimport';
  const returnKey = 'viaClassicaReturnTask';
  const format = 'via-classica-full-backup-v1';
  const lock = 'via-classica-data-access';
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');
  const records = value => Array.isArray(value) && value.every(object);
  const schemas = {
    viaClassicaV2: {tasks: records, links: records, checks: object},
    viaClassicaPlannerV2: {recurring: records, modes: object, frozen: object},
    viaClassicaPlannerV3: {recurring: records, modes: object, frozen: object, actuals: object, context: object, chat: records, removedRecurringDefaults: strings, version: v => v === 14},
    viaClassicaEnglishV1: {dict: v => records(v) && v.every(item => typeof item.key === 'string'), history: records, topicHistory: records, session: v => v === null || object(v), profile: object},
    viaClassicaEnglishDiagnosticsV1: {schemaVersion: v => v === 1, attempts: records},
    viaClassicaEventsV1: {schema: v => v === 'via-classica-events-v1', events: records}
  };
  function check(ok, message) { if (!ok) throw new Error(message); }
  function parse(payload) {
    check(object(payload) && payload.format === format && (payload.formatVersion ?? 1) === 1 &&
      object(payload.localStorage), 'Неизвестная версия или структура копии.');
    const entries = {...payload.localStorage};
    for (const [key, raw] of Object.entries(entries)) {
      check(key.startsWith('viaClassica') && typeof raw === 'string', 'Недопустимая запись в копии.');
      if (!schemas[key]) continue;
      const data = JSON.parse(raw, (name,value) => {
        check(!['__proto__','prototype','constructor'].includes(name),'Недопустимое поле в разделе ' + key);
        return value;
      });
      const schema = schemas[key];
      check(object(data) && Object.keys(schema).some(field => field in data), 'Не распознан раздел ' + key);
      for (const [field, valid] of Object.entries(schema)) {
        check(!(field in data) || valid(data[field]), 'Повреждён раздел ' + key + ' (' + field + ')');
      }
      if (key === 'viaClassicaEventsV1') {
        const ids = new Set();
        check(/^\d{4}-\d{2}-\d{2}$/.test(data.checkedAt) &&
          data.events?.every(e => typeof e.id === 'string' && /^[-a-z0-9_]{4,120}$/i.test(e.id) &&
            !ids.has(e.id) && ids.add(e.id)), 'Повреждён календарь.');
      }
      if (key === 'viaClassicaV2') check((data.tasks ?? []).every(t => typeof t.text === 'string' && t.text.trim()), 'Повреждена задача.');
      if (key === 'viaClassicaEnglishDiagnosticsV1') check(data.schemaVersion === 1 && records(data.attempts), 'Неизвестная версия диагностики.');
      if (key === 'viaClassicaEventsV1') check(data.schema === 'via-classica-events-v1' && records(data.events), 'Неизвестная версия календаря.');
    }
    check(Object.keys(entries).some(k => Object.hasOwn(schemas,k)), 'В копии нет известных разделов.');
    check(payload.sessionStorage == null || object(payload.sessionStorage), 'Повреждена запись сеанса.');
    const task = payload.sessionStorage?.[returnKey] ?? null;
    check(task === null || typeof task === 'string', 'Повреждена ссылка на задание.');
    return {entries, task};
  }

  let generation, prefix, unlock, lease, writable = false;
  function select() {
    generation = localStorage.getItem(pointer);
    prefix = generation ? 'vc.gen.' + generation + '.' : '';
  }
  function current() {
    check(localStorage.getItem(pointer) === generation, 'Данные восстановлены в другом окне. Обновите страницу.');
  }
  function logical(key) {
    if (!key?.startsWith(prefix + 'viaClassica')) return null;
    return key.slice(prefix.length);
  }
  const storage = {
    getItem(key) { current(); return localStorage.getItem(prefix + key); },
    setItem(key,value) {
      current();
      check(writable,'Запись временно заблокирована.');
      localStorage.setItem(prefix + key,value);
    }
  };
  const session = {
    getItem(key) { current(); return sessionStorage.getItem(prefix + key); },
    setItem(key,value) { current(); sessionStorage.setItem(prefix + key,value); },
    removeItem(key) { current(); sessionStorage.removeItem(prefix + key); }
  };
  function snapshot() {
    current();
    const entries = {};
    for (let i=0; i<localStorage.length; i++) {
      const key = logical(localStorage.key(i));
      if (key && key !== safety) entries[key] = storage.getItem(key);
    }
    return {format, formatVersion:1, productVersion:'15.3-vc02', createdAt:new Date().toISOString(),
      localStorage:entries, sessionStorage:{[returnKey]:session.getItem(returnKey)}};
  }
  function begin() {
    // Without Web Locks the legacy UI remains usable; restore requires coordination.
    if (!navigator.locks) { select(); writable = true; return Promise.resolve(); }
    return new Promise((ready, reject) => {
      lease = navigator.locks.request(lock,{mode:'shared'},async () => {
        select();
        writable = true;
        const held = new Promise(resolve => { unlock = resolve; });
        ready();
        await held;
      }).catch(reject);
    });
  }
  function checkedWrite(store,key,value) {
    store.setItem(key,value);
    check(store.getItem(key) === value,'Не удалось проверить записанные данные.');
  }
  async function restore(payload, before) {
    const {entries, task} = parse(payload);
    check(navigator.locks && writable && unlock,'Для восстановления нужен браузер с Web Locks и активное окно.');
    const originalGeneration = generation;
    writable = false;
    unlock();
    await lease;
    try {
      await navigator.locks.request(lock,{mode:'exclusive',ifAvailable:true},held => {
        check(held,'Закройте остальные вкладки Via Classica и повторите восстановление.');
        const now = snapshot();
        check(JSON.stringify(now.localStorage) === JSON.stringify(before.localStorage) &&
          now.sessionStorage[returnKey] === before.sessionStorage[returnKey], 'После просмотра данные изменились. Выберите файл повторно.');
        // Under the exclusive lease only an unpublished generation can be discarded.
        const unfinished = localStorage.getItem(pending);
        if (unfinished && unfinished !== generation) {
          const abandoned = 'vc.gen.' + unfinished + '.';
          for (let i=localStorage.length-1; i>=0; i--) {
            const key = localStorage.key(i);
            if (key.startsWith(abandoned)) localStorage.removeItem(key);
          }
          sessionStorage.removeItem(abandoned + returnKey);
        }
        const next = crypto.randomUUID();
        const staging = 'vc.gen.' + next + '.';
        const written = [];
        checkedWrite(localStorage,pending,next);
        try {
          const stage = (key,value) => {
            written.push(key);
            checkedWrite(localStorage,staging + key,value);
          };
          // Unknown existing keys survive even when absent from an older backup.
          for (const [key,value] of Object.entries(now.localStorage)) {
            if (key !== 'viaClassicaPlannerV3_migration_v14' && !Object.hasOwn(schemas,key) && !Object.hasOwn(entries,key)) stage(key,value);
          }
          if (Object.hasOwn(entries,safety)) stage('legacy-preimport',entries[safety]);
          for (const [key,value] of Object.entries(entries)) if (key !== safety) stage(key,value);
          stage(safety,JSON.stringify(now));
          if (task !== null) checkedWrite(sessionStorage,staging + returnKey,task);
          localStorage.setItem(pointer,next);
        } catch (error) {
          for (const key of written) localStorage.removeItem(staging + key);
          sessionStorage.removeItem(staging + returnKey);
          throw error;
        }
        // A leftover marker for the active generation is harmless.
        try { localStorage.removeItem(pending); } catch {}
      });
    } catch (error) {
      await begin();
      if (originalGeneration !== generation) {
        writable = false;
        generation = originalGeneration;
        throw new Error('Данные изменились в другом окне. Обновите страницу.');
      }
      throw error;
    }
    // Keep the old UI read-only until the caller reloads it.
  }
  window.VCData = {begin, storage, session, logical, snapshot, parse, restore, schemas:Object.keys(schemas)};
})();
