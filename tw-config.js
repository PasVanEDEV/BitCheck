// Donkere modus en tekstgrootte zetten vóór het tekenen (los bestand vanwege de Content-Security-Policy).
// Het Tailwind-thema staat in tailwind.config.js (wordt ingebouwd in tw.css).
(function () {
  // Donkere modus meteen zetten (vóór het tekenen), anders flitst de pagina eerst licht.
  // Keuze in localStorage 'btcdash.thema' = 'donker' | 'licht'; geen keuze = volg het apparaat.
  let keuze = '';
  try { keuze = localStorage.getItem('btcdash.thema') || ''; } catch (e) { /* private mode */ }
  const donker = keuze === 'donker' || (keuze !== 'licht' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  if (donker) document.documentElement.classList.add('donker');

  // Tekstgrootte ('btcdash.tekst' = 'groter' | 'grootst'; anders normaal)
  let tekst = '';
  try { tekst = localStorage.getItem('btcdash.tekst') || ''; } catch (e) { /* private mode */ }
  if (tekst === 'groter' || tekst === 'grootst') document.documentElement.classList.add('tekst-' + tekst);
})();
