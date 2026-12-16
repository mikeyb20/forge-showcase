// Applies the saved theme before first paint. A file, not an inline script, so the
// CSP can drop script-src 'unsafe-inline' (public-Forge audit A-1 chain).
(function(){
  var t = localStorage.getItem('theme') || 'dark';
  var light = t === 'light' || (t === 'system' && !window.matchMedia('(prefers-color-scheme: dark)').matches);
  if (light) document.documentElement.classList.add('light');
  document.documentElement.style.colorScheme = light ? 'light' : 'dark';
  var p = localStorage.getItem('theme-palette');
  if (p === 'm-blachford' || p === 'night-forge' || p === 'graphite-amber' || p === 'dusk-paper') document.documentElement.dataset.theme = p;
  var f = localStorage.getItem('theme-font');
  if (f === 'opendyslexic' || f === 'atkinson' || f === 'lexend' || f === 'system') document.documentElement.dataset.font = f;
})();

