/* Bitcoin Portfolio Dashboard — app.js
 * Vanilla JS + Chart.js. Geen secrets in de code: URL en token staan in localStorage.
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Config & opslag
  // ---------------------------------------------------------------------------
  const LS_URL = 'btcdash.apiUrl';
  const LS_TOKEN = 'btcdash.apiToken';
  const LS_RANGE = 'btcdash.range';
  const REFRESH_MS = 60 * 1000; // elke minuut de stand uit het script ophalen (de koers loopt live via de WebSocket)
  const FETCH_TIMEOUT_MS = 20000;

  const store = {
    get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* noop */ } },
  };

  const getConfig = () => ({ url: store.get(LS_URL), token: store.get(LS_TOKEN) });

  // Verbonden apparaten: elk apparaat een eigen willekeurig nummer (geen persoonsgegevens) plus een
  // omschrijving zoals "iPhone · Safari". Gaat bij elke aanroep mee; het script telt en toont ze.
  const LS_APPARAAT = 'btcdash.apparaat';
  let apparaatIdCache = '';
  function apparaatId() {
    if (apparaatIdCache) return apparaatIdCache;
    let id = store.get(LS_APPARAAT);
    if (!/^[a-z0-9]{16}$/.test(id)) {
      const a = new Uint8Array(16);
      crypto.getRandomValues(a);
      id = Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
      store.set(LS_APPARAAT, id);
    }
    apparaatIdCache = id;
    return id;
  }
  function apparaatNaam() {
    const ua = navigator.userAgent || '';
    const touch = navigator.maxTouchPoints > 1;
    const soort = /iPhone/.test(ua) ? 'iPhone'
      : /iPad/.test(ua) || (/Macintosh/.test(ua) && touch) ? 'iPad'
      : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android-telefoon' : 'Android-tablet')
      : /Windows/.test(ua) ? 'Windows-computer'
      : /Macintosh|Mac OS X/.test(ua) ? 'Mac'
      : /CrOS|Linux/.test(ua) ? 'Computer' : 'Apparaat';
    const app = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
    const browser = app ? 'app' : /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
      : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
    return [soort, browser].filter(Boolean).join(' · ');
  }
  const hasConfig = () => { const c = getConfig(); return !!(c.url && c.token); };
  // Hoofdapparaat (hoofdsleutel) of meekijken (eigen sleutel). Oud script zonder rol: hoofd.
  const isHoofd = () => !state.data || state.data.rol !== 'kijk';

  // Opruimen van de vroegere pincode. Was die versleuteld (v2), dan staat de toegangscode
  // niet meer op dit apparaat en moet het opnieuw gekoppeld worden.
  function ruimPincodeOp() {
    const oud = store.get('btcdash.pin');
    let versleuteld = false;
    try { const d = JSON.parse(oud || 'null'); versleuteld = !!(d && d.v === 2); } catch { /* noop */ }
    store.del('btcdash.pin');
    store.del('btcdash.pinFail');
    try { sessionStorage.removeItem('btcdash.ontgrendeld'); sessionStorage.removeItem('btcdash.tk'); } catch { /* noop */ }
    return versleuteld && !store.get(LS_TOKEN);
  }

  const state = {
    data: null,
    loading: false,
    chart: null,
    range: [7, 30, 365].includes(Number(store.get(LS_RANGE))) ? Number(store.get(LS_RANGE)) : 0,
    gmode: store.get('btcdash.gmode') === 'winst' ? 'winst' : 'waarde',
    timer: null,
  };

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

  const fmtEur = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtEur0 = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const fmtPct = new Intl.NumberFormat('nl-NL', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtBtc = new Intl.NumberFormat('nl-NL', { minimumFractionDigits: 8, maximumFractionDigits: 8 });

  const eur = (v) => (isNum(v) ? fmtEur.format(v) : '—');
  const eur0 = (v) => (isNum(v) ? fmtEur0.format(v) : '—');
  const btc = (v) => (isNum(v) ? '₿ ' + fmtBtc.format(v) : '—');
  const pct = (v) => (isNum(v) ? fmtPct.format(v) : '—');
  const signed = (v, f) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + f(Math.abs(v)) : '—');

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Parse "dd-mm-yyyy" of "dd-mm-yyyy hh:mm" naar Date. */
  function parseNL(s) {
    const m = /^(\d{1,2})-(\d{1,2})-(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(String(s || '').trim());
    if (!m) return null;
    return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  }
  const pad = (n) => String(n).padStart(2, '0');
  const shortDate = (d) => d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });

  function setText(id, text, colorClass) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.remove('skeleton', 'text-up', 'text-down', 'text-ink-300');
    if (colorClass) el.classList.add(colorClass);
  }
  const tone = (v) => (!isNum(v) || v === 0 ? 'text-ink-300' : v > 0 ? 'text-up' : 'text-down');

  // ---------------------------------------------------------------------------
  // URL-parameters → localStorage, daarna strippen uit de adresbalk
  // ---------------------------------------------------------------------------
  function consumeUrlParams() {
    const url = new URL(window.location.href);
    const api = url.searchParams.get('api');
    const token = url.searchParams.get('token');
    if (api || token) {
      if (api && token) {
        const huidig = getConfig();
        const zelfde = huidig.url === api.trim() && huidig.token === token.trim();
        if (hasConfig() && !zelfde) {
          // Nooit een gekoppeld apparaat via een link overschrijven: zo'n link kan van iemand anders komen
          // (dan zou de eigen sleutel weg zijn en toont de site de cijfers van die ander).
          setTimeout(() => showError('Deze link is niet gebruikt: dit apparaat is al gekoppeld. Komt de link van uzelf (bijvoorbeeld na een nieuwe toegangscode)? Tik dan eerst bij ⚙️ op "Gegevens wissen" en open de link daarna opnieuw. Gebruik nooit een link van iemand anders.'), 0);
        } else if (isValidApiUrl(api)) {
          store.set(LS_URL, api.trim());
          store.set(LS_TOKEN, token.trim());
        } else {
          setTimeout(() => showError('De api-parameter in de link is geen geldig Google Apps Script-adres (https://script.google.com/…).'), 0);
        }
      }
      url.searchParams.delete('api');
      url.searchParams.delete('token');
      const clean = url.pathname + (url.searchParams.toString() ? '?' + url.searchParams : '') + url.hash;
      history.replaceState(null, '', clean);
    }

  }

  function isValidApiUrl(s) {
    try { const u = new URL(String(s).trim()); return u.protocol === 'https:' && u.hostname === 'script.google.com'; } catch { return false; }
  }

  // ---------------------------------------------------------------------------
  // Data ophalen
  // ---------------------------------------------------------------------------
  async function fetchData(url, token, extra = {}, { ruw = false } = {}) {
    const u = new URL(url);
    u.searchParams.set('token', token);
    u.searchParams.set('apparaat', apparaatId());
    u.searchParams.set('naam', apparaatNaam());
    Object.entries(extra).forEach(([k, v]) => u.searchParams.set(k, v == null ? '' : String(v)));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      // Geen custom headers: zo blijft het een "simple request" (geen CORS-preflight), wat Apps Script vereist.
      res = await fetch(u.toString(), { method: 'GET', redirect: 'follow', cache: 'no-store', signal: ctrl.signal, referrerPolicy: 'no-referrer' });
    } catch (e) {
      const netwerk = (m) => Object.assign(new Error(m), { netwerk: true });
      if (e.name === 'AbortError') throw netwerk('Time-out: de API reageerde niet binnen 20 seconden.');
      throw netwerk('Kan de API niet bereiken. Controleer de URL en of de web-app is gedeployed voor "Iedereen".');
    } finally {
      clearTimeout(t);
    }
    if (!res.ok) throw new Error(`API gaf HTTP ${res.status} terug.`);
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch {
      throw new Error(/<html/i.test(text)
        ? 'De API gaf een HTML-pagina terug (vaak: inlogpagina). Zet "Wie heeft toegang" op "Iedereen".'
        : 'Ongeldig JSON-antwoord van de API.');
    }
    if (json && json.error === 'Ongeldige token.') {
      throw new Error('Geen toegang: de toegangscode klopt niet, of dit apparaat is afgesloten. Tik bij ⚙️ op "Gegevens wissen" en koppel opnieuw met een code van de hoofdgebruiker.');
    }
    if (json && json.error) throw new Error(`API-fout: ${json.error}`);
    if (!ruw) validate(json);
    return json;
  }

  function validate(d) {
    if (!d || typeof d !== 'object' || !d.overzicht || typeof d.overzicht !== 'object') {
      throw new Error('Onverwacht antwoord: "overzicht" ontbreekt. Klopt de token?');
    }
    d.openOrders = Array.isArray(d.openOrders) ? d.openOrders : [];
    d.afgehandeldeOrders = Array.isArray(d.afgehandeldeOrders) ? d.afgehandeldeOrders : [];
    d.historie = Array.isArray(d.historie) ? d.historie : [];
    d.releaseNotes = Array.isArray(d.releaseNotes) ? d.releaseNotes : [];
  }

  async function load({ silent = false } = {}) {
    if (!hasConfig()) { openSettings(true); return; }
    if (state.loading) return;
    state.loading = true;
    setRefreshing(true);
    if (!silent) hideError();
    const bewaardVoorStart = state.bewaardOp || 0;
    try {
      const { url, token } = getConfig();
      const data = await fetchData(url, token);
      // Intussen een instelling bewaard? Dan is dit antwoord ouder dan wat er al staat.
      if ((state.bewaardOp || 0) !== bewaardVoorStart) return;
      bewaarStand(data);
      state.standVan = null;
      verbergOffline();
      render(data);
      if (modal.open) renderApparaten();
      startLive();
      setSync('ok', data.overzicht.laatstGesynchroniseerd ? `Bijgewerkt: ${data.overzicht.laatstGesynchroniseerd}` : 'Bijgewerkt');
    } catch (e) {
      // Intussen gewist of een nieuwe sleutel bewaard? Dan hoort deze fout bij de oude sleutel: niet tonen.
      if ((state.bewaardOp || 0) !== bewaardVoorStart) return;
      if (!state.data) {
        const s = leesStand();
        if (s) { render(s.data); state.standVan = s.opgehaald; }
      }
      if ((e.netwerk || navigator.onLine === false) && state.data) {
        hideError();
        toonOffline();
        setSync('error', navigator.onLine === false ? 'Geen internet: laatst bekende stand' : 'Laatst bekende stand');
      } else {
        showError(e.message);
        setSync('error', state.data ? 'Kon niet bijwerken, cijfers zijn mogelijk oud' : 'Geen verbinding');
      }
    } finally {
      state.loading = false;
      setRefreshing(false);
      // Een ophaalronde die tijdens deze ronde werd gevraagd (bijv. na een nieuwe sleutel), is overgeslagen: nu alsnog.
      if ((state.bewaardOp || 0) !== bewaardVoorStart && hasConfig()) load({ silent: true });
    }
  }

  // ---------------------------------------------------------------------------
  // Laatst bekende stand op dit apparaat (voor zonder internet en een snelle start).
  // Alleen de cijfers, nooit de toegangscode. "Gegevens wissen" haalt dit ook weg.
  // ---------------------------------------------------------------------------
  const LS_STAND = 'btcdash.laatsteStand';   // { opgehaald: ms, data }
  const LS_KOERS = 'btcdash.laatsteKoers';   // { price, open24, at }
  const LS_GRAFIEK = 'btcdash.laatsteGrafiek'; // { range, allesStart, candles }

  function bewaarJson(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* vol of private mode */ } }
  function leesJson(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }

  function bewaarStand(data) { bewaarJson(LS_STAND, { opgehaald: Date.now(), data }); }
  function leesStand() {
    const s = leesJson(LS_STAND);
    if (!s || !s.data || !isNum(s.opgehaald)) return null;
    try { validate(s.data); } catch { return null; }
    return s;
  }

  const tijdTekst = (ms) => new Date(ms).toLocaleString('nl-NL', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

  function toonOffline() {
    const el = $('offlineBar');
    const van = state.standVan || leesStand()?.opgehaald;
    const titel = navigator.onLine === false ? 'Geen verbinding met internet' : 'De gegevens konden even niet worden opgehaald';
    el.innerHTML = `<p class="font-bold">📡 ${titel}</p>
      <p class="mt-1 text-sm uitleg">U ziet de laatst bekende stand${van ? ` (opgehaald op ${esc(tijdTekst(van))})` : ''}. Zodra het weer lukt, wordt alles vanzelf bijgewerkt.</p>`;
    el.classList.remove('hidden');
    $('staleBar').classList.add('hidden');
  }
  function verbergOffline() { $('offlineBar').classList.add('hidden'); if (state.data) renderStale(); }

  function startAutoRefresh() {
    clearInterval(state.timer);
    state.timer = setInterval(() => { if (!document.hidden) load({ silent: true }); }, REFRESH_MS);
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  // ---------------------------------------------------------------------------
  // Zakgeld-seintje: Bitcoin is het gekozen bedrag + veiligheidsmarge meer waard dan de inleg
  // (zelfde regel als de e-mail in het Apps Script; het bedrag staat daar in UITHAAL_BEDRAG)
  // ---------------------------------------------------------------------------
  const UITHAAL_BEDRAG = 200;      // standaard, als het script (nog) geen bedrag meestuurt
  const UITHAAL_BEDRAG_MIN = 100;  // schuif: van ...
  const UITHAAL_BEDRAG_MAX = 1000; // ... tot ...
  const UITHAAL_BEDRAG_STAP = 25;  // ... in stappen van
  const UITHAAL_MARGE_PCT = 0.10;  // marge 10% van het bedrag ...
  const UITHAAL_MARGE_MIN = 20;    // ... maar minstens € 20
  const UITHAAL_RESET_PCT = 0.75;
  // Naam en website van de beurs (uit het script: overzicht.aanbieder, zie aanbieders.gs). Ouder script: Bitvavo.
  function beurs() {
    const a = state.data?.overzicht?.aanbieder;
    if (!a || typeof a !== 'object') return { naam: 'Bitvavo', website: 'https://account.bitvavo.com/' };
    const website = /^https:\/\//.test(String(a.website || '')) ? String(a.website) : '';
    return { naam: String(a.naam || 'de beurs'), website };
  }
  const UITHAAL_DALING = 0.03;

  /** Veiligheidsmarge bij een bedrag (zelfde formule als uithaalMarge_() in het script). */
  function margeVoor(bedrag) { return Math.max(UITHAAL_MARGE_MIN, Math.round(bedrag * UITHAAL_MARGE_PCT)); }

  // Fase van het seintje: 'wacht' (nog niet bij bedrag + marge), 'klaar' (wel, prijs volgen), 'verkoop' (nu verkopen)
  function uithaalStand() {
    const o = state.data?.overzicht;
    const koers = live.price || o?.liveKoers;
    if (!o || !isNum(o.inleg) || !isNum(o.aantalBtc) || !o.aantalBtc || !isNum(koers)) return null;
    const u = o.uithaal || {};
    const pos = (v) => isNum(v) && v > 0;
    const bedrag = pos(u.bedrag) ? u.bedrag : (pos(u.grens) ? u.grens : UITHAAL_BEDRAG);
    const grens = pos(u.grens) ? u.grens : bedrag + margeVoor(bedrag);
    const reset = pos(u.reset) ? u.reset : bedrag * UITHAAL_RESET_PCT;
    const daling = pos(u.dalingPct) ? u.dalingPct : UITHAAL_DALING;
    const over = o.aantalBtc * koers - o.inleg;
    const grensKoers = (o.inleg + grens) / o.aantalBtc;
    let fase = u.fase || (over >= grens ? 'klaar' : 'wacht');
    if (over < reset) fase = 'wacht';
    else if (fase === 'wacht' && over >= grens) fase = 'klaar';
    const piek = Math.max(isNum(u.piek) ? u.piek : 0, koers);
    const verkoopKoers = Math.max(piek * (1 - daling), grensKoers);
    if (fase === 'klaar' && koers <= verkoopKoers && piek > grensKoers) fase = 'verkoop';
    return { o, koers, bedrag, grens, daling, over, grensKoers, fase, piek, verkoopKoers };
  }

  const knopBeurs = () => !beurs().website ? '' : `<a href="${esc(beurs().website)}" target="_blank" rel="noopener noreferrer"
          class="mt-4 inline-flex items-center justify-center gap-2 w-full sm:w-auto min-h-[52px] px-6 rounded-xl bg-up text-white text-lg font-bold hover:opacity-90 focus:outline-none focus-visible:ring-4 focus-visible:ring-up/40">Naar ${esc(beurs().naam)} ↗</a>`;
  const knopAanpassen = (bedrag) => !isHoofd() ? '' : `<button type="button" data-action="uithaal-instel"
          class="mt-3 min-h-[44px] px-1 text-sm font-semibold underline underline-offset-2 text-ink-400 hover:text-ink-950" aria-label="Bedrag aanpassen, nu ${eur0(bedrag)}">Bedrag aanpassen</button>`;

  function renderUithaal() {
    const el = $('uithaalBox');
    const st = uithaalStand();
    if (!st) { el.classList.add('hidden'); return; }
    const { bedrag, grens, daling, over, grensKoers, fase, piek, verkoopKoers, koers } = st;
    const marge = grens - bedrag;
    el.classList.remove('hidden');

    if (fase === 'verkoop') {
      const nu = over >= bedrag ? bedrag : Math.max(0, Math.floor(over / 10) * 10);
      el.className = 'mx-5 sm:mx-7 mb-5 rounded-2xl border-2 border-up bg-green-50 p-4 sm:p-5';
      el.innerHTML = `
        <p class="text-lg sm:text-xl font-bold text-up">💶 Nu verkopen: haal ${eur0(nu)} uit</p>
        <p class="mt-1.5 text-ink-300">De prijs is van de hoogste stand (<span class="num">${eur0(piek)}</span>) aan het zakken. Dit is een goed moment om het zakgeld vast te zetten.</p>
        <ol class="mt-3 space-y-1.5 text-ink-300 list-decimal pl-5">
          <li>Verkoop bij ${esc(beurs().naam)} voor <b class="num">${eur0(nu)}</b> aan Bitcoin.</li>
          <li>Maak de euro's over naar uw bankrekening.</li>
        </ol>
        ${knopBeurs()}
        <p class="mt-3 text-sm uitleg">Uw Bitcoin is nu <span class="num">${eur0(over)}</span> meer waard dan uw inleg. Uw inleg blijft gewoon staan. U krijgt hierover ook een e-mail.</p>`;
      return;
    }

    if (fase === 'klaar') {
      el.className = 'mx-5 sm:mx-7 mb-5 rounded-2xl border-2 border-up/50 bg-green-50 p-4 sm:p-5';
      el.innerHTML = `
        <p class="text-lg sm:text-xl font-bold text-up">✅ U kunt ${eur0(bedrag)} uithalen</p>
        <p class="mt-1.5 text-ink-300">Uw Bitcoin is nu <b class="num">${eur0(over)}</b> meer waard dan uw inleg. Na het verkopen blijft er nog <b class="num">${eur0(over - bedrag)}</b> speling over.</p>
        <p class="mt-2 text-ink-300"><b>Tip: wacht eventueel nog even.</b> Zolang de prijs stijgt, wordt het alleen maar meer. Wij houden de hoogste prijs bij.
          Zakt de prijs naar <b class="num">${eur0(verkoopKoers)}</b>, dan krijgt u het seintje <b>"nu verkopen"</b>.</p>
        <div class="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
          <div class="rounded-xl bg-white border border-line p-2"><p class="uitleg">Nu</p><p class="num font-bold">${eur0(koers)}</p></div>
          <div class="rounded-xl bg-white border border-line p-2"><p class="uitleg">Hoogste</p><p class="num font-bold">${eur0(piek)}</p></div>
          <div class="rounded-xl bg-white border border-up/40 p-2"><p class="uitleg">Verkopen bij</p><p class="num font-bold text-up">${eur0(verkoopKoers)}</p></div>
        </div>
        ${knopBeurs()}
        <p class="mt-3 text-sm uitleg">"Verkopen bij" ligt ${pct(daling)} onder de hoogste prijs, maar nooit lager dan <span class="num">${eur0(grensKoers)}</span> (${eur0(bedrag)} + ${eur0(marge)} marge).</p>
        ${knopAanpassen(bedrag)}`;
      return;
    }

    const voortgang = Math.max(0, Math.min(1, over / grens));
    el.className = 'mx-5 sm:mx-7 mb-5 rounded-2xl border border-line bg-ink-850 p-4 sm:p-5';
    el.innerHTML = `
      <div class="flex items-center justify-between gap-3">
        <p class="font-semibold text-ink-950">🔔 Seintje bij ${eur0(bedrag)} winst</p>
        <span class="num text-sm font-semibold text-ink-400 whitespace-nowrap">${over > 0 ? eur0(over) : '€ 0'} / ${eur0(grens)}</span>
      </div>
      <div class="mt-3 h-3 rounded-full bg-ink-700 overflow-hidden" role="progressbar" aria-valuemin="0" aria-valuemax="${grens}" aria-valuenow="${Math.max(0, Math.round(over))}">
        <div class="h-full rounded-full bg-up transition-all" style="width:${(voortgang * 100).toFixed(1)}%"></div>
      </div>
      <p class="mt-3 text-ink-300">${over < 0
        ? `Uw Bitcoin is nu <b class="num">${eur0(-over)}</b> minder waard dan uw inleg.`
        : `Uw Bitcoin is nu <b class="num">${eur0(over)}</b> meer waard dan uw inleg.`}
        Nog <b class="num">${eur0(grens - over)}</b> te gaan.</p>
      <p class="mt-1 text-sm uitleg">Het seintje komt bij ${eur0(bedrag)} + ${eur0(marge)} veiligheidsmarge, bij een prijs van ongeveer <span class="num">${eur0(grensKoers)}</span> per Bitcoin. Dan krijgt u ook een e-mail.</p>
      ${knopAanpassen(bedrag)}`;
  }

  // ---------------------------------------------------------------------------
  // Schuif: hoeveel zakgeld per keer (bewaard in het script, geldt ook voor de mail)
  // ---------------------------------------------------------------------------
  const uiInstel = { open: false, bedrag: UITHAAL_BEDRAG };

  function openUithaalInstel() {
    const st = uithaalStand();
    uiInstel.open = true;
    uiInstel.bedrag = st ? st.bedrag : UITHAAL_BEDRAG;
    const schuif = $('uiSchuif');
    schuif.min = UITHAAL_BEDRAG_MIN; schuif.max = UITHAAL_BEDRAG_MAX; schuif.step = UITHAAL_BEDRAG_STAP;
    schuif.value = uiInstel.bedrag;
    uithaalMelding('');
    $('uithaalInstel').classList.remove('hidden');
    renderUithaalInstel();
    schuif.focus();
  }

  function sluitUithaalInstel() {
    uiInstel.open = false;
    $('uithaalInstel').classList.add('hidden');
  }

  function zetUithaalBedrag(v) {
    const n = Math.round(Number(v) / UITHAAL_BEDRAG_STAP) * UITHAAL_BEDRAG_STAP;
    uiInstel.bedrag = Math.min(UITHAAL_BEDRAG_MAX, Math.max(UITHAAL_BEDRAG_MIN, n));
    $('uiSchuif').value = uiInstel.bedrag;
    renderUithaalInstel();
  }

  function renderUithaalInstel() {
    if (!uiInstel.open) return;
    const b = uiInstel.bedrag;
    const m = margeVoor(b);
    const o = state.data?.overzicht;
    const koers = (o && isNum(o.inleg) && isNum(o.aantalBtc) && o.aantalBtc > 0) ? (o.inleg + b + m) / o.aantalBtc : null;
    $('uiBedrag').textContent = eur0(b);
    $('uiSchuif').setAttribute('aria-valuetext', eur0(b));
    $('uiMin').disabled = b <= UITHAAL_BEDRAG_MIN;
    $('uiPlus').disabled = b >= UITHAAL_BEDRAG_MAX;
    $('uiUitleg').innerHTML = `Het seintje komt als uw Bitcoin <b class="num">${eur0(b + m)}</b> meer waard is dan uw inleg:
      <span class="num">${eur0(b)}</span> + <span class="num">${eur0(m)}</span> veiligheidsmarge.${isNum(koers) ? ` Dat is bij ongeveer <b class="num">${eur0(koers)}</b> per Bitcoin.` : ''}`;
  }

  function uithaalMelding(tekst, soort) {
    const m = $('uiMelding');
    m.textContent = tekst || '';
    m.className = 'mt-3 text-sm font-medium ' + (soort === 'fout' ? 'text-down' : 'text-up');
    m.classList.toggle('hidden', !tekst);
  }

  async function bewaarUithaalBedrag() {
    const { url, token } = getConfig();
    if (!url || !token) { uithaalMelding('Geen verbinding met het script.', 'fout'); return; }
    const b = uiInstel.bedrag;
    const knop = $('uiBewaar');
    knop.disabled = true;
    uithaalMelding('Bezig met bewaren…');
    try {
      const data = await fetchData(url, token, { actie: 'uithaal', bedrag: b });
      if (data?.overzicht?.uithaal?.bedrag !== b) { uithaalMelding('Bewaren lukte niet: het script kent deze instelling nog niet.', 'fout'); return; }
      state.bewaardOp = Date.now();
      bewaarStand(data);
      render(data);
      sluitUithaalInstel();
    } catch (e) {
      uithaalMelding('Bewaren lukte niet: ' + e.message, 'fout');
    } finally {
      knop.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Zakgeld-teller
  // ---------------------------------------------------------------------------
  function renderZakgeld() {
    const o = state.data?.overzicht;
    if (!o) return;
    // Voorkeur: echte euro-opnames naar de bank (werkt bij elke manier van verkopen).
    // Oudere versie van het script: terugvallen op uitgevoerde verkoopopdrachten.
    const opnames = Array.isArray(o.zakgeld);
    const verkopen = (opnames
      ? o.zakgeld.filter((x) => isNum(x.eur)).map((x) => ({ d: parseNL(x.datum), eur: x.eur }))
      : (state.data.afgehandeldeOrders || [])
        .filter((x) => isVerkoop(x.type) && isNum(x.nettoEur))
        .map((x) => ({ d: parseNL(x.datum), eur: x.nettoEur })))
      .sort((a, b) => (b.d?.getTime() || 0) - (a.d?.getTime() || 0));
    const jaar = new Date().getFullYear();
    const somVerkopen = verkopen.reduce((t, v) => t + v.eur, 0);
    const ditJaar = verkopen.filter((v) => v.d && v.d.getFullYear() === jaar).reduce((t, v) => t + v.eur, 0);
    const totaal = opnames ? somVerkopen : (isNum(o.opgenomenBank) ? o.opgenomenBank : somVerkopen);
    const eerder = opnames ? 0 : Math.max(0, totaal - somVerkopen);
    const opBitvavo = isNum(o.eurSaldoBitvavo) ? o.eurSaldoBitvavo : 0;
    setText('zgJaar', eur(ditJaar));
    setText('zgTotaal', eur(totaal));

    const rijen = verkopen.slice(0, 5).map((v) => `
      <div class="rij"><span class="text-ink-300">${v.d ? v.d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'}</span><span class="num font-semibold text-up">+${eur(v.eur)}</span></div>`).join('');
    const eerderRij = eerder > 0.005 ? `<div class="rij"><span class="text-ink-300">Eerder uitgehaald</span><span class="num font-semibold">${eur(eerder)}</span></div>` : '';
    const bitvavoRij = opBitvavo > 0.005
      ? `<div class="mt-3 rounded-xl bg-amber-50 border border-warn/30 px-3.5 py-3 text-sm text-amber-900">💡 Er staat nog <b class="num">${eur(opBitvavo)}</b> op uw rekening bij ${esc(beurs().naam)} (verkocht, nog niet naar de bank). Maak het over naar uw bank, dan telt het hier mee.</div>`
      : '';
    $('zgLijst').innerHTML = ((rijen || eerderRij)
      ? `<p class="font-semibold text-ink-950 mb-1">${opnames ? 'Naar de bank overgemaakt' : 'Keer voor keer'}</p>${rijen}${eerderRij}`
      : '<p class="uitleg">Nog niets uitgehaald.</p>') + bitvavoRij;
  }

  // ---------------------------------------------------------------------------
  // Verkochte Bitcoin (alle verkopen met tijdstip)
  // ---------------------------------------------------------------------------
  const VK_KORT = 5;
  let vkAlles = false;
  function renderVerkopen() {
    const o = state.data?.overzicht;
    const sec = $('verkopen');
    if (!o || !Array.isArray(o.verkopen)) { sec.classList.add('hidden'); return; }
    sec.classList.remove('hidden');
    const lijst = o.verkopen
      .map((v) => ({ ...v, d: parseNL(v.datum) }))
      .sort((a, b) => (b.d?.getTime() || 0) - (a.d?.getTime() || 0));
    const totBtc = lijst.reduce((t, v) => t + (v.btc || 0), 0);
    const totNetto = lijst.reduce((t, v) => t + (v.netto || 0), 0);
    $('vkSamenvatting').innerHTML = lijst.length
      ? `${lijst.length === 1 ? 'Eén keer' : `${lijst.length} keer`} verkocht, samen <b class="num">${fmtBtc.format(totBtc)} BTC</b>. Daarvoor ontvangen (na kosten): <b class="num text-up">${eur(totNetto)}</b>.`
      : 'Nog niets verkocht.';
    const tijd = (v) => {
      if (!v.d) return v.datum ? esc(v.datum) : '—';
      const m = /\d{1,2}:\d{2}(:\d{2})?$/.exec(v.datum || '');
      return v.d.toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) + (m ? ` om ${m[0]}` : '');
    };
    const zicht = vkAlles ? lijst : lijst.slice(0, VK_KORT);
    $('vkLijst').innerHTML = zicht.map((v) => `
      <div class="rounded-2xl border border-line p-4">
        <div class="flex items-start justify-between gap-3">
          <p class="font-semibold text-ink-950">${tijd(v)}</p>
          <p class="num font-bold text-up whitespace-nowrap">+${eur(v.netto)}</p>
        </div>
        <p class="mt-1 text-ink-300"><span class="num">${fmtBtc.format(v.btc || 0)}</span> BTC verkocht${isNum(v.koers) ? ` à <span class="num">${eur0(v.koers)}</span> per Bitcoin` : ''}.</p>
        <p class="mt-0.5 text-sm uitleg num">Opbrengst ${eur(v.bruto)}${v.kosten ? ` − kosten ${eur(v.kosten)}` : ''} = ${eur(v.netto)}</p>
      </div>`).join('');
    const btn = $('vkMeer');
    btn.classList.toggle('hidden', lijst.length <= VK_KORT);
    btn.textContent = vkAlles ? 'Toon minder' : `Toon alles (${lijst.length})`;
  }

  // ---------------------------------------------------------------------------
  // Bij welke prijs…? (quitte en de grens voor het zakgeld-seintje)
  // ---------------------------------------------------------------------------
  function renderGrenzen() {
    const box = $('koersGrenzen');
    const st = uithaalStand();
    const quitte = winstGrens();
    if (!st || !isNum(quitte)) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const tegel = (titel, grens, uitleg) => {
      const nodig = grens / st.koers - 1;
      const gehaald = st.koers >= grens;
      return `<div class="rounded-2xl border ${gehaald ? 'border-up/50 bg-green-50' : 'border-line bg-ink-850'} p-3.5">
        <p class="text-sm uitleg">${titel}</p>
        <p class="num text-xl font-bold mt-0.5">${eur0(grens)}</p>
        <p class="text-sm mt-0.5 ${gehaald ? 'text-up font-semibold' : 'text-ink-300'}">${gehaald
          ? '✓ Nu al bereikt'
          : `Nog <span class="num">${eur0(grens - st.koers)}</span> hoger (<span class="num">${pct(nodig)}</span>)`}</p>
        <p class="text-xs uitleg mt-1">${uitleg}</p>
      </div>`;
    };
    $('kgTegels').innerHTML =
      tegel('In de plus vanaf', quitte, 'Boven deze prijs is alles samen meer waard dan wat we erin stopten.') +
      tegel(`${eur0(st.bedrag)} uithalen vanaf`, st.grensKoers, `Boven deze prijs is de Bitcoin ${eur0(st.grens)} meer waard dan de inleg (${eur0(st.bedrag)} + ${eur0(st.grens - st.bedrag)} marge).`);
  }

  // ---------------------------------------------------------------------------
  // Totaal betaalde kosten
  // ---------------------------------------------------------------------------
  function renderKosten() {
    const k = state.data?.overzicht?.kosten;
    const toon = k && isNum(k.totaal);
    $('kostenRij').classList.toggle('hidden', !toon);
    if (toon) setText('kostenTotaal', eur(k.totaal));
  }

  // ---------------------------------------------------------------------------
  // Waarschuwing als de gegevens oud zijn
  // ---------------------------------------------------------------------------
  const STALE_MIN = 60;
  function renderStale() {
    const el = $('staleBar');
    // Zonder internet zegt de offline-balk al genoeg.
    if (!$('offlineBar').classList.contains('hidden')) { el.classList.add('hidden'); return; }
    const o = state.data?.overzicht;
    const t = parseNL(o?.laatstGesynchroniseerd);
    if (!t) { el.classList.add('hidden'); return; }
    const min = Math.round((Date.now() - t.getTime()) / 60000);
    if (min < STALE_MIN) { el.classList.add('hidden'); return; }
    const duur = min < 120 ? `${min} minuten` : min < 48 * 60 ? `${Math.round(min / 60)} uur` : `${Math.round(min / 1440)} dagen`;
    const fout = o.syncFout ? String(o.syncFout).replace(/[<>&"]/g, '') : '';
    el.innerHTML = `<p class="font-bold">⚠️ De gegevens zijn al ${duur} niet bijgewerkt</p>
      <p class="mt-1 text-sm">Laatst bijgewerkt: <span class="num">${String(o.laatstGesynchroniseerd).replace(/[<>&"]/g, '')}</span>. De bedragen kunnen daardoor verouderd zijn (de live prijs klopt wel). ${fout ? 'Melding van het script: ' + fout : 'Waarschijnlijk is het ophalen bij ' + esc(beurs().naam) + ' even gestopt.'}</p>`;
    el.classList.remove('hidden');
  }

  /**
   * "Hoe staat het ervoor?" met de live prijs, zodat het dezelfde bedragen toont als de kijkstand.
   * De stand uit het script geldt voor de koers van de laatste sync; het koersverschil sinds dan
   * telt mee op de bitcoin die we nog hebben.
   */
  function renderStatus() {
    const o = state.data?.overzicht;
    if (!o) return;
    const k = isNum(live.price) ? live.price : o.liveKoers;
    const delta = isNum(live.price) && isNum(o.liveKoers) && isNum(o.aantalBtc) ? o.aantalBtc * (live.price - o.liveKoers) : 0;
    const w = liveWinst();
    // Zelfde basis als het percentage in de sheet (B9/B10); anders de inleg.
    const basis = isNum(o.totaleWinstEur) && isNum(o.totaleWinstPct) && Math.abs(o.totaleWinstPct) > 1e-6
      ? o.totaleWinstEur / o.totaleWinstPct : o.inleg;
    const wPct = isNum(w) && isNum(basis) && basis > 0 ? w / basis : o.totaleWinstPct;
    const plus = isNum(w) && Math.round(w) > 0;
    const min = isNum(w) && Math.round(w) < 0;

    // Hoofdzin in gewone taal
    const zin = $('statusZin');
    zin.classList.remove('skeleton', 'text-up', 'text-down');
    if (plus) { zin.textContent = `We staan ${eur0(w)} in de plus`; zin.classList.add('text-up'); }
    else if (min) { zin.textContent = `We staan ${eur0(-w)} in de min`; zin.classList.add('text-down'); }
    else zin.textContent = isNum(w) ? 'We staan precies quitte' : 'Nog geen gegevens';
    $('statusSub').textContent = isNum(wPct)
      ? (wPct >= 0
        ? `Dat is ${pct(wPct)} meer dan we erin hebben gestopt.`
        : `Dat is ${pct(-wPct)} minder dan we erin hebben gestopt.`)
      : '';
    $('statusBand').className = 'px-5 sm:px-7 py-6 border-b border-line ' + (plus ? 'bg-green-50' : min ? 'bg-rose-50' : 'bg-ink-850');

    setText('inleg', eur(o.inleg));
    setText('totaleWaarde', eur(isNum(o.totaleWaarde) ? o.totaleWaarde + delta : o.totaleWaarde));
    setText('verschil', isNum(w) ? `${signed(w, eur)}` : '—', tone(w));
    setText('waardeBtc', eur(isNum(o.waardeBtc) ? o.waardeBtc + delta : o.waardeBtc));
    setText('opgenomenBank', eur(o.opgenomenBank));
    setText('aantalBtc', isNum(o.aantalBtc) ? fmtBtc.format(o.aantalBtc) + ' BTC' : '—');

    // Verdeling Trezor / beurs (alleen als het script trezorBtc meestuurt)
    const heeftTrezor = isNum(o.trezorBtc) && isNum(o.aantalBtc);
    $('verdeling').classList.toggle('hidden', !heeftTrezor);
    if (heeftTrezor) {
      const bv = Math.max(0, o.aantalBtc - o.trezorBtc);
      setText('trezorEur', isNum(k) ? eur(o.trezorBtc * k) : '—');
      setText('trezorBtc', fmtBtc.format(o.trezorBtc) + ' BTC');
      setText('bitvavoEur', isNum(k) ? eur(bv * k) : '—');
      setText('bitvavoBtc', fmtBtc.format(bv) + ' BTC');
    }
  }

  function render(data) {
    state.data = data;
    const o = data.overzicht;
    document.querySelectorAll('[data-beurs]').forEach((el) => {
      const n = beurs().naam;
      el.textContent = el.dataset.beurs === 'hoofd' ? n.charAt(0).toUpperCase() + n.slice(1) : n;
    });

    renderStatus();
    renderUithaal();
    renderZakgeld();
    renderVerkopen();
    renderGrenzen();
    renderKosten();
    renderStale();
    renderKijk();
    setText('startDatum', o.startDatum || '—');


    // Prijs
    if (!live.price) setText('liveKoers', eur(o.liveKoers));
    const top = o.afstandTopPct;
    $('topTekst').textContent = !isNum(o.highWaterMark) ? ''
      : isNum(top) && top >= -0.001 ? 'Dat is de hoogste prijs sinds we meten.'
      : `De hoogste prijs sinds we meten was ${eur0(o.highWaterMark)}. Nu is het ${pct(Math.abs(top))} lager.`;

    const vt = $('versionTag');
    vt.textContent = o.versie ? `Wat is er nieuw? (${o.versie})` : '';
    vt.classList.toggle('hidden', !o.versie);
    $('footerSync').textContent = o.laatstGesynchroniseerd || '';

    renderChart();
    // "Alles" geladen voordat de startdatum bekend was? Dan opnieuw ophalen vanaf de start.
    if (live.range === 'alles' && live.started && startMs() !== live.allesStart) loadPriceChart();
    else if (live.candles.length) drawPrice(false);
    if (kijk.open) { if (startMs() !== kjg.start) laadKijkGrafiek(true); else tekenKijkGrafiek(false); }
  }

  const isVerkoop = (type) => /^verk|sell/i.test(String(type || ''));


  // ---------------------------------------------------------------------------
  // Grafieken
  // ---------------------------------------------------------------------------
  /** Lettergrootte voor grafieken: groeit mee met de schermbreedte. */
  function chartFs() {
    const w = window.innerWidth;
    const basis = w >= 2200 ? 17 : w >= 1536 ? 15 : 13;
    const schaal = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--schaal')) || 1;
    return Math.round(basis * schaal);
  }
  const hasChart = typeof window.Chart !== 'undefined';

  // Kleuren uit de CSS-variabelen (index.html), zodat de grafieken de donkere modus volgen.
  // kl('up') -> 'rgb(21 128 61)', kl('up', .14) -> 'rgb(21 128 61 / 0.14)'
  const kleurCache = {};
  function kl(naam, alfa) {
    if (!kleurCache[naam]) kleurCache[naam] = getComputedStyle(document.documentElement).getPropertyValue('--' + naam).trim() || '0 0 0';
    return alfa == null ? `rgb(${kleurCache[naam]})` : `rgb(${kleurCache[naam]} / ${alfa})`;
  }
  function grafiekDefaults() {
    if (!hasChart) return;
    Chart.defaults.color = kl('ink-400');
    Chart.defaults.borderColor = kl('line');
  }
  if (hasChart) {
    Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
    Chart.defaults.font.size = chartFs();
    grafiekDefaults();
  }

  function seriesInRange() {
    const rows = (state.data?.historie || [])
      .map((r) => ({ ...r, _d: parseNL(r.datum) }))
      .filter((r) => r._d)
      .sort((a, b) => a._d - b._d);
    if (!state.range || !rows.length) return rows;
    const end = rows[rows.length - 1]._d.getTime();
    const start = end - state.range * 86400000;
    return rows.filter((r) => r._d.getTime() >= start);
  }

  function gradient(ctx, area, naam) {
    const g = ctx.createLinearGradient(0, area.top, 0, area.bottom);
    g.addColorStop(0, kl(naam, 0.2));
    g.addColorStop(1, kl(naam, 0));
    return g;
  }

  function renderChart() {
    document.querySelectorAll('.range-btn').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.range) === state.range)));
    const winstModus = state.gmode === 'winst';
    document.querySelectorAll('.gmode-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.gmode === state.gmode)));
    $('legendaWinst').classList.toggle('hidden', !winstModus);
    $('legendaWaarde').classList.toggle('hidden', winstModus);

    const rows = seriesInRange();
    $('chartEmpty').classList.toggle('hidden', rows.length > 0);
    const labels = rows.map((r) => shortDate(r._d));
    const pr = rows.length <= 10 ? (rows.length <= 2 ? 6 : 4) : 0;
    const weinig = rows.length > 0 && rows.length < 3;
    const hint = $('chartHint');
    hint.classList.toggle('hidden', !weinig);
    if (weinig) {
      const alle = (state.data?.historie || []).length;
      hint.textContent = alle < 3
        ? `Er zijn nog maar ${alle} ${alle === 1 ? 'dag' : 'dagen'} bekend. Elke dag komt er één bij; na een paar dagen ziet u hier een lijn.`
        : 'In deze periode zijn te weinig dagen bekend. Kies "Alles".';
    }

    const datasets = winstModus ? [
      {
        label: 'Winst', data: rows.map((r) => r.winstEur),
        borderColor: kl('up'), borderWidth: 3, tension: 0.3, pointRadius: pr, pointHoverRadius: 6,
        segment: { borderColor: (c) => (c.p0.parsed.y < 0 && c.p1.parsed.y < 0 ? kl('down') : kl('up')) },
        pointBackgroundColor: rows.map((r) => (isNum(r.winstEur) && r.winstEur < 0 ? kl('down') : kl('up'))),
        pointBorderColor: rows.map((r) => (isNum(r.winstEur) && r.winstEur < 0 ? kl('down') : kl('up'))),
        fill: { target: { value: 0 }, above: kl('up', 0.14), below: kl('down', 0.14) },
      },
      {
        label: 'Nul', data: rows.map(() => 0),
        borderColor: kl('ink-950'), borderWidth: 1.5, borderDash: [6, 6], pointRadius: 0, pointHoverRadius: 0, fill: false,
      },
    ] : [
      {
        label: 'Waarde', data: rows.map((r) => r.totaleWaarde),
        borderColor: kl('up'), borderWidth: 3, tension: 0.3, pointRadius: pr, pointHoverRadius: 6, fill: true,
        pointBackgroundColor: kl('up'),
        backgroundColor: (c) => (c.chart.chartArea ? gradient(c.chart.ctx, c.chart.chartArea, 'up') : 'transparent'),
      },
      {
        label: 'Ingelegd', data: rows.map((r) => (isNum(r.totaleWaarde) && isNum(r.winstEur) ? r.totaleWaarde - r.winstEur : null)),
        borderColor: kl('ink-950'), borderWidth: 2, borderDash: [6, 6], tension: 0, pointRadius: 0, pointHoverRadius: 4, fill: false,
      },
    ];

    const config = {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 400 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: kl('wit'), borderColor: kl('ink-700'), borderWidth: 1, padding: 14, cornerRadius: 12,
            titleColor: kl('ink-950'), bodyColor: kl('ink-950'), titleFont: { weight: '600', size: chartFs() + 1 }, bodyFont: { size: chartFs() + 1 },
            displayColors: false,
            filter: (item) => !(winstModus && item.datasetIndex === 1),
            callbacks: {
              title: (items) => { const r = rows[items[0].dataIndex]; return r ? r.datum : ''; },
              label: (item) => (winstModus
                ? (item.datasetIndex === 0 ? `${item.parsed.y >= 0 ? 'In de plus' : 'In de min'}: ${eur(Math.abs(item.parsed.y))}` : null)
                : (item.datasetIndex === 0 ? `Waard: ${eur(item.parsed.y)}` : `Ingelegd: ${eur(item.parsed.y)}`)),
              afterBody: (items) => { const r = rows[items[0].dataIndex]; return !winstModus && r && isNum(r.winstEur) ? `Verschil: ${signed(r.winstEur, eur)}` : ''; },
            },
          },
        },
        scales: {
          x: { offset: weinig, grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 5, padding: 8 } },
          y: { position: 'left', grid: { color: kl('ink-800') }, border: { display: false }, ticks: { callback: (v) => eur0(v), maxTicksLimit: 5, padding: 8 } },
        },
      },
    };

    if (state.chart) state.chart.destroy();
    if (!hasChart) { $('chartEmpty').textContent = 'De grafiek kon niet laden.'; $('chartEmpty').classList.remove('hidden'); return; }
    state.chart = new Chart($('mainChart'), config);
  }

  // ---------------------------------------------------------------------------
  // Live koersgrafiek (openbare marktdata van Bitvavo, geen persoonlijke gegevens)
  // ---------------------------------------------------------------------------
  const BITVAVO = 'https://api.bitvavo.com/v2';
  const PRANGES = {
    dag: { interval: '15m', limit: 96, tekst: 'de afgelopen 24 uur' },
    week: { interval: '2h', limit: 84, tekst: 'de afgelopen week' },
    maand: { interval: '8h', limit: 93, tekst: 'de afgelopen maand' },
    jaar: { interval: '1d', limit: 365, tekst: 'het afgelopen jaar' },
    alles: { interval: '1d', limit: 1440, tekst: 'de hele periode' }, // vanaf de startdatum (max. ~4 jaar)
  };
  /** Startdatum van de belegging (Overzicht!B2) als tijdstip, of null. */
  const startMs = () => parseNL(state.data?.overzicht?.startDatum)?.getTime() || null;
  function periodeTekst() {
    if (live.range !== 'alles') return PRANGES[live.range].tekst;
    const s = startMs();
    return s ? `de periode sinds de start (${new Date(s).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })})` : PRANGES.alles.tekst;
  }
  const live = { be: null, marks: [], range: PRANGES[store.get('btcdash.prange')] ? store.get('btcdash.prange') : 'dag', candles: [], chart: null, timer: null, ticks: 0, price: null, started: false };

  async function fetchJson(url) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  async function loadPriceChart() {
    const r = PRANGES[live.range];
    document.querySelectorAll('.prange-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.prange === live.range)));
    try {
      const s = live.range === 'alles' ? startMs() : null;
      live.allesStart = s;
      const d = await fetchJson(`${BITVAVO}/BTC-EUR/candles?interval=${r.interval}&limit=${r.limit}${s ? `&start=${s - 86400000}` : ''}`);
      live.candles = (Array.isArray(d) ? d : [])
        .map((c) => ({ t: Number(c[0]), p: parseFloat(c[4]) }))
        .filter((x) => Number.isFinite(x.t) && Number.isFinite(x.p))
        .sort((a, b) => a.t - b.t);
      if (live.candles.length) bewaarJson(LS_GRAFIEK, { range: live.range, allesStart: s, candles: live.candles });
      if (live.price && live.candles.length) live.candles[live.candles.length - 1].p = live.price;
      $('priceEmpty').classList.add('hidden');
      drawPrice(false);
    } catch {
      // Geen internet? Dan de laatst bewaarde grafiek van dezelfde periode tonen.
      const g = leesJson(LS_GRAFIEK);
      if (g && g.range === live.range && Array.isArray(g.candles) && g.candles.length) {
        live.candles = g.candles;
        $('priceEmpty').classList.add('hidden');
        drawPrice(false);
      } else {
        $('priceEmpty').classList.remove('hidden');
        $('pChange').textContent = '';
      }
    }
  }

  /** Verwerkt een nieuwe koers (uit de WebSocket of uit de REST-terugval). */
  function zetKoers(p, open24) {
    live.price = p;
    live.at = Date.now();
    if (isNum(open24) && open24 > 0) live.open24 = open24;
    if (live.at - (live.bewaard || 0) > 30000) { live.bewaard = live.at; bewaarJson(LS_KOERS, { price: p, open24: live.open24, at: live.at }); }
    setText('liveKoers', eur(p));
    renderStatus();
    renderUithaal();
    renderGrenzen();
    renderStale();
    $('liveDot').className = 'w-2 h-2 rounded-full bg-up animate-pulse';
    $('liveTime').textContent = 'live · ' + new Date().toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
    if (live.candles.length) {
      live.candles[live.candles.length - 1].p = p;
      // Grafiek hooguit eens per 5 seconden bijwerken
      if (Date.now() - (live.drawnAt || 0) > 5000) { live.drawnAt = Date.now(); drawPrice(true); }
    }
    kijkGrafiekKoers(p);
    renderKijk();
  }

  // Terugval als de WebSocket niet werkt: elke 30 seconden de koers opvragen.
  async function tickPrice() {
    if (document.hidden || wsVers()) return;
    try {
      const d = await fetchJson(`${BITVAVO}/ticker/24h?market=BTC-EUR`);
      const p = parseFloat(d.last);
      if (!Number.isFinite(p)) return;
      zetKoers(p, parseFloat(d.open));
    } catch {
      $('liveDot').className = 'w-2 h-2 rounded-full bg-ink-500';
      renderKijk();
    }
  }

  // ---------------------------------------------------------------------------
  // Live koers via de openbare WebSocket van Bitvavo (geen sleutel nodig).
  // Kanaal ticker24h: laatste prijs + openingsprijs van 24 uur geleden, ongeveer elke paar seconden.
  // ---------------------------------------------------------------------------
  const WS_URL = 'wss://ws.bitvavo.com/v2/';
  const ws = { sock: null, last: 0, retry: 0, timer: null };
  const wsVers = () => Date.now() - ws.last < 45000;

  function wsStart() {
    if (!('WebSocket' in window) || document.hidden) return;
    if (ws.sock && ws.sock.readyState <= 1) return; // CONNECTING of OPEN
    clearTimeout(ws.timer);
    let s;
    try { s = new WebSocket(WS_URL); } catch { wsOpnieuw(); return; }
    ws.sock = s;
    ws.opened = Date.now();
    s.onopen = () => {
      s.send(JSON.stringify({ action: 'subscribe', channels: [{ name: 'ticker24h', markets: ['BTC-EUR'] }] }));
    };
    s.onmessage = (m) => {
      let d;
      try { d = JSON.parse(m.data); } catch { return; }
      if (d.event !== 'ticker24h' || !Array.isArray(d.data)) return;
      const t = d.data.find((x) => x && x.market === 'BTC-EUR');
      const p = parseFloat(t?.last);
      if (!Number.isFinite(p)) return;
      ws.last = Date.now();
      ws.retry = 0;
      zetKoers(p, parseFloat(t.open));
    };
    s.onclose = () => { if (ws.sock === s) { ws.sock = null; wsOpnieuw(); } };
    s.onerror = () => { try { s.close(); } catch { /* noop */ } };
  }

  function wsOpnieuw() {
    clearTimeout(ws.timer);
    if (document.hidden) return;
    const wacht = Math.min(60000, 2000 * 2 ** ws.retry);
    ws.retry = Math.min(ws.retry + 1, 6);
    ws.timer = setTimeout(wsStart, wacht);
  }

  function wsStop() {
    clearTimeout(ws.timer);
    const s = ws.sock;
    ws.sock = null;
    if (s) { try { s.close(); } catch { /* noop */ } }
  }

  /** Verbinding open maar al lang stil? Dan opnieuw verbinden. */
  function wsWaakhond() {
    const s = ws.sock;
    if (!s || s.readyState !== 1) { if (!s) wsStart(); return; }
    if (Date.now() - Math.max(ws.last, ws.opened || 0) > 90000) { try { s.close(); } catch { /* noop */ } }
  }

  // ---------------------------------------------------------------------------
  // Scherm aan laten (Screen Wake Lock API)
  // ---------------------------------------------------------------------------
  const LS_SCHERM = 'btcdash.schermAan';
  const scherm = { lock: null, kan: 'wakeLock' in navigator };

  const schermGewenst = () => scherm.kan && !document.hidden && (store.get(LS_SCHERM) === '1' || kijk.open);

  async function schermBijwerken() {
    if (schermGewenst()) {
      if (!scherm.lock) {
        try {
          scherm.lock = await navigator.wakeLock.request('screen');
          scherm.lock.addEventListener('release', () => { scherm.lock = null; schermKnoppen(); });
        } catch { scherm.lock = null; }
      }
    } else if (scherm.lock) {
      try { await scherm.lock.release(); } catch { /* noop */ }
      scherm.lock = null;
    }
    schermKnoppen();
  }

  function schermKnoppen() {
    const aan = store.get(LS_SCHERM) === '1';
    document.querySelectorAll('.scherm-btn').forEach((b) => {
      b.classList.toggle('hidden', !scherm.kan);
      b.setAttribute('aria-pressed', String(aan));
      b.textContent = aan ? '☀️ Scherm blijft aan (uitzetten)' : '☀️ Scherm aan laten';
    });
    $('kjScherm').classList.toggle('hidden', !scherm.lock);
  }

  function toggleScherm() {
    if (store.get(LS_SCHERM) === '1') store.del(LS_SCHERM); else store.set(LS_SCHERM, '1');
    schermBijwerken();
  }

  // ---------------------------------------------------------------------------
  // Kijkstand: alleen de prijs en de stand, heel groot
  // ---------------------------------------------------------------------------
  const LS_KIJK = 'btcdash.kijkstand';
  const kijk = { open: false, timer: null };

  /** Winst/verlies met de live prijs: de stand uit het script plus het koersverschil sinds die stand. */
  function liveWinst() {
    const o = state.data?.overzicht;
    if (!o || !isNum(o.totaleWinstEur)) return null;
    if (isNum(live.price) && isNum(o.aantalBtc) && isNum(o.liveKoers)) return o.totaleWinstEur + o.aantalBtc * (live.price - o.liveKoers);
    return o.totaleWinstEur;
  }

  function renderKijk() {
    if (!kijk.open) return;
    const nu = new Date();
    $('kjKlok').textContent = nu.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });

    const o = state.data?.overzicht;
    const p = isNum(live.price) ? live.price : o?.liveKoers;
    $('kjKoers').textContent = eur0(p);

    const v = $('kjVerschil');
    if (isNum(live.price) && isNum(live.open24)) {
      const diff = live.price - live.open24;
      v.textContent = Math.round(diff) === 0 ? 'Even duur als gisteren deze tijd'
        : `${diff > 0 ? '▲' : '▼'} ${eur0(Math.abs(diff))} ${diff > 0 ? 'duurder' : 'goedkoper'} dan gisteren`;
      v.className = 'num text-xl sm:text-3xl lg:text-2xl font-semibold mt-3 ' + (Math.round(diff) === 0 ? 'text-ink-400' : diff > 0 ? 'text-up' : 'text-down');
    } else v.textContent = '';

    const w = liveWinst();
    const zin = $('kjZin');
    if (isNum(w) && Math.round(w) > 0) { zin.textContent = `We staan ${eur0(w)} in de\u00a0plus`; zin.className = 'text-[clamp(1.8rem,5.5vw,4.5rem)] font-bold leading-tight text-up'; }
    else if (isNum(w) && Math.round(w) < 0) { zin.textContent = `We staan ${eur0(-w)} in de\u00a0min`; zin.className = 'text-[clamp(1.8rem,5.5vw,4.5rem)] font-bold leading-tight text-down'; }
    else { zin.textContent = isNum(w) ? 'We staan precies quitte' : 'Nog geen gegevens'; zin.className = 'text-[clamp(1.8rem,5.5vw,4.5rem)] font-bold leading-tight'; }
    $('kjStand').className = 'rounded-3xl px-6 sm:px-10 py-4 sm:py-6 ' + (isNum(w) && Math.round(w) > 0 ? 'bg-green-50' : isNum(w) && Math.round(w) < 0 ? 'bg-rose-50' : 'bg-ink-850');
    // Uitleg onder de stand. "Al op de bank" verklaart waarom we in de plus kunnen staan terwijl
    // de Bitcoin zelf nog onder de inleg zit (dat laat het seintje zien).
    const opBank = isNum(o?.opgenomenBank) && o.opgenomenBank >= 0.5 ? o.opgenomenBank : 0;
    $('kjSub').innerHTML = isNum(o?.inleg) && isNum(w) && o.inleg > 0
      ? `<span class="whitespace-nowrap">Ingelegd <span class="num">${eur0(o.inleg)}</span></span> · <span class="whitespace-nowrap">nu <span class="num">${eur0(o.inleg + w)}</span> waard</span>`
        + (opBank ? `<span class="block">waarvan <span class="num">${eur0(opBank)}</span> al op de bank</span>` : '')
      : '';

    renderKijkSeintje();

    const sec = live.at ? Math.round((Date.now() - live.at) / 1000) : null;
    const t = $('kjTijd');
    const dot = $('kjDot');
    if (sec === null) { t.textContent = 'Prijs wordt opgehaald…'; dot.className = 'w-3 h-3 rounded-full bg-ink-500'; }
    else if (sec < 120) {
      t.textContent = sec < 10 ? 'Prijs is net bijgewerkt' : `Prijs bijgewerkt ${sec} seconden geleden`;
      dot.className = 'w-3 h-3 rounded-full bg-up animate-pulse';
    } else {
      const tijd = new Date(live.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
      t.textContent = `Geen verbinding. Laatste prijs van ${tijd} uur.`;
      dot.className = 'w-3 h-3 rounded-full bg-warn';
    }
  }

  /**
   * Seintje bij € 200 in de kijkstand.
   * Onderweg: alleen de korte zin (hoeveel de Bitcoin boven/onder de inleg staat en hoeveel er nog moet).
   * Klaar of nu verkopen: een opvallende melding bovenaan met een knop naar Bitvavo.
   * Dezelfde fasen als renderUithaal() en de e-mail.
   */
  let kjSeintjeHtml = '';
  let kjAlertHtml = '';
  function renderKijkSeintje() {
    const vak = $('kjSeintje');
    const balk = $('kjAlert');
    const st = uithaalStand();
    const fase = st ? st.fase : null;

    // Onderweg: alleen de zin
    let html = '';
    if (st && fase === 'wacht') {
      const { grens, over } = st;
      html = `<p class="text-lg sm:text-2xl lg:text-xl text-ink-300 leading-snug">${over < 0
        ? `Uw Bitcoin is nu <b class="num text-ink-950">${eur0(-over)}</b> minder waard dan uw inleg.`
        : `Uw Bitcoin is nu <b class="num text-ink-950">${eur0(over)}</b> meer waard dan uw inleg.`}
        Nog <b class="num text-ink-950">${eur0(grens - over)}</b> te gaan.</p>`;
    }
    vak.classList.toggle('hidden', !html);
    if (html !== kjSeintjeHtml) {
      kjSeintjeHtml = html;
      vak.className = (html ? '' : 'hidden ') + 'w-full max-w-[38rem] self-center lg:max-w-none lg:self-stretch rounded-3xl border-2 border-line bg-ink-850 text-left px-5 sm:px-7 py-4 sm:py-5';
      vak.innerHTML = html;
    }

    // Klaar of nu verkopen: melding bovenaan
    let alert = '';
    let cls = '';
    if (st && (fase === 'klaar' || fase === 'verkoop')) {
      const { bedrag: gekozen, over, verkoopKoers } = st;
      const nu = fase === 'verkoop';
      const bedrag = nu ? (over >= gekozen ? gekozen : Math.max(0, Math.floor(over / 10) * 10)) : gekozen;
      cls = nu ? 'border-4 border-up bg-green-50' : 'border-2 border-up/60 bg-green-50';
      alert = `
        <div class="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
          <div class="flex-1 min-w-0">
            <p class="text-[clamp(1.6rem,4.2vw,3rem)] lg:text-[clamp(1.6rem,2.8vw,2.75rem)] font-bold leading-tight text-up">${nu
              ? `💶 Nu verkopen: haal ${eur0(bedrag)} uit`
              : `✅ U kunt ${eur0(bedrag)} uithalen`}</p>
            <p class="text-lg sm:text-2xl lg:text-xl text-ink-300 mt-1.5 leading-snug">${nu
              ? `De prijs zakt van de hoogste stand. Verkoop voor <b class="num text-ink-950">${eur0(bedrag)}</b> aan Bitcoin en zet het op de bank.`
              : `Uw Bitcoin is <b class="num text-ink-950">${eur0(over)}</b> meer waard dan uw inleg. Verkoop voor <b class="num text-ink-950">${eur0(bedrag)}</b> bij ${esc(beurs().naam)}, of wacht op het seintje “nu verkopen” bij <b class="num text-ink-950">${eur0(verkoopKoers)}</b>.`}</p>
          </div>
          ${!beurs().website ? '' : `<a href="${esc(beurs().website)}" target="_blank" rel="noopener noreferrer"
            class="shrink-0 inline-flex items-center justify-center gap-2 min-h-[60px] px-7 rounded-2xl bg-up text-white text-xl sm:text-2xl font-bold hover:opacity-90 focus:outline-none focus-visible:ring-4 focus-visible:ring-up/40">Naar ${esc(beurs().naam)} ↗</a>`}
        </div>`;
    }
    balk.classList.toggle('hidden', !alert);
    $('kijkstand').classList.toggle('met-alert', !!alert);
    if (alert !== kjAlertHtml) {
      kjAlertHtml = alert;
      balk.className = (alert ? '' : 'hidden ') + 'mx-4 sm:mx-8 mt-4 sm:mt-5 rounded-3xl px-5 sm:px-8 py-4 sm:py-5 ' + cls;
      balk.innerHTML = alert;
    }
  }

  // ---------------------------------------------------------------------------
  // Kijkstand-grafiek: de prijs sinds de start, stippen op de aankopen en een
  // kloppende stip op de prijs van nu (bijgewerkt met de live koers).
  // ---------------------------------------------------------------------------
  const LS_KJ_GRAFIEK = 'btcdash.laatsteKijkGrafiek'; // { start, candles }
  const kjg = { chart: null, candles: [], marks: [], start: undefined, geladen: 0, laden: false, getekend: 0 };

  /** Fijnere stappen bij een korte periode, zodat de lijn er niet hoekig uitziet. */
  function kjInterval(dagen) {
    if (dagen <= 3) return { interval: '15m', ms: 900000 };
    if (dagen <= 14) return { interval: '1h', ms: 3600000 };
    if (dagen <= 90) return { interval: '4h', ms: 14400000 };
    return { interval: '1d', ms: 86400000 };
  }

  async function laadKijkGrafiek(forceer) {
    if (!kijk.open || kjg.laden) return;
    const s = startMs();
    const verouderd = Date.now() - kjg.geladen > 5 * 60000 || s !== kjg.start;
    if (!forceer && kjg.candles.length && !verouderd) return;
    kjg.laden = true;
    const van = s || Date.now() - 30 * 86400000;
    const dagen = Math.max(1, (Date.now() - van) / 86400000);
    const { interval, ms } = kjInterval(dagen);
    const marge = Math.max(2 * ms, (Date.now() - van) * 0.04); // iets vóór de start, zodat de eerste stip niet op de rand staat
    try {
      const d = await fetchJson(`${BITVAVO}/BTC-EUR/candles?interval=${interval}&limit=1440&start=${Math.round(van - marge)}`);
      const c = (Array.isArray(d) ? d : [])
        .map((x) => ({ t: Number(x[0]), p: parseFloat(x[4]) }))
        .filter((x) => Number.isFinite(x.t) && Number.isFinite(x.p))
        .sort((a, b) => a.t - b.t);
      if (!c.length) throw new Error('leeg');
      kjg.candles = c; kjg.start = s; kjg.geladen = Date.now();
      bewaarJson(LS_KJ_GRAFIEK, { start: s, candles: c });
    } catch {
      // Geen internet: de laatst bewaarde grafiek tonen (als die er is).
      const g = leesJson(LS_KJ_GRAFIEK);
      if (!kjg.candles.length && g && Array.isArray(g.candles) && g.candles.length) { kjg.candles = g.candles; kjg.start = g.start; }
      kjg.geladen = Date.now() - 4 * 60000; // over een minuut opnieuw proberen
    } finally { kjg.laden = false; }
    tekenKijkGrafiek(false);
  }

  /** Aankopen/verkopen (zoals in de gewone koersgrafiek) plus de start, als die nog geen eigen stip heeft. */
  function kijkMarks(c) {
    const marks = orderMarks(c);
    const s = startMs();
    if (s && c.length && s >= c[0].t && s <= c[c.length - 1].t) {
      const dag = 86400000;
      const heeftAankoop = transacties().some((x) => {
        const d = parseNL(x.datum);
        return d && !x.sell && Math.abs(d.getTime() - s) < dag;
      });
      if (!heeftAankoop) {
        let idx = 0;
        for (let k = 0; k < c.length; k++) if (c[k].t <= s) idx = k;
        const dd = new Date(s);
        const datum = `${String(dd.getDate()).padStart(2, '0')}-${String(dd.getMonth() + 1).padStart(2, '0')}-${dd.getFullYear()}`;
        if (!marks[idx]) marks[idx] = { start: true, koers: c[idx].p, datum };
      }
    }
    return marks;
  }

  function kijkDatum(t, kort) {
    const d = new Date(t);
    const span = kjg.candles.length ? kjg.candles[kjg.candles.length - 1].t - kjg.candles[0].t : 0;
    if (span <= 3 * 86400000) return d.toLocaleString('nl-NL', kort ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (span > 300 * 86400000) return d.toLocaleDateString('nl-NL', kort ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' });
    return d.toLocaleDateString('nl-NL', kort ? { day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric', month: 'long' });
  }

  /** Tekent de labels bij de stippen en zet de kloppende stip op het laatste punt. */
  const kijkPlugin = {
    id: 'kijk',
    afterDatasetsDraw(chart) {
      const { ctx, chartArea: a } = chart;
      const pts = chart.getDatasetMeta(0).data;
      const fs = Math.round(chartFs() * 1.15);
      const h = fs + 10;
      ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`;
      /** Vak voor een label bij punt (x, y), boven of onder de stip, binnen de grafiek. */
      const vak = (x, y, tekst, boven) => {
        const w = ctx.measureText(tekst).width + 14;
        const lx = Math.min(Math.max(x - w / 2, a.left), a.right - w);
        let ly = boven ? y - h - 14 : y + 14;
        if (ly < a.top) ly = y + 14;
        if (ly + h > a.bottom) ly = y - h - 14;
        return { x: lx, y: ly, w, h, tekst };
      };
      const botst = (p, q) => p.x < q.x + q.w + 6 && q.x < p.x + p.w + 6 && p.y < q.y + q.h + 4 && q.y < p.y + p.h + 4;
      const pil = (r, kleur) => {
        ctx.save();
        ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`;
        ctx.fillStyle = kl('wit', 0.94); ctx.strokeStyle = kleur; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 7); ctx.fill(); ctx.stroke();
        ctx.fillStyle = kleur; ctx.textBaseline = 'middle'; ctx.fillText(r.tekst, r.x + 7, r.y + r.h / 2 + 1);
        ctx.restore();
      };
      const bezet = [];
      // Eerst het label "Nu" bij het laatste punt: dat gaat altijd voor.
      const laatste = pts[pts.length - 1];
      const nu = $('kjNu');
      const nuOk = laatste && Number.isFinite(laatste.x) && Number.isFinite(laatste.y);
      if (nuOk) bezet.push(vak(laatste.x, laatste.y, 'Nu', true));
      // Labels bij de stippen (alleen als er weinig zijn), boven of onder de stip, nooit over een ander label.
      const metLabel = kjg.marks.map((m, i) => (m ? i : -1)).filter((i) => i >= 0);
      if (metLabel.length && metLabel.length <= 5 && a.right - a.left >= 420) {
        metLabel.forEach((i) => {
          const m = kjg.marks[i], pt = pts[i];
          if (!pt) return;
          const d = parseNL(m.datum);
          const datum = (d || new Date(kjg.candles[i].t)).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
          const tekst = `${m.sell ? 'Verkocht' : m.start ? 'Gestart' : 'Gekocht'} ${datum}`;
          const r = [vak(pt.x, pt.y, tekst, false), vak(pt.x, pt.y, tekst, true)].find((v) => !bezet.some((b) => botst(v, b)));
          if (!r) return;
          bezet.push(r);
          pil(r, m.sell ? kl('warn') : kl('up'));
        });
      }
      // Kloppende stip op de prijs van nu (een HTML-element boven de grafiek)
      if (nuOk) {
        nu.style.left = laatste.x + 'px';
        nu.style.top = laatste.y + 'px';
        nu.classList.remove('hidden');
        pil(bezet[0], kl('ink-950'));
      } else nu.classList.add('hidden');
    },
  };

  function tekenKijkGrafiek(alleenData) {
    if (!kijk.open || !hasChart) return;
    const c = kjg.candles;
    $('kjGrafiekLeeg').classList.toggle('hidden', c.length > 0);
    if (!c.length) { $('kjNu').classList.add('hidden'); return; }
    const first = c[0].p, last = c[c.length - 1].p;
    const omhoog = last >= first;
    const kleur = omhoog ? kl('up') : kl('down');
    const s = startMs();
    $('kjGrafiekTitel').textContent = s ? 'De prijs sinds de start' : 'De prijs van de afgelopen maand';
    $('kjGrafiekSub').textContent = s
      ? `Gestart op ${new Date(s).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })} · sindsdien ${omhoog ? 'gestegen' : 'gedaald'} met ${pct(Math.abs(first ? (last - first) / first : 0))}`
      : '';
    ['kjNuRing', 'kjNuStip'].forEach((id) => { const el = $(id); el.classList.toggle('bg-up', omhoog); el.classList.toggle('bg-down', !omhoog); });

    if (alleenData && kjg.chart) {
      const ds = kjg.chart.data.datasets[0];
      ds.data = c.map((x) => x.p);
      ds.borderColor = kleur;
      kjg.chart.update('none');
      return;
    }
    kjg.marks = kijkMarks(c);
    $('kjLegVerkocht').classList.toggle('hidden', !kjg.marks.some((m) => m && m.sell));
    if (kjg.chart) kjg.chart.destroy();
    const marks = kjg.marks;
    const fs = Math.round(chartFs() * 1.15);
    kjg.chart = new Chart($('kjChart'), {
      type: 'line',
      data: {
        labels: c.map((x) => x.t),
        datasets: [
          {
            data: c.map((x) => x.p), borderColor: kleur, borderWidth: 3.5, tension: 0.25, pointRadius: 0, pointHoverRadius: 6, order: 2,
            fill: 'start',
            backgroundColor: (cx) => {
              const a = cx.chart.chartArea;
              if (!a) return kl(omhoog ? 'up' : 'down', 0.1);
              const g = cx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
              g.addColorStop(0, kl(omhoog ? 'up' : 'down', 0.18));
              g.addColorStop(1, kl(omhoog ? 'up' : 'down', 0));
              return g;
            },
          },
          {
            data: marks.map((m) => (m ? m.koers : null)), showLine: false, order: 1,
            pointRadius: marks.map((m) => (m ? 10 : 0)), pointHoverRadius: marks.map((m) => (m ? 12 : 0)),
            pointBackgroundColor: marks.map((m) => (m && m.sell ? kl('warn') : kl('up'))),
            pointBorderColor: kl('wit'), pointBorderWidth: 3,
          },
        ],
      },
      plugins: [kijkPlugin],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        layout: { padding: { top: 8, right: 4 } },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: kl('wit'), borderColor: kl('ink-700'), borderWidth: 1, padding: 14, cornerRadius: 12,
            titleColor: kl('ink-400'), bodyColor: kl('ink-950'), titleFont: { weight: '500', size: fs }, bodyFont: { weight: '600', size: fs + 2 },
            displayColors: false,
            filter: (it) => it.raw !== null && it.raw !== undefined,
            callbacks: {
              title: (it) => kijkDatum(kjg.candles[it[0].dataIndex].t, false),
              label: (it) => {
                if (it.datasetIndex === 0) return `Prijs: ${eur0(it.parsed.y)}`;
                const m = kjg.marks[it.dataIndex];
                if (!m) return '';
                const datum = parseNL(m.datum)?.toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' }) || m.datum;
                if (m.start) return `Gestart op ${datum} (prijs die dag ${eur0(m.koers)})`;
                return `${m.sell ? 'Verkocht' : 'Gekocht'} op ${datum} bij ${eur0(m.koers)}${isNum(m.netto) ? ` (${m.sell ? 'ontvangen' : 'betaald'} ${eur(m.netto)})` : ''}`;
              },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { font: { size: fs }, maxRotation: 0, autoSkip: true, maxTicksLimit: 4, padding: 6, callback: (v, i) => kijkDatum(kjg.candles[i]?.t, true) } },
          y: {
            position: 'right', grid: { color: kl('ink-800') }, border: { display: false },
            bounds: 'data', // niet uitrekken tot ronde getallen (anders van € 0 tot € 100.000)
            ticks: { font: { size: fs }, callback: (v) => eur0(v), maxTicksLimit: 5, padding: 8 },
            afterDataLimits: (sc) => {
              // Alleen de prijzen zelf bepalen de schaal (niet vanaf € 0, anders wordt de lijn plat)
              const ps = kjg.candles.map((x) => x.p).concat(kjg.marks.filter(Boolean).map((m) => m.koers)).filter(isNum);
              if (!ps.length) return;
              const lo = Math.min(...ps), hi = Math.max(...ps);
              const pad = (hi - lo) * 0.08 || hi * 0.01;
              // Ronde stappen (bijv. € 5.000), zodat de bedragen op de as makkelijk te lezen zijn
              const ruw = (hi - lo + 2 * pad) / 4;
              const mag = 10 ** Math.floor(Math.log10(ruw));
              const stap = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((v) => v >= ruw);
              sc.min = Math.floor((lo - pad) / stap) * stap;
              sc.max = Math.ceil((hi + pad) / stap) * stap;
              sc.options.ticks.stepSize = stap;
            },
          },
        },
      },
    });
  }

  /** Nieuwe live koers: laatste punt van de kijkstand-grafiek meeschuiven (hooguit eens per 2 seconden). */
  function kijkGrafiekKoers(p) {
    if (!kijk.open || !kjg.candles.length) return;
    kjg.candles[kjg.candles.length - 1].p = p;
    if (Date.now() - kjg.getekend > 2000) { kjg.getekend = Date.now(); tekenKijkGrafiek(true); }
  }

  function openKijk() {
    if (kijk.open) return;
    kijk.open = true;
    store.set(LS_KIJK, '1');
    $('kijkstand').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => { /* niet erg */ });
    renderKijk();
    kijk.timer = setInterval(() => { renderKijk(); laadKijkGrafiek(false); }, 1000);
    if (kjg.candles.length) tekenKijkGrafiek(false);
    laadKijkGrafiek(false);
    schermBijwerken();
    $('kijkstand').querySelector('[data-action="close-kijk"]').focus();
  }

  function sluitKijk() {
    if (!kijk.open) return;
    kijk.open = false;
    store.del(LS_KIJK);
    clearInterval(kijk.timer);
    if (kjg.chart) { kjg.chart.destroy(); kjg.chart = null; }
    $('kjNu').classList.add('hidden');
    $('kijkstand').classList.add('hidden');
    document.body.style.overflow = '';
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => { /* noop */ });
    schermBijwerken();
  }

  function priceLabel(t, kort) {
    const d = new Date(t);
    if (live.range === 'dag') return d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
    if (live.range === 'jaar' && kort) return d.toLocaleDateString('nl-NL', { month: 'short' });
    if (live.range === 'alles' && kort) return d.toLocaleDateString('nl-NL', { month: 'short', year: '2-digit' });
    if (live.range === 'alles') return d.toLocaleDateString('nl-NL', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
    if (kort) return d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
    return d.toLocaleString('nl-NL', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  }

  /** Prijs waarboven de totale waarde hoger is dan de inleg. */
  function winstGrens() {
    const o = state.data?.overzicht;
    if (!o || !isNum(o.inleg) || !isNum(o.aantalBtc) || o.aantalBtc <= 0) return null;
    return (o.inleg - (isNum(o.opgenomenBank) ? o.opgenomenBank : 0)) / o.aantalBtc;
  }

  /**
   * Alle aankopen en verkopen voor de stippen in de grafieken.
   * Voorkeur: tabblad Transacties (via overzicht.aankopen/verkopen), want daar staan ook kopen en
   * verkopen via de eenvoudige knop in de Bitvavo-app. Ouder script: terugvallen op Afgehandelde Orders.
   */
  function transacties() {
    const o = state.data?.overzicht;
    if (o && Array.isArray(o.aankopen)) {
      return o.aankopen.map((a) => ({ datum: a.datum, sell: false, koers: a.koers, netto: a.totaal }))
        .concat((Array.isArray(o.verkopen) ? o.verkopen : []).map((v) => ({ datum: v.datum, sell: true, koers: v.koers, netto: v.netto })));
    }
    return (state.data?.afgehandeldeOrders || []).map((x) => ({ datum: x.datum, sell: isVerkoop(x.type), koers: x.koers, netto: x.nettoEur }));
  }

  /** Aankopen en verkopen koppelen aan het dichtstbijzijnde punt in de grafiek. */
  function orderMarks(c) {
    const marks = new Array(c.length).fill(null);
    const step = c.length > 1 ? c[1].t - c[0].t : 0;
    transacties().forEach((x) => {
      const d = parseNL(x.datum);
      if (!d || !isNum(x.koers) || !c.length) return;
      const t = d.getTime();
      if (t < c[0].t || t > c[c.length - 1].t + step) return;
      let idx = 0;
      for (let k = 0; k < c.length; k++) if (c[k].t <= t) idx = k;
      marks[idx] = { sell: x.sell, koers: x.koers, netto: x.netto, datum: String(x.datum || '').split(' ')[0] };
    });
    return marks;
  }

  const overlayPlugin = {
    id: 'overlay',
    beforeDatasetsDraw(chart) {
      const be = live.be;
      if (!isNum(be)) return;
      const { ctx, chartArea: a, scales: { y } } = chart;
      const yb = Math.min(Math.max(y.getPixelForValue(be), a.top), a.bottom);
      ctx.save();
      ctx.fillStyle = kl('up', 0.07); ctx.fillRect(a.left, a.top, a.right - a.left, yb - a.top);
      ctx.fillStyle = kl('down', 0.06); ctx.fillRect(a.left, yb, a.right - a.left, a.bottom - yb);
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales: { y } } = chart;
      const lijn = (v, kleur, tekst, dik) => {
        const py = y.getPixelForValue(v);
        if (py < a.top - 1 || py > a.bottom + 1) return;
        ctx.save();
        ctx.strokeStyle = kleur; ctx.lineWidth = dik; ctx.setLineDash([6, 5]);
        ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
        ctx.setLineDash([]);
        const fs = chartFs() - 1, bh = fs + 7;
        ctx.font = `600 ${fs}px Inter, system-ui, sans-serif`;
        const w = ctx.measureText(tekst).width + 12;
        const ty = py - bh - 4 < a.top ? py + 4 : py - bh - 4;
        ctx.fillStyle = kl('wit', 0.92); ctx.strokeStyle = kleur; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(a.left + 4, ty, w, bh, 5); ctx.fill(); ctx.stroke();
        ctx.fillStyle = kleur; ctx.textBaseline = 'middle'; ctx.fillText(tekst, a.left + 10, ty + bh / 2);
        ctx.restore();
      };
      if (isNum(live.be)) {
        const inleg = state.data?.overzicht?.inleg;
        const breed = a.right - a.left > 520 && isNum(inleg);
        lijn(live.be, kl('ink-950'), breed
          ? `Winstgrens: 1 BTC = ${eur0(live.be)} → ons bezit = ${eur0(inleg)} (inleg)`
          : `Winstgrens: 1 BTC = ${eur0(live.be)}`, 2);
      }
    },
  };

  function renderPriceLegend() {
    const be = live.be;
    const nuBoven = isNum(be) && live.candles.length && live.candles[live.candles.length - 1].p >= be;
    const aantal = live.marks.filter(Boolean).length;
    $('pLegend').innerHTML = (isNum(be) ? `
      <p class="flex items-start gap-2.5"><span class="inline-block w-7 border-t-2 border-dashed border-ink-950 mt-2.5 shrink-0"></span>
        <span><strong class="text-ink-950">Winstgrens: 1 Bitcoin = ${eur0(be)}</strong>. Bij deze prijs is ons bezit precies evenveel waard als onze inleg${isNum(state.data?.overzicht?.inleg) ? ` van ${eur0(state.data.overzicht.inleg)}` : ''}.
        Kost 1 Bitcoin meer (groen vlak), dan staan we in de plus. Minder (rood vlak), dan in de min.
        Nu staat de prijs <strong class="${nuBoven ? 'text-up' : 'text-down'}">${nuBoven ? 'boven' : 'onder'}</strong> de winstgrens.</span></p>` : '') + `
      <p class="flex items-center gap-2.5"><span class="inline-flex gap-1 w-7 shrink-0"><span class="w-3 h-3 rounded-full bg-up"></span><span class="w-3 h-3 rounded-full bg-warn"></span></span>
        <span>Groene stip = bijgekocht, oranje stip = verkocht.${aantal ? ' Tik op een stip voor details.' : ' In deze periode is niets gekocht of verkocht.'}</span></p>`;
  }

  function drawPrice(update) {
    const c = live.candles;
    if (!c.length) return;
    const first = c[0].p, last = c[c.length - 1].p;
    const diff = last - first, rel = first ? diff / first : 0;
    const kleur = diff >= 0 ? kl('up') : kl('down');
    const pc = $('pChange');
    pc.className = 'font-semibold ' + (diff >= 0 ? 'text-up' : 'text-down');
    pc.textContent = `${diff >= 0 ? '▲ Gestegen' : '▼ Gedaald'} met ${pct(Math.abs(rel))} (${eur0(Math.abs(diff))}) in ${periodeTekst()}`;
    live.be = winstGrens();

    if (update && live.chart) {
      const ds = live.chart.data.datasets[0];
      ds.data = c.map((x) => x.p);
      ds.borderColor = kleur;
      live.chart.update('none');
      renderPriceLegend();
      return;
    }
    live.marks = orderMarks(c);
    renderPriceLegend();
    if (live.chart) live.chart.destroy();
    if (!hasChart) return;
    const marks = live.marks;
    live.chart = new Chart($('priceChart'), {
      type: 'line',
      data: {
        labels: c.map((x) => x.t),
        datasets: [
          {
            data: c.map((x) => x.p), borderColor: kleur, borderWidth: 2.5, tension: 0.25, pointRadius: 0, pointHoverRadius: 5, fill: false, order: 2,
          },
          {
            data: marks.map((m) => (m ? m.koers : null)), showLine: false, order: 1,
            pointRadius: marks.map((m) => (m ? 8 : 0)), pointHoverRadius: marks.map((m) => (m ? 10 : 0)),
            pointBackgroundColor: marks.map((m) => (m && m.sell ? kl('warn') : kl('up'))),
            pointBorderColor: kl('wit'), pointBorderWidth: 2.5,
          },
        ],
      },
      plugins: [overlayPlugin],
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: kl('wit'), borderColor: kl('ink-700'), borderWidth: 1, padding: 12, cornerRadius: 12,
            titleColor: kl('ink-400'), bodyColor: kl('ink-950'), titleFont: { weight: '500', size: chartFs() }, bodyFont: { weight: '600', size: chartFs() + 2 },
            displayColors: false,
            filter: (it) => it.raw !== null && it.raw !== undefined,
            callbacks: {
              title: (it) => priceLabel(live.candles[it[0].dataIndex].t, false),
              label: (it) => {
                if (it.datasetIndex === 0) return `Prijs: ${eur(it.parsed.y)}`;
                const m = live.marks[it.dataIndex];
                return m ? `${m.sell ? 'Verkocht' : 'Bijgekocht'} op ${m.datum} bij ${eur0(m.koers)}${isNum(m.netto) ? ` (${m.sell ? 'ontvangen' : 'betaald'} ${eur(m.netto)})` : ''}` : '';
              },
              afterBody: (it) => {
                if (!isNum(live.be)) return '';
                const p = live.candles[it[0].dataIndex].p;
                return p >= live.be ? 'Boven de winstgrens: in de plus' : 'Onder de winstgrens: in de min';
              },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 5, padding: 6, callback: (v, i) => priceLabel(live.candles[i]?.t, true) } },
          y: {
            position: 'right', grid: { color: kl('ink-800') }, border: { display: false }, ticks: { callback: (v) => eur0(v), maxTicksLimit: 5, padding: 6 },
            afterDataLimits: (sc) => {
              // Winstgrens altijd in beeld houden
              const extra = [live.be];
              extra.filter(isNum).forEach((v) => { sc.min = Math.min(sc.min, v); sc.max = Math.max(sc.max, v); });
              const pad = (sc.max - sc.min) * 0.08 || sc.max * 0.01;
              sc.min -= pad; sc.max += pad;
            },
          },
        },
      },
    });
  }

  function startLive() {
    if (live.started) return;
    live.started = true;
    loadPriceChart();
    tickPrice();
    wsStart();
    live.timer = setInterval(() => {
      live.ticks++;
      wsWaakhond();
      if (live.ticks % 10 === 0) loadPriceChart(); // elke 5 minuten nieuwe koershistorie
      else tickPrice(); // doet niets zolang de WebSocket prijzen levert
    }, 30000);
  }

  // ---------------------------------------------------------------------------
  // Release notes
  // ---------------------------------------------------------------------------
  const versieSleutel = (v) => String(v || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  function vergelijkVersie(a, b) {
    const x = versieSleutel(a), y = versieSleutel(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (y[i] || 0) - (x[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  function renderReleaseNotes() {
    const notes = (state.data?.releaseNotes || []).filter((n) => n && (n.versie || n.beschrijving));
    const el = $('releaseList');
    if (!notes.length) {
      el.innerHTML = '<p class="text-sm text-ink-500 text-center py-6">Nog geen release notes beschikbaar.</p>';
      return;
    }
    const groepen = new Map();
    notes.forEach((n) => {
      const v = String(n.versie || 'Overig').trim();
      if (!groepen.has(v)) groepen.set(v, []);
      groepen.get(v).push(n);
    });
    const huidig = state.data?.overzicht?.versie;
    el.innerHTML = [...groepen.keys()].sort(vergelijkVersie).map((v) => {
      const items = groepen.get(v);
      const datums = [...new Set(items.map((n) => n.datum).filter(Boolean))].join(', ');
      return `
        <section>
          <div class="flex items-center gap-2 mb-2.5">
            <span class="num text-sm font-semibold px-2 py-0.5 rounded-md ${v === huidig ? 'bg-ink-950 text-white' : 'bg-ink-800 text-ink-300'}">${esc(v)}</span>
            ${v === huidig ? '<span class="text-[11px] font-medium text-up">huidige versie</span>' : ''}
            <span class="text-xs text-ink-500 ml-auto num">${esc(datums)}</span>
          </div>
          <ul class="space-y-2 border-l border-line pl-3.5">
            ${items.map((n) => `
              <li>
                <p class="text-sm font-medium text-ink-950">${esc(n.onderdeel || '')}</p>
                <p class="text-sm text-ink-400 leading-relaxed">${esc(n.beschrijving || '')}</p>
              </li>`).join('')}
          </ul>
        </section>`;
    }).join('');
  }

  const releaseModal = $('releaseModal');
  function openRelease() { renderReleaseNotes(); if (!releaseModal.open) releaseModal.showModal(); }
  releaseModal.addEventListener('click', (e) => { if (e.target === releaseModal) releaseModal.close(); });

  // ---------------------------------------------------------------------------
  // Uitleg-tooltips (hover op desktop, tik op mobiel)
  // ---------------------------------------------------------------------------
  const TIPS = {
    inleg: 'Het geld dat we in totaal in Bitcoin hebben gestoken, inclusief de kosten bij het kopen.',
    totaleWaarde: 'De Bitcoin die we nog hebben (tegen de prijs van nu) plus het geld dat we al naar de bank hebben gehaald.',
    totaleWinst: '"Wat het nu waard is" min "wat we erin hebben gestopt". Groen = winst, rood = verlies. Dit verandert elke dag mee met de prijs.',
    waardeBtc: 'Wat de Bitcoin die we nu nog hebben waard is als we alles vandaag zouden verkopen.',
    opgenomenBank: 'Geld dat we al hebben verdiend door een klein beetje Bitcoin met winst te verkopen. Dit staat veilig op de bank.',
    aantalBtc: 'Hoeveel Bitcoin we hebben. Een deel ligt veilig op de Trezor (een soort digitale kluis), een deel op de beurs.',
    trezor: 'De Trezor is een klein apparaatje dat werkt als digitale kluis. Bitcoin hierop is offline en extra veilig. Dit deel blijft staan.',
    bitvavo: 'Het deel dat op de beurs staat. Hiermee kunt u kopen en verkopen.',
    liveKoers: 'Bitcoin heeft, net als goud, steeds een andere prijs. Dit is wat 1 hele Bitcoin nu kost (koers van Bitvavo, een grote beurs in Europa). De prijs en de grafiek worden elke 30 seconden vanzelf bijgewerkt.',
  };


  const tipBox = $('tipBox');
  let tipAnchor = null;
  let tipPinned = false;

  function showTip(btn, pinned) {
    const text = TIPS[btn.dataset.tip];
    if (!text) return;
    if (tipAnchor && tipAnchor !== btn) tipAnchor.setAttribute('aria-expanded', 'false');
    tipAnchor = btn;
    tipPinned = pinned;
    btn.setAttribute('aria-expanded', 'true');
    tipBox.textContent = text;
    tipBox.classList.add('show');
    const r = btn.getBoundingClientRect();
    const w = tipBox.offsetWidth, h = tipBox.offsetHeight, m = 12;
    let left = Math.min(Math.max(m, r.left + r.width / 2 - w / 2), window.innerWidth - w - m);
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - m) top = Math.max(m, r.top - h - 8);
    tipBox.style.left = `${left}px`;
    tipBox.style.top = `${top}px`;
  }
  function hideTip() {
    tipBox.classList.remove('show');
    if (tipAnchor) tipAnchor.setAttribute('aria-expanded', 'false');
    tipAnchor = null;
    tipPinned = false;
  }

  const canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (canHover) {
    document.addEventListener('mouseover', (e) => { const b = e.target.closest('.tip'); if (b && !tipPinned) showTip(b, false); });
    document.addEventListener('mouseout', (e) => { const b = e.target.closest('.tip'); if (b && !tipPinned && b === tipAnchor) hideTip(); });
  }
  document.addEventListener('focusin', (e) => { const b = e.target.closest?.('.tip'); if (b && !tipPinned) showTip(b, false); });
  document.addEventListener('focusout', (e) => { if (e.target.closest?.('.tip') && !tipPinned) hideTip(); });
  window.addEventListener('scroll', () => { if (tipAnchor) hideTip(); }, { passive: true });
  window.addEventListener('resize', () => { if (tipAnchor) hideTip(); });

  // Bij een andere schermgrootte de grafieklabels opnieuw schalen
  let fsHuidig = hasChart ? Chart.defaults.font.size : 13;
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!hasChart || chartFs() === fsHuidig) return;
      fsHuidig = Chart.defaults.font.size = chartFs();
      if (state.data) renderChart();
      if (live.candles.length) drawPrice(false);
      tekenKijkGrafiek(false);
    }, 250);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipAnchor) hideTip(); });

  // ---------------------------------------------------------------------------
  // UI-status
  // ---------------------------------------------------------------------------
  function setSync(kind, text) {
    const dot = $('syncDot');
    dot.className = 'w-2 h-2 rounded-full shrink-0 ' + ({ ok: 'bg-up', error: 'bg-down' }[kind] || 'bg-ink-500');
    $('syncText').textContent = text;
  }
  function setRefreshing(on) { $('refreshIcon').classList.toggle('spin', on); $('refreshBtn').disabled = on; }
  function showError(msg) { $('errorText').textContent = msg; $('errorBar').classList.remove('hidden'); }
  function hideError() { $('errorBar').classList.add('hidden'); }

  // ---------------------------------------------------------------------------
  // Instellingen-modal
  // ---------------------------------------------------------------------------
  const modal = $('settingsModal');

  /** Gekoppeld: adres en toegangscode niet in beeld (en niet in de velden); anders de velden om zelf in te vullen. */
  function toonKoppelStand(gekoppeld) {
    $('gekoppeldBox').classList.toggle('hidden', !gekoppeld);
    document.querySelectorAll('.handmatig').forEach((el) => el.classList.toggle('hidden', gekoppeld));
  }

  /** "Wanneer was dit apparaat voor het laatst open?" in gewone woorden. */
  function laatstGezien(ms) {
    const min = (Date.now() - ms) / 60000;
    if (min < 15) return 'nu open';
    const d = new Date(ms), nu = new Date();
    const tijd = d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
    const dagen = Math.round((new Date(nu.toDateString()) - new Date(d.toDateString())) / 86400000);
    if (dagen <= 0) return 'vandaag ' + tijd;
    if (dagen === 1) return 'gisteren ' + tijd;
    return dagen + ' dagen geleden';
  }

  function renderApparaten() {
    const hoofd = isHoofd();
    $('gekoppeldTitel').textContent = hoofd ? '✅ Dit apparaat is gekoppeld (hoofdapparaat)' : '✅ Dit apparaat is gekoppeld (meekijken)';
    $('gekoppeldUitleg').textContent = hoofd
      ? 'Alleen dit apparaat kan nieuwe apparaten koppelen en apparaten afsluiten.'
      : 'Dit apparaat kan meekijken. Werkt het niet meer? Tik onderaan op "Gegevens wissen" en vraag de hoofdgebruiker om een nieuwe koppelcode.';
    $('shareBox').classList.toggle('hidden', !hasConfig() || !hoofd);
    const lijst = (state.data && Array.isArray(state.data.apparaten)) ? state.data.apparaten : null;
    $('apparatenBox').classList.toggle('hidden', !lijst || !hasConfig() || !hoofd);
    if (!lijst || !hoofd) return;
    const eigen = apparaatId();
    const rest = lijst.filter((x) => x && x.id !== eigen);
    const dit = lijst.find((x) => x && x.id === eigen) || { id: eigen, naam: apparaatNaam(), hoofd: true };
    const alle = [dit, ...rest];
    const aantal = alle.filter((x) => !x.wacht).length;
    $('apparatenTitel').textContent = aantal === 1 ? '1 apparaat verbonden' : aantal + ' apparaten verbonden';
    $('apparatenLijst').innerHTML = alle.map((x, i) => {
      const naam = esc(x.naam || 'Onbekend apparaat').replace(/ · /g, '&nbsp;·&nbsp;');
      const extra = i === 0 ? ' <span class="uitleg font-normal">(dit apparaat)</span>' : x.hoofd ? ' <span class="uitleg font-normal">(hoofdsleutel)</span>' : '';
      const wanneer = i === 0 ? 'nu open' : x.wacht ? 'wacht op koppelen (code nog niet gebruikt)' : esc(laatstGezien(Number(x.laatst) || 0));
      // Alleen apparaten met een eigen sleutel kunnen hier worden afgesloten; andere hoofdapparaten via "Alleen dit apparaat…"
      const knop = i > 0 && !x.hoofd ? `<button type="button" data-action="afsluiten" data-id="${esc(x.id)}"
          class="shrink-0 min-h-[40px] px-3 rounded-xl border border-ink-700 text-sm font-semibold hover:bg-ink-900">Afsluiten</button>` : '';
      return `<li class="flex items-center justify-between gap-3">
        <div class="min-w-0"><p class="font-medium">${naam}${extra}</p><p class="uitleg">${wanneer}</p></div>${knop}</li>`;
    }).join('');
  }

  // Twee keer tikken om iets te bevestigen (geen browservenster): eerste tik zet de knop op "Zeker?"
  function bevestigd(knop, tekst) {
    if (knop.dataset.zeker === '1') return true;
    document.querySelectorAll('[data-zeker="1"]').forEach((b) => { b.dataset.zeker = ''; if (b.dataset.oud) b.textContent = b.dataset.oud; });
    knop.dataset.oud = knop.textContent;
    knop.dataset.zeker = '1';
    knop.textContent = tekst;
    setTimeout(() => { if (knop.dataset.zeker === '1') { knop.dataset.zeker = ''; knop.textContent = knop.dataset.oud; } }, 6000);
    return false;
  }

  async function sluitAf(knop) {
    if (!bevestigd(knop, 'Zeker? Tik nog eens')) return;
    const { url, token } = getConfig();
    knop.disabled = true; knop.textContent = 'Bezig…';
    try {
      const d = await fetchData(url, token, { actie: 'afsluiten', id: knop.dataset.id });
      state.bewaardOp = Date.now();
      bewaarStand(d);
      render(d);
      renderApparaten();
      setTestResult('info', 'Het apparaat is afgesloten. Het kan het dashboard niet meer openen.');
    } catch (e) {
      knop.disabled = false; knop.dataset.zeker = ''; knop.textContent = 'Afsluiten';
      setTestResult('error', e.message);
    }
  }

  async function alleenDitHoofd(knop) {
    if (!bevestigd(knop, 'Zeker? Tik nog eens')) return;
    const { url, token } = getConfig();
    knop.disabled = true;
    try {
      const d = await fetchData(url, token, { actie: 'alleenhoofd' }, { ruw: true });
      if (d.error || !/^[a-f0-9]{64}$/.test(d.token || '')) throw new Error(d.error || 'Het lukte niet.');
      store.set(LS_TOKEN, d.token);
      if (getConfig().token !== d.token) throw new Error('Dit apparaat kon de nieuwe code niet bewaren. Maak in de sheet een nieuwe toegangscode (menu BitCheck → Nieuwe toegangscode).');
      state.bewaardOp = Date.now();
      setTestResult('info', 'Klaar: alleen dit apparaat is nu hoofdapparaat. Andere apparaten met de oude toegangscode werken niet meer; koppel ze opnieuw met "Nieuw apparaat koppelen (code)".');
      load({ silent: true });
    } catch (e) {
      setTestResult('error', e.message);
    } finally {
      knop.disabled = false; knop.dataset.zeker = ''; knop.textContent = knop.dataset.oud || knop.textContent;
    }
  }

  function openSettings(force = false) {
    const gekoppeld = hasConfig();
    const { url, token } = gekoppeld ? { url: '', token: '' } : getConfig();
    toonKoppelStand(gekoppeld);
    $('apiUrlInput').value = url;
    $('apiTokenInput').value = token;
    $('apiTokenInput').type = 'password';
    setTestResult(null);
    // Zonder configuratie kan de modal niet weggeklikt worden
    $('closeSettingsBtn').classList.toggle('hidden', force && !state.data);
    modal.dataset.force = force && !state.data ? '1' : '';
    renderStorageHint();
    $('pasteBox').classList.toggle('hidden', hasConfig() && !force);
    renderApparaten();
    if (!modal.open) modal.showModal();
  }
  function closeSettings() { hideCode(); if (modal.open) modal.close(); }

  modal.addEventListener('cancel', (e) => { if (modal.dataset.force) e.preventDefault(); });
  modal.addEventListener('close', () => { hideCode(); });
  modal.addEventListener('click', (e) => { if (e.target === modal && !modal.dataset.force) closeSettings(); });

  function setTestResult(kind, msg) {
    const el = $('testResult');
    if (!kind) { el.classList.add('hidden'); return; }
    el.className = 'text-sm rounded-lg px-3.5 py-2.5 mt-3 ' + ({
      ok: 'bg-up/10 border border-up/30 text-green-800',
      error: 'bg-down/5 border border-down/30 text-rose-700',
      info: 'bg-ink-800 border border-ink-700 text-ink-300',
    }[kind]);
    el.textContent = msg;
  }

  function readForm() {
    return { url: $('apiUrlInput').value.trim(), token: $('apiTokenInput').value.trim() };
  }

  function checkForm({ url, token }) {
    if (!url || !token) { setTestResult('error', 'Vul zowel de URL als de token in.'); return false; }
    if (!isValidApiUrl(url)) { setTestResult('error', 'De URL moet een Google Apps Script-adres zijn (https://script.google.com/…).'); return false; }
    return true;
  }

  async function testConnection() {
    const f = readForm();
    if (!checkForm(f)) return;
    const btn = $('testBtn');
    btn.disabled = true; btn.textContent = 'Testen…';
    setTestResult('info', 'Verbinding testen…');
    try {
      const d = await fetchData(f.url, f.token);
      setTestResult('ok', `✓ Verbonden — totale waarde ${eur(d.overzicht.totaleWaarde)}, ${d.historie.length} historiepunten.`);
    } catch (e) {
      setTestResult('error', e.message);
    } finally {
      btn.disabled = false; btn.textContent = 'Test verbinding';
    }
  }

  async function saveSettings() {
    const f = readForm();
    if (!checkForm(f)) return;
    store.set(LS_URL, f.url);
    store.set(LS_TOKEN, f.token);
    // Controleren of het apparaat het echt heeft onthouden
    const c = getConfig();
    if (c.url !== f.url || c.token !== f.token) {
      setTestResult('error', 'Dit apparaat kan de gegevens niet bewaren. ' + opslagUitleg());
      return;
    }
    try { navigator.storage?.persist?.(); } catch { /* niet ondersteund */ }
    modal.dataset.force = '';
    $('apiUrlInput').value = ''; // niet in het venster laten staan: alleen bewaard in deze browser
    $('apiTokenInput').value = '';
    closeSettings();
    load();
    startAutoRefresh();
  }

  // ---------------------------------------------------------------------------
  // Opslag controleren
  // ---------------------------------------------------------------------------
  function opslagWerkt() {
    try {
      localStorage.setItem('btcdash.test', '1');
      const ok = localStorage.getItem('btcdash.test') === '1';
      localStorage.removeItem('btcdash.test');
      return ok;
    } catch { return false; }
  }
  const isBeginschermApp = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  const isAppBrowser = () => /FBAN|FBAV|Instagram|GSA\/|Line\/|LinkedInApp|Twitter|Snapchat/i.test(navigator.userAgent);

  function opslagUitleg() {
    return 'Mogelijke oorzaak: een privé-tabblad, "Blokkeer alle cookies" staat aan (Instellingen → Safari), of de pagina is geopend in de browser van een andere app. Open het dashboard in gewoon Safari of Chrome.';
  }

  function renderStorageHint() {
    const el = $('storageHint');
    let tekst = '', soort = '';
    if (!opslagWerkt()) {
      soort = 'error'; tekst = '⚠️ Deze browser bewaart niets, dus u moet het elke keer opnieuw invullen. ' + opslagUitleg();
    } else if (!hasConfig() && isAppBrowser()) {
      soort = 'error'; tekst = '⚠️ Deze pagina is geopend in de browser van een andere app. Die vergeet alles na het sluiten. Open het dashboard in Safari of Chrome.';
    } else if (!hasConfig() && /iPhone|iPad|iPod/i.test(navigator.userAgent) && !isBeginschermApp()) {
      soort = 'info'; tekst = 'ℹ️ Is de adresbalk van Safari donker (privé-tabblad)? Dan vergeet Safari deze gegevens telkens. Open het dashboard in een gewoon tabblad: tik op het tabbladen-knopje en kies "Tabbladen" in plaats van "Privé".';
    } else if (!hasConfig() && isBeginschermApp()) {
      soort = 'info'; tekst = 'ℹ️ U gebruikt de app op het beginscherm. Die heeft een eigen geheugen, los van Safari. Verbind hier dus één keer, daarna onthoudt de app het.';
    }
    el.classList.toggle('hidden', !tekst);
    el.className = 'text-sm rounded-xl px-3.5 py-3 mb-4 ' + (tekst ? '' : 'hidden ') + (soort === 'error' ? 'bg-rose-50 border border-down/30 text-rose-800' : 'bg-ink-800 border border-ink-700 text-ink-300');
    el.textContent = tekst;
  }

  // ---------------------------------------------------------------------------
  // Koppelcode (6 cijfers, 5 minuten geldig, eenmalig)
  // ---------------------------------------------------------------------------
  let codeTimer = null;
  async function koppelApi(body) {
    const r = await fetch('/api/koppel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
    let d = {};
    try { d = await r.json(); } catch { /* geen json */ }
    if (!r.ok) throw new Error(d.error || 'De koppeldienst is niet bereikbaar.');
    return d;
  }

  async function makeCode() {
    const { url, token } = getConfig();
    if (!url || !token) return;
    const btn = $('makeCodeBtn');
    btn.disabled = true;
    try {
      // Eigen sleutel voor het nieuwe apparaat (alleen het hoofdapparaat mag dat vragen); de hoofdsleutel
      // zelf gaat nooit naar een ander apparaat.
      const n = await fetchData(url, token, { actie: 'nieuwapparaat' }, { ruw: true });
      if (n.error || !n.sleutel || !n.apparaat) throw new Error(n.error || 'Het lukte niet om een nieuwe sleutel te maken.');
      const d = await koppelApi({ actie: 'maak', url, token: n.sleutel, apparaat: n.apparaat });
      $('codeValue').textContent = d.code.slice(0, 3) + ' ' + d.code.slice(3);
      $('codeBox').classList.remove('hidden');
      btn.classList.add('hidden');
      setTestResult(null);
      const eind = Date.now() + (d.geldig || 300) * 1000;
      clearInterval(codeTimer);
      const tik = () => {
        const s = Math.max(0, Math.round((eind - Date.now()) / 1000));
        $('codeTimer').textContent = s ? `Nog ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} geldig. De code werkt maar één keer.` : 'Deze code is verlopen.';
        if (!s) { clearInterval(codeTimer); setTimeout(hideCode, 3000); }
      };
      tik();
      codeTimer = setInterval(tik, 1000);
    } catch (e) {
      setTestResult('error', e.message);
    } finally {
      btn.disabled = false;
    }
  }
  function hideCode() {
    clearInterval(codeTimer);
    $('codeBox').classList.add('hidden');
    $('codeValue').textContent = '––– –––';
    $('makeCodeBtn').classList.remove('hidden');
  }

  async function redeemCode() {
    const code = $('koppelInput').value.replace(/\D/g, '');
    if (code.length !== 6) { setTestResult('error', 'Een koppelcode bestaat uit 6 cijfers.'); return; }
    const btn = $('redeemBtn');
    btn.disabled = true; btn.textContent = 'Bezig…';
    try {
      const d = await koppelApi({ actie: 'haal', code });
      if (!d.url || !d.token || !isValidApiUrl(d.url)) throw new Error('Ongeldige gegevens ontvangen.');
      // Eigen sleutel hoort bij een vast apparaatnummer: dat nummer overnemen
      if (/^[a-z0-9]{16}$/.test(d.apparaat || '')) { store.set(LS_APPARAAT, d.apparaat); apparaatIdCache = d.apparaat; }
      $('apiUrlInput').value = d.url;
      $('apiTokenInput').value = d.token;
      $('koppelInput').value = '';
      saveSettings();
    } catch (e) {
      setTestResult('error', e.message);
    } finally {
      btn.disabled = false; btn.textContent = 'Koppelen';
    }
  }

  function resetSettings() {
    // Geen verbinding meer: niet elke minuut opnieuw proberen (dat zou het venster leegmaken terwijl
    // iemand iets invult), en een ophaalronde die nog bezig was, moet zijn antwoord weggooien.
    clearInterval(state.timer);
    state.bewaardOp = Date.now();
    // Dit apparaat afmelden in de lijst met verbonden apparaten (lukt het niet, dan valt het na 30 dagen af)
    const oud = getConfig();
    if (oud.url && oud.token) fetchData(oud.url, oud.token, { actie: 'afmelden' }).catch(() => { /* antwoord heeft geen overzicht: verwacht */ });
    store.del(LS_URL);
    store.del(LS_TOKEN);
    [LS_STAND, LS_KOERS, LS_GRAFIEK, LS_KJ_GRAFIEK].forEach((k) => store.del(k));
    verbergOffline();
    state.data = null;
    if (state.chart) { state.chart.destroy(); state.chart = null; }
    $('apiUrlInput').value = '';
    $('apiTokenInput').value = '';
    toonKoppelStand(false);
    $('apparatenBox').classList.add('hidden');
    setSync('none', 'Niet verbonden');
    setTestResult('info', 'Gegevens verwijderd van dit apparaat.');
    $('closeSettingsBtn').classList.add('hidden');
    $('shareBox').classList.add('hidden');
    $('pasteBox').classList.remove('hidden'); // meteen opnieuw kunnen koppelen met een koppelcode
    modal.dataset.force = '1';
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  document.addEventListener('click', (e) => {
    const tip = e.target.closest('.tip');
    if (tip) {
      e.preventDefault();
      if (tipAnchor === tip && tipPinned) hideTip(); else showTip(tip, true);
      return;
    }
    if (tipAnchor && !e.target.closest('#tipBox')) hideTip();
    const t = e.target.closest('[data-action], .range-btn, .prange-btn, .gmode-btn');
    if (!t) return;
    if (t.classList.contains('prange-btn')) { live.range = t.dataset.prange; store.set('btcdash.prange', live.range); loadPriceChart(); return; }
    if (t.classList.contains('gmode-btn')) { state.gmode = t.dataset.gmode; store.set('btcdash.gmode', state.gmode); renderChart(); return; }
    if (t.classList.contains('range-btn')) { state.range = Number(t.dataset.range); store.set(LS_RANGE, String(state.range)); renderChart(); return; }
    switch (t.dataset.action) {
      case 'open-settings': openSettings(false); break;
      case 'close-settings': closeSettings(); break;
      case 'refresh': load(); break;
      case 'dismiss-error': hideError(); break;
      case 'toggle-token': { const i = $('apiTokenInput'); i.type = i.type === 'password' ? 'text' : 'password'; break; }
      case 'test-connection': testConnection(); break;
      case 'save-settings': saveSettings(); break;
      case 'reset-settings': resetSettings(); break;
      case 'afsluiten': sluitAf(t); break;
      case 'alleen-hoofd': alleenDitHoofd(t); break;
      case 'open-release': openRelease(); break;
      case 'vk-meer': vkAlles = !vkAlles; renderVerkopen(); break;
      case 'make-code': makeCode(); break;
      case 'hide-code': hideCode(); break;
      case 'redeem-code': redeemCode(); break;
      case 'close-release': releaseModal.close(); break;
      case 'open-kijk': openKijk(); break;
      case 'close-kijk': sluitKijk(); break;
      case 'toggle-scherm': toggleScherm(); break;
      case 'toggle-weergave': weergavePaneel(!weergaveOpen()); break;
      case 'uithaal-instel': if (uiInstel.open) sluitUithaalInstel(); else openUithaalInstel(); break;
      case 'uithaal-min': zetUithaalBedrag(uiInstel.bedrag - UITHAAL_BEDRAG_STAP); break;
      case 'uithaal-plus': zetUithaalBedrag(uiInstel.bedrag + UITHAAL_BEDRAG_STAP); break;
      case 'uithaal-bewaar': bewaarUithaalBedrag(); break;
      case 'uithaal-annuleer': sluitUithaalInstel(); break;
      default: break;
    }
  });

  $('uiSchuif').addEventListener('input', (e) => zetUithaalBedrag(e.target.value));
  $('koppelInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); redeemCode(); } });
  $('settingsForm').addEventListener('submit', (e) => { e.preventDefault(); if (document.activeElement === $('koppelInput')) redeemCode(); else saveSettings(); });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { wsStop(); return; }
    if (state.data) { load({ silent: true }); tickPrice(); }
    if (live.started) { ws.retry = 0; wsStart(); }
    schermBijwerken(); // het scherm-slot vervalt vanzelf als de pagina verborgen was
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && kijk.open) sluitKijk(); });

  // ---------------------------------------------------------------------------
  // Donkere modus. tw-config.js zet de klasse al vóór het tekenen; hier alleen wisselen.
  // ---------------------------------------------------------------------------
  const LS_THEMA = 'btcdash.thema';
  const systeemDonker = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;

  function zetThema(donker) {
    document.documentElement.classList.toggle('donker', donker);
    Object.keys(kleurCache).forEach((k) => delete kleurCache[k]);
    grafiekDefaults();
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', kl('ink-800'));
    weergaveKnoppen();
    if (state.data) renderChart();
    if (live.candles.length) drawPrice(false);
    tekenKijkGrafiek(false);
  }

  /** keuze: 'licht' | 'donker' | 'auto' (= zoals het apparaat) */
  function kiesThema(keuze) {
    if (keuze === 'licht' || keuze === 'donker') store.set(LS_THEMA, keuze); else store.del(LS_THEMA);
    zetThema(keuze === 'donker' || (keuze === 'auto' && !!systeemDonker?.matches));
  }

  // ---------------------------------------------------------------------------
  // Tekstgrootte (tw-config.js zet de klasse al vóór het tekenen)
  // ---------------------------------------------------------------------------
  const LS_TEKST = 'btcdash.tekst';
  function kiesTekst(keuze) {
    const el = document.documentElement;
    el.classList.remove('tekst-groter', 'tekst-grootst');
    if (keuze === 'groter' || keuze === 'grootst') { el.classList.add('tekst-' + keuze); store.set(LS_TEKST, keuze); }
    else store.del(LS_TEKST);
    weergaveKnoppen();
    if (hasChart) { fsHuidig = Chart.defaults.font.size = chartFs(); }
    if (state.data) renderChart();
    if (live.candles.length) drawPrice(false);
    tekenKijkGrafiek(false);
  }

  // Paneel "Aa": tekstgrootte en kleuren
  function weergaveKnoppen() {
    const thema = store.get(LS_THEMA) || 'auto';
    const tekst = store.get(LS_TEKST) || 'normaal';
    document.querySelectorAll('#weergavePanel [data-thema]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.thema === thema)));
    document.querySelectorAll('#weergavePanel [data-tekst]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tekst === tekst)));
  }
  function weergavePaneel(open) {
    const p = $('weergavePanel');
    // Op de telefoon staat het paneel los (fixed) net onder de knop; de kop kan twee regels hoog zijn.
    p.style.top = open && window.innerWidth < 640 ? `${Math.round($('weergaveBtn').getBoundingClientRect().bottom + 8)}px` : '';
    p.classList.toggle('hidden', !open);
    $('weergaveBtn').setAttribute('aria-expanded', String(open));
    if (open) weergaveKnoppen();
  }
  const weergaveOpen = () => !$('weergavePanel').classList.contains('hidden');
  document.addEventListener('click', (e) => {
    if (!weergaveOpen()) return;
    if (!e.target.closest('#weergavePanel, #weergaveBtn')) weergavePaneel(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && weergaveOpen()) { weergavePaneel(false); $('weergaveBtn').focus(); } });
  $('weergavePanel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-thema], [data-tekst]');
    if (!b) return;
    if (b.dataset.thema) kiesThema(b.dataset.thema); else kiesTekst(b.dataset.tekst);
  });

  if (systeemDonker) {
    systeemDonker.addEventListener('change', (e) => { if (!store.get(LS_THEMA)) zetThema(e.matches); });
  }
  zetThema(document.documentElement.classList.contains('donker'));

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  function init() {
    store.del('btcdash.jaardoel'); // jaardoel is van de website gehaald (staat alleen nog in het script)
    const opnieuwKoppelen = ruimPincodeOp();
    consumeUrlParams();
    if (!hasConfig()) {
      setSync('none', 'Niet verbonden');
      openSettings(true);
      if (opnieuwKoppelen) setTestResult('info', 'De pincode bestaat niet meer. Koppel dit apparaat daarom één keer opnieuw: met een koppelcode vanaf een apparaat dat al werkt.');
      return;
    }
    // Meteen de laatst bekende stand tonen; load() werkt hem daarna bij.
    const k = leesJson(LS_KOERS);
    if (k && isNum(k.price) && Date.now() - k.at < 7 * 86400000) {
      live.price = k.price; live.at = k.at; live.open24 = k.open24;
      $('liveTime').textContent = 'laatste prijs · ' + new Date(k.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
    }
    const s = leesStand();
    if (s) { render(s.data); state.standVan = s.opgehaald; setSync('none', 'Bijwerken…'); }
    if (navigator.onLine === false && s) toonOffline();
    load();
    startAutoRefresh();
    startLive(); // openbare koers ook als het script (even) niet bereikbaar is
    schermBijwerken();
    if (store.get(LS_KIJK) === '1') openKijk(); // tablet blijft na herladen in de kijkstand
  }

  window.addEventListener('online', () => {
    if (!hasConfig()) return;
    load({ silent: true });
    if (live.started) { tickPrice(); ws.retry = 0; wsStart(); loadPriceChart(); }
  });
  window.addEventListener('offline', () => { if (state.data) { toonOffline(); setSync('error', 'Geen internet: laatst bekende stand'); } });

  // Service worker: het dashboard opent ook zonder internet (zie sw.js).
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* niet erg: dan alleen online */ });
  }

  init();
})();
