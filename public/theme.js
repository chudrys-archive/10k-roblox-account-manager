// Applied in <head> before first paint so there is no flash of the wrong theme.
(function () {
  var t = 'dark';
  try { t = JSON.parse(localStorage.getItem('iram_theme')) || 'dark'; } catch (e) {}
  document.documentElement.setAttribute('data-theme', t === 'light' ? 'light' : 'dark');
  var de = document.documentElement, np = 'left', ns = 'full';
  try { if (localStorage.getItem('iram_ui') !== '10') { localStorage.setItem('iram_navsize', 'full'); localStorage.setItem('iram_nav', 'left'); localStorage.removeItem('iram_accent'); localStorage.setItem('iram_ui', '10'); } } catch (e) {}
  try {
    var p = localStorage.getItem('iram_nav'); if (p === 'top' || p === 'bottom') np = p;
    var z = localStorage.getItem('iram_navsize'); if (z === 'compact' || z === 'tiny') ns = 'compact';
  } catch (e) {}
  de.setAttribute('data-nav', np); de.setAttribute('data-navsize', ns);
  try {
    var a = localStorage.getItem('iram_accent'); if (a) document.documentElement.setAttribute('data-accent', a);
    var mo = localStorage.getItem('iram_motion9'); if (mo === 'off' || mo === 'reduced') document.documentElement.setAttribute('data-motion', mo);
    var ac = localStorage.getItem('iram_accentHex'); if (ac && /^#[0-9a-f]{6}$/i.test(ac) && ac.toLowerCase() !== '#f1f1f3') document.documentElement.style.setProperty('--accent', ac);
    var sk = localStorage.getItem('iram_themeName'); if (sk) document.documentElement.setAttribute('data-skin', sk);
  } catch (e) {}
})();
