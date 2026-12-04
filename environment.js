// Build setting. The engineering checkout always starts in preview mode.
(() => {
  const mode = 'preview';
  if (!['preview','production'].includes(mode)) throw new Error('Неизвестное окружение.');
  const productionPath = '/via-classica/';
  const base = new URL('./', typeof document === 'undefined' ? self.location.href : document.currentScript.src);
  const localRoot = base.hostname === 'localhost' && base.pathname === '/';
  if (mode === 'preview' && !localRoot &&
      (base.pathname.startsWith(productionPath) || productionPath.startsWith(base.pathname))) {
    throw new Error('Для preview нужен отдельный каталог вне области production.');
  }
  if (mode === 'production' && base.pathname !== productionPath) throw new Error('Неверный путь production.');
  const id = mode + ':' + encodeURIComponent(base.pathname) + ':';
  globalThis.VCEnv = Object.freeze({
    mode, scope:base.pathname, namespace:mode === 'production' ? '' : 'vc:' + id,
    cachePrefix:'VC-cache:' + id,
    lock:mode === 'production' ? 'via-classica-data-access' : 'VC-lock:' + id
  });
})();
