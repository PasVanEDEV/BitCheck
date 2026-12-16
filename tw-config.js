// Set dark mode and text size before drawing (separate file because of the Content-Security-Policy).
// The Tailwind theme is in tailwind.config.js (built into tw.css).
(function () {
  // Set dark mode right away (before drawing), otherwise the page flashes light first.
  // Choice in localStorage 'btcdash.thema' = 'donker' (dark) | 'licht' (light); no choice = follow the device.
  let keuze = '';
  try { keuze = localStorage.getItem('btcdash.thema') || ''; } catch (e) { /* private mode */ }
  const donker = keuze === 'donker' || (keuze !== 'licht' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  if (donker) document.documentElement.classList.add('donker');

  // Text size ('btcdash.tekst' = 'groter' (larger) | 'grootst' (largest); otherwise normal)
  let tekst = '';
  try { tekst = localStorage.getItem('btcdash.tekst') || ''; } catch (e) { /* private mode */ }
  if (tekst === 'groter' || tekst === 'grootst') document.documentElement.classList.add('tekst-' + tekst);
})();
