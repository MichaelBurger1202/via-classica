// A committed generation is selected by one atomic localStorage write.
// Keep original keys, the selected generation and its direct predecessor.
(() => {
  'use strict';
  const namespace = VCEnv.namespace;
  const generations = namespace + 'vc.gen.';
  const pointer = namespace + 'vc.data.active';
  const pending = namespace + 'vc.data.staging';
  const safety = 'viaClassicaFullBackup_preimport';
  const returnKey = 'viaClassicaReturnTask';
  const format = 'via-classica-full-backup-v1';
  const lock = VCEnv.lock;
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
    prefix = generation ? generations + generation + '.' : namespace;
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
    setItem(key,value) { current(); check(writable,'Запись временно заблокирована.'); sessionStorage.setItem(prefix + key,value); },
    removeItem(key) { current(); check(writable,'Запись временно заблокирована.'); sessionStorage.removeItem(prefix + key); }
  };
  function snapshot() {
    current();
    const entries = {};
    for (let i=0; i<localStorage.length; i++) {
      const key = logical(localStorage.key(i));
      if (key && key !== safety) entries[key] = storage.getItem(key);
    }
    return {format, formatVersion:1, productVersion:'15.3-vc03', createdAt:new Date().toISOString(),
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
  // Only UUID generation keys in this environment are eligible. Original storage
  // has no generation prefix. Work from a stable list as Storage order can change.
  function prune(active, previous) {
    for (const store of [localStorage,sessionStorage]) {
      const obsolete = [];
      for (let i=0; i<store.length; i++) {
        const key = store.key(i);
        if (!key.startsWith(generations)) continue;
        const id = key.slice(generations.length).split('.')[0];
        if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) &&
            id !== active && id !== previous) obsolete.push(key);
      }
      for (const key of obsolete) store.removeItem(key);
    }
  }

  async function spaceEstimate(payload,before) {
    const kib = 1024;
    const bytes = 2 * (JSON.stringify(payload).length + JSON.stringify(before).length);
    let message = 'Оценка места для подготовки и копии: около ' + Math.ceil(bytes/kib) + ' КиБ.';
    try {
      const estimate = await navigator.storage?.estimate();
      if (Number.isFinite(estimate?.quota) && Number.isFinite(estimate.usage)) {
        message += ' Свободно для всего сайта около ' +
          Math.floor(Math.max(0,estimate.quota-estimate.usage)/kib) + ' КиБ.';
      }
    } catch { /* Browsers may withhold origin quota information. */ }
    return message + ' Отдельный лимит localStorage проверяется при записи.';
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
        const previous = generation && localStorage.getItem(prefix + 'parent');
        prune(generation, previous);
        const next = crypto.randomUUID();
        const staging = generations + next + '.';
        const written = [];
        checkedWrite(localStorage,pending,next);
        try {
          const stage = (key,value) => {
            written.push(key);
            checkedWrite(localStorage,staging + key,value);
          };
          if (generation) stage('parent',generation);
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
        try { localStorage.removeItem(pending); prune(next,generation); } catch {}
      });
    } catch (error) {
      await begin();
      if (originalGeneration !== generation) {
        writable = false;
        generation = originalGeneration;
        throw new Error('Данные изменились в другом окне. Обновите страницу.');
      }
      if (error.name === 'QuotaExceededError') {
        throw new Error('Недостаточно места (quota). Скачайте копию и освободите место. Исходные данные сохранены.');
      }
      throw error;
    }
    // Keep the old UI read-only until the caller reloads it.
  }
  window.VCData = {begin, spaceEstimate, storage, session, logical, snapshot, parse, restore, schemas:Object.keys(schemas)};
})();
