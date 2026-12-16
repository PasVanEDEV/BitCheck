// Personal settings are NEVER in the code but in the Script Properties
// (Project Settings → Script Properties). See README.md → "All settings".
function instelling_(naam, standaard) { // read a Script Property, with a fallback
  try {
    const v = PropertiesService.getScriptProperties().getProperty(naam);
    return v === null || v === '' ? standaard : v;
  } catch (e) { return standaard; }
}
const TREZOR_BTC = Number(instelling_('HARDWARE_WALLET_BTC', 0)) || 0;                            // BTC on a hardware wallet (fixed number, not read from the blockchain)
const START_GEZETTE_WINST_BANK = Number(instelling_('START_WITHDRAWN_EUR', 0)) || 0;   // already withdrawn to the bank before using BitCheck
const OPNAMES_TELLEN_VANAF = new Date(instelling_('COUNT_WITHDRAWALS_FROM', '2000-01-01T00:00:00Z')).getTime(); // withdrawals after this come on top of START_WITHDRAWN_EUR
const TRANSACTIES_VANAF = new Date(instelling_('TRANSACTIONS_FROM', '2000-01-01T00:00:00Z')); // do not show older transactions
const UITHAAL_BEDRAG_EUR = 200;  // Default pocket-money amount; can be changed on the website (Script property UITHAAL_BEDRAG)
const UITHAAL_BEDRAG_MIN = 100;  // Slider on the website: from ...
const UITHAAL_BEDRAG_MAX = 1000; // ... to ...
const UITHAAL_BEDRAG_STAP = 25;  // ... in steps of
const ZWARE_RONDE_MIN = 5;     // orders, transactions and tabs at most every 5 minutes (or right away when a balance changes)
const MAX_GEMELDE_IDS = 150;  // remembered reported sale IDs (150 × ~39 characters stays below 9 KB per Script Property)
const UITHAAL_MARGE_PCT = 0.10;  // Safety margin on top of the amount (10%) ...
const UITHAAL_MARGE_MIN = 20;    // ... but at least € 20; the alert comes at amount + margin
const UITHAAL_DALING_PCT = 0.03; // 'Sell now' when the price drops 3% below the peak
const UITHAAL_RESET_PCT = 0.75;  // A new alert only after the surplus first dropped below 75% of the amount

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('BitCheck')
    .addItem('Prepare sheet (first time)', 'maakSheetKlaar')
    .addItem('Refresh now', 'syncBitvavo')
    .addItem('Test exchange', 'testExchange')
    .addItem('Set price alarm…', 'koersAlarmInstellen')
    .addItem('Update Dashboard tab', 'werkDashboardBij')
    .addItem('E-mail a backup now', 'mailReservekopie')
    .addItem('Create new access code…', 'nieuweToegangscode')
    .addItem('Key for Home Assistant…', 'sleutelVoorHomeAssistant')
    .addSeparator()
    .addItem('Night Ladder: place', 'plaatsNachtladder')
    .addItem('Night Ladder: cancel', 'annuleerNachtladder')
    .addItem('Night Ladder: activate triggers (21:00 / 07:30)', 'installeerNachtladderTriggers')
    .addItem('Night Ladder: BTC deposit processed', 'nachtladderStortingVerwerkt')
    .addSeparator()
    .addItem('Take a year-start snapshot', 'maakBox3Snapshot')
    .addToUi();
}

// Fetch with failure monitoring: e-mail if it fails for more than half an hour
function syncBitvavo(e) {
  // One sync at a time: if a run takes longer than a minute, the next trigger skips its turn
  // (otherwise duplicate e-mails and tabs written over each other).
  const slot = LockService.getScriptLock();
  if (!slot.tryLock(1000)) { Logger.log('Previous sync still running, this turn skipped.'); return; }
  // From the trigger (every minute): the heavy parts only when needed. Manually (menu, editor): always everything.
  const volledig = !(e && e.triggerUid);
  try {
    syncBitvavoMetBewaking_(volledig);
  } catch (err) {
    // Manually: show the error. From the trigger: only log it. A short outage (exchange briefly unreachable)
    // would otherwise give a Google failure e-mail every time; our own monitoring e-mails after half an hour anyway.
    if (volledig) throw err;
    console.warn('Sync failed (monitored, retrying next minute): ' + ((err && err.message) || err));
  } finally { slot.releaseLock(); }
}

function syncBitvavoMetBewaking_(volledig) {
  const props = PropertiesService.getScriptProperties();
  try { verstuurWachtrij_(); } catch (e) { Logger.log('Sending the mail queue failed: ' + e); }
  try {
    syncBitvavoIntern_(volledig);
    if (props.getProperty('SYNC_FOUT_SINDS')) {
      const gemaild = props.getProperty('SYNC_FOUT_GEMAILD');
      props.deleteProperty('SYNC_FOUT_SINDS');
      props.deleteProperty('SYNC_FOUT');
      props.deleteProperty('SYNC_FOUT_GEMAILD');
      if (gemaild) stuurMailStil_('Bitcoin dashboard works again', 'Fetching the data from ' + exchangeName_() + ' works again. The figures on the dashboard are up to date again.', 'hersteld');
    }
  } catch (e) {
    const nu = Date.now();
    const melding = String((e && e.message) || e).slice(0, 200);
    props.setProperty('SYNC_FOUT', Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm') + ': ' + melding);
    const sinds = Number(props.getProperty('SYNC_FOUT_SINDS') || 0) || nu;
    props.setProperty('SYNC_FOUT_SINDS', String(sinds));
    if (nu - sinds >= 30 * 60 * 1000 && !props.getProperty('SYNC_FOUT_GEMAILD')) {
      props.setProperty('SYNC_FOUT_GEMAILD', String(nu));
      stuurMailStil_('Attention: Bitcoin dashboard is not being updated',
        'Fetching the data from ' + exchangeName_() + ' has been failing for more than half an hour. The amounts on the dashboard are therefore out of date (the live price is still correct).\n\n' +
        'Message: ' + melding + '\n\n' +
        'This often fixes itself, for example after an outage at ' + exchangeName_() + ' or Google. You will get an e-mail as soon as it works again.\n' +
        'Still like this after a day? Then the API key for ' + exchangeName_() + ' may have expired.', 'storing');
    }
    throw e;
  }
}

function syncBitvavoIntern_(volledig) {
  const props = PropertiesService.getScriptProperties();
  const beurs = exchange_(); // see exchanges.gs (Script Property EXCHANGE)

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Overview') || ss.getSheets()[0];

  // 1. Fetch the live BTC/EUR price
  const priceRes = UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/price?market=BTC-EUR');
  const liveKoers = parseFloat(JSON.parse(priceRes.getContentText()).price);
  if (!(liveKoers > 0)) throw new Error('The price source (Bitvavo public market data) did not return a valid price.');

  // 2. Balance on the exchange (BTC: available + in open orders; euros: sold but not yet sent to the bank)
  const saldoBeurs = beurs.balance();
  const bitvavoBtc = Number(saldoBeurs && saldoBeurs.btc);
  if (!(bitvavoBtc >= 0)) throw new Error(beurs.name + ' did not return a valid BTC balance.');
  const eurSaldo = typeof saldoBeurs.eur === 'number' && isFinite(saldoBeurs.eur) ? saldoBeurs.eur : null;

  // Heavy round (orders, transactions, tabs): every ZWARE_RONDE_MIN minutes, or right away when a balance
  // changed (buy, sell, withdraw), or on a manual refresh. The rest happens every minute.
  const saldi = bitvavoBtc.toFixed(8) + '|' + (eurSaldo === null ? '?' : eurSaldo.toFixed(2));
  const vorigeZwaar = Number(props.getProperty('SYNC_ZWAAR_LAATST') || 0);
  const zwaar = volledig !== false || saldi !== props.getProperty('SYNC_SALDI') ||
    Date.now() - vorigeZwaar >= ZWARE_RONDE_MIN * 60000;

  // 5. Update the high-water mark (highest price)
  let hwm = parseFloat(props.getProperty('HIGH_WATER_MARK') || '0');
  if (liveKoers > hwm) {
    hwm = liveKoers;
    props.setProperty('HIGH_WATER_MARK', hwm.toString());
  }

  // 7. Write values to Overview (price and amount every minute)
  const nu = new Date();
  sheet.getRange('B4').setValue(liveKoers);
  sheet.getRange('B5').setValue(TREZOR_BTC + bitvavoBtc);
  sheet.getRange('B15').setValue(hwm);
  sheet.getRange('B18').setValue(Utilities.formatDate(nu, 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm'));

  if (zwaar) {
    // 3. Filled sell orders + e-mail on a new order
    const orders = beurs.filledSells(TRANSACTIES_VANAF.getTime());

    const notifiedIds = JSON.parse(props.getProperty('NOTIFIED_SELL_ORDER_IDS') || '[]');
    const nieuweUitgevoerdeOrders = [];
    const afgehandeldeOrders = [];
    let extraVerkochtNetto = 0;

    (Array.isArray(orders) ? orders : []).forEach(order => {
      const brutoEur = Number(order.grossEur) || 0;
      const feeEur = Number(order.feeEur) || 0;
      const nettoEur = brutoEur - feeEur;
      const btc = Number(order.btc) || 0;
      const koers = btc > 0 ? brutoEur / btc : (Number(order.price) || liveKoers);
      const tijd = order.time instanceof Date ? order.time : new Date(order.time);
      const datumTijd = Utilities.formatDate(tijd, 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm');

      extraVerkochtNetto += nettoEur;
      afgehandeldeOrders.push([datumTijd, 'Sell', koers, btc, brutoEur, feeEur, nettoEur, String(order.id)]);

      // Only report recent orders: the list of reported orders is trimmed (a Script Property may be at most 9 KB)
      const recent = Date.now() - tijd.getTime() < 3 * 24 * 3600 * 1000;
      if (recent && !notifiedIds.includes(order.id)) {
        nieuweUitgevoerdeOrders.push({ id: order.id, btc: btc, koers: koers, netto: nettoEur });
        notifiedIds.push(order.id);
      }
    });

    // 4./6. Market signals (14-day RSI & SMA200) and signal (only for the sheet)
    const { rsi, sma200 } = berekenMarktIndicatoren_();
    let signaal = 'Neutral — let the ladder run';
    if (rsi >= 70) signaal = 'Overheated (RSI ≥ 70) — take profit';
    else if (rsi <= 35) signaal = 'Oversold (RSI ≤ 35) — dip / buy';
    else if (sma200 > 0 && liveKoers < sma200) signaal = 'Below SMA200 — careful / dip zone';

    // Already to the bank: start + euro withdrawals since then + euros still on the exchange.
    // This way every sale counts, including those through the simple sell button in the app.
    const opgenomen = berekenOpgenomen_(beurs, eurSaldo);
    // If fetching fails, keep the previous value (the old calculation misses sales through the
    // simple button and later withdrawals); only when B7 is still empty use that old calculation as a start.
    if (opgenomen !== null) sheet.getRange('B7').setValue(opgenomen);
    else if (sheet.getRange('B7').getValue() === '') sheet.getRange('B7').setValue(START_GEZETTE_WINST_BANK + extraVerkochtNetto);
    sheet.getRange('B13').setValue(rsi);
    sheet.getRange('B14').setValue(sma200);
    sheet.getRange('B17').setValue(signaal);
    SpreadsheetApp.flush();

    // 8. Update open and filled orders
    syncOpenstaandeOrders_(ss, beurs, liveKoers);
    syncAfgehandeldeOrders_(ss, afgehandeldeOrders);

    // All transactions (buys, sells, deposits, withdrawals) in the 'Transactions' tab
    let historieOk = false; // true = sale e-mails go through the account history
    try { historieOk = syncTransacties_(ss, beurs); } catch (e) { Logger.log('Updating transactions failed: ' + e); }

    // 11. Send an e-mail for newly filled sell orders
    if (nieuweUitgevoerdeOrders.length > 0) {
      props.setProperty('NOTIFIED_SELL_ORDER_IDS', JSON.stringify(notifiedIds.slice(-MAX_GEMELDE_IDS)));
      if (!historieOk) stuurVerkoopMail_(nieuweUitgevoerdeOrders, sheet, beurs.name); // otherwise already reported through the account history
    }
  }
  SpreadsheetApp.flush();

  // 9. Update the daily history (1 row per day for the history chart)
  logDagelijkseHistorie_(ss, sheet, nu, liveKoers);

  // 10. Automatic year-start snapshot on 1 January
  if (Utilities.formatDate(nu, 'Europe/Amsterdam', 'dd-MM') === '01-01') {
    schrijfBox3Snapshot_(ss, sheet, nu, liveKoers, bitvavoBtc, 'Automatic 1 January snapshot');
  }

  // 12. Alert: the Bitcoin is worth the chosen amount + margin more than the investment
  controleerUithaalSeintje_(props, sheet, liveKoers, TREZOR_BTC + bitvavoBtc);

  // 13. Price alarm, weekly summary (Sunday) and year-start reminder (1 January)
  try { controleerKoersAlarm_(props, liveKoers); } catch (e) { Logger.log('Price alarm failed: ' + e); }
  try { controleerBeweging_(props, liveKoers, nu); } catch (e) { Logger.log('Price-move alert failed: ' + e); }
  try { stuurWeekmail_(props, ss, sheet, nu); } catch (e) { Logger.log('Weekly e-mail failed: ' + e); }
  try { stuurBox3Herinnering_(props, ss, nu); } catch (e) { Logger.log('Year-start e-mail failed: ' + e); }
  try { stuurTrezorHerinnering_(props, nu); } catch (e) { Logger.log('Hardware-wallet reminder failed: ' + e); }

  // 14. "Dashboard" tab: the same parts as the website, as a backup in the sheet
  if (zwaar) {
    try { SpreadsheetApp.flush(); schrijfDashboardTab_(ss, liveKoers); } catch (e) { Logger.log('Dashboard tab failed: ' + e); }
    props.setProperty('SYNC_SALDI', saldi);
    props.setProperty('SYNC_ZWAAR_LAATST', String(Date.now()));
  }
}

function maakBox3Snapshot() {
  syncBitvavo();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Overview') || ss.getSheets()[0];
  const liveKoers = parseFloat(sheet.getRange('B4').getValue() || 0);
  const totaalBtc = parseFloat(sheet.getRange('B5').getValue() || 0);
  const bitvavoBtc = Math.max(0, totaalBtc - TREZOR_BTC);
  schrijfBox3Snapshot_(ss, sheet, new Date(), liveKoers, bitvavoBtc, 'Manual snapshot');
}

function schrijfBox3Snapshot_(ss, sheet, datum, liveKoers, bitvavoBtc, toelichting) {
  const box3Sheet = ss.getSheetByName('Year Overview');
  if (!box3Sheet) return;

  const peildatumStr = Utilities.formatDate(datum, 'Europe/Amsterdam', 'dd-MM-yyyy');
  const lastRow = box3Sheet.getLastRow();

  // Avoid a duplicate automatic snapshot on the same day
  if (toelichting.indexOf('Automatic') === 0 && lastRow >= 2) {
    const bestaandeDatums = box3Sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat();
    if (bestaandeDatums.includes(peildatumStr)) return;
  }

  const totaalBtc = TREZOR_BTC + bitvavoBtc;
  const waardeBtc = parseFloat(sheet.getRange('B6').getValue() || 0);
  const opgenomen = parseFloat(sheet.getRange('B7').getValue() || 0);
  const totaleWaarde = parseFloat(sheet.getRange('B8').getValue() || 0);

  const rij = [peildatumStr, liveKoers, TREZOR_BTC, bitvavoBtc, totaalBtc, waardeBtc, opgenomen, totaleWaarde, toelichting];
  const eersteCel = box3Sheet.getRange('A2').getDisplayValue();
  const doelRij = eersteCel.indexOf('Filled automatically') === 0 ? 2 : lastRow + 1;

  box3Sheet.getRange(doelRij, 1, 1, 9).setValues([rij]);
}

function logDagelijkseHistorie_(ss, sheet, datum, liveKoers) {
  const histSheet = ss.getSheetByName('History');
  if (!histSheet) return;

  const vandaagStr = Utilities.formatDate(datum, 'Europe/Amsterdam', 'dd-MM-yyyy');
  const totaleWaarde = parseFloat(sheet.getRange('B8').getValue() || 0);
  const totaleWinstEur = parseFloat(sheet.getRange('B9').getValue() || 0);
  const totaleWinstPct = parseFloat(sheet.getRange('B10').getValue() || 0);

  const lastRow = histSheet.getLastRow();
  let doelRij = lastRow + 1;

  if (lastRow >= 2) {
    const datums = histSheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat();
    const idx = datums.indexOf(vandaagStr);
    if (idx !== -1) {
      doelRij = idx + 2; // Update today's measurement
    }
  }

  histSheet.getRange(doelRij, 1, 1, 5).setValues([[vandaagStr, liveKoers, totaleWaarde, totaleWinstEur, totaleWinstPct]]);
}

function syncAfgehandeldeOrders_(ss, afgehandeldeOrders) {
  const filledSheet = ss.getSheetByName('Filled Orders');
  if (!filledSheet) return;

  schrijfRijen_(filledSheet, afgehandeldeOrders.length ? afgehandeldeOrders
    : [['No filled sell orders yet', '', '', '', '', '', '', '']], 8);
}

/**
 * Writes rows from row 2 and then clears only what is still left below from before.
 * This way the tab is never empty for a moment (the website can read it at any time).
 */
function schrijfRijen_(sh, rijen, kolommen) {
  const oud = sh.getLastRow();
  if (rijen.length) sh.getRange(2, 1, rijen.length, kolommen).setValues(rijen);
  const eersteOver = 2 + rijen.length;
  if (oud >= eersteOver) sh.getRange(eersteOver, 1, oud - eersteOver + 1, kolommen).clearContent();
}

function berekenMarktIndicatoren_() {
  const res = UrlFetchApp.fetch('https://api.bitvavo.com/v2/BTC-EUR/candles?interval=1d&limit=200');
  const candles = JSON.parse(res.getContentText());
  const closes = candles.map(c => parseFloat(c[4])).reverse();

  const sma200 = closes.reduce((sum, val) => sum + val, 0) / closes.length;

  const period = 14;
  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = ((avgGain * (period - 1)) + gain) / period;
    avgLoss = ((avgLoss * (period - 1)) + loss) / period;
  }

  const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  const rsi = avgLoss === 0 ? 100 : 100 - (100 / (1 + rs));

  return { rsi: Math.round(rsi * 10) / 10, sma200: sma200 };
}

function syncOpenstaandeOrders_(ss, beurs, liveKoers) {
  const orderSheet = ss.getSheetByName('Open Orders');
  if (!orderSheet) return;

  const openOrders = beurs.openOrders();

  if (!Array.isArray(openOrders) || openOrders.length === 0) {
    schrijfRijen_(orderSheet, [['No open BTC-EUR orders found', '', '', '', '', '']], 6);
    return;
  }

  const rows = openOrders
    .map(order => {
      const type = order.side === 'sell' ? 'Sell' : 'Buy';
      const limietPrijs = Number(order.price) || 0;
      const aantalBtc = Number(order.btc) || 0;
      const waardeEur = limietPrijs * aantalBtc;
      const afstandPct = liveKoers > 0 ? (limietPrijs - liveKoers) / liveKoers : 0;
      const status = order.partial ? 'Partly filled' : 'Open';
      return [type, limietPrijs, aantalBtc, waardeEur, afstandPct, status];
    })
    .sort((a, b) => a[1] - b[1]);

  schrijfRijen_(orderSheet, rows, 6);
}

function stuurVerkoopMail_(nieuweOrders, sheet, naam) {
  SpreadsheetApp.flush();
  const totaleWinstEur = sheet.getRange('B9').getDisplayValue();
  const totaleWinstPct = sheet.getRange('B10').getDisplayValue();

  let tekst = 'A sell order was filled on ' + naam + ':\n\n';
  nieuweOrders.forEach(o => {
    tekst += `- Sold: ${o.btc.toFixed(8)} BTC at € ${o.koers.toFixed(2)}\n`;
    tekst += `  Net proceeds: € ${o.netto.toFixed(2)}\n\n`;
  });
  tekst += `Current total profit on your dashboard: ${totaleWinstEur} (${totaleWinstPct})\n`;

  stuurMailStil_(naam + ': sell order filled', tekst, 'verkoop');
}

// ===========================================================================
// Web API for the BitCheck website (Cloudflare Pages)
// Call: GET <web-app-url>?token=<DASHBOARD_TOKEN>
// The token is in Project Settings -> Script Properties -> DASHBOARD_TOKEN
// (created once by the function maakDashboardToken).
// ===========================================================================

function doGet(e) {
  const verwacht = PropertiesService.getScriptProperties().getProperty('DASHBOARD_TOKEN');
  const par = (e && e.parameter) || {};
  const token = String(par.token || '');
  if (!verwacht) return jsonOutput_({ error: 'DASHBOARD_TOKEN has not been set yet.' });
  // Master key (DASHBOARD_TOKEN) = main device; a device's own key = view only.
  let rol;
  try {
    rol = token === verwacht ? 'hoofd' : (apparaatSleutelKlopt_(par.apparaat, token) ? 'kijk' : '');
  } catch (err) {
    // Error while reading the device list: do not say "Invalid token" (then someone would clear their link).
    Logger.log('Key check failed: ' + err);
    return jsonOutput_({ error: 'That did not work just now. Please try again shortly.' });
  }
  if (!rol) return jsonOutput_({ error: 'Invalid token.' });

  // Keep track of connected devices (must never make the dashboard fail)
  try { meldApparaat_(e, rol); } catch (err) { Logger.log('Tracking the device failed: ' + err); }
  if (par.actie === 'afmelden') return jsonOutput_({ ok: true });

  // Linking, disconnecting and changing settings: main device only
  if (['alarm', 'uithaal', 'doel', 'nieuwapparaat', 'afsluiten', 'alleenhoofd'].indexOf(par.actie) >= 0 && rol !== 'hoofd') {
    return jsonOutput_({ error: 'This can only be done on the main device.' });
  }
  if (par.actie === 'nieuwapparaat') return jsonOutput_(nieuwApparaat_());
  if (par.actie === 'alleenhoofd') return jsonOutput_(alleenDitHoofdapparaat_(par.apparaat));
  if (par.actie === 'afsluiten') {
    const r = sluitApparaatAf_(par.id);
    if (r.error) return jsonOutput_(r);
  }
  // Home Assistant: only the key figures (small, read-only answer)
  if (par.actie === 'ha') {
    try { return jsonOutput_(homeAssistantData_(rol)); } catch (err) { return jsonOutput_({ error: 'Error reading the sheet: ' + err.message }); }
  }

  try {
    // Set the price alarm from the dashboard (replaces the previous alarm)
    if (e.parameter.actie === 'alarm') {
      const lees = (x) => { const n = Math.round(parseFloat(String(x || '').replace(',', '.'))); return n > 0 && n < 100000000 ? n : null; };
      const a = {};
      const boven = lees(e.parameter.boven), onder = lees(e.parameter.onder);
      if (boven) a.boven = boven;
      if (onder) a.onder = onder;
      PropertiesService.getScriptProperties().setProperty('KOERS_ALARM', JSON.stringify(a));
    }
    // Amount for the pocket-money alert (slider on the website). Start again at 'wacht' (waiting),
    // so the alert for the new amount comes again (and at the right moment).
    if (e.parameter.actie === 'uithaal') {
      const n = Math.round(parseFloat(String(e.parameter.bedrag || '').replace(',', '.')));
      if (n >= UITHAAL_BEDRAG_MIN && n <= UITHAAL_BEDRAG_MAX) {
        // First wait until a running sync is finished (same lock as syncBitvavo), otherwise it could
        // write back the old phase and the alert for the new amount would be lost.
        const slot = LockService.getScriptLock();
        const opSlot = slot.tryLock(25000);
        try {
          const props = PropertiesService.getScriptProperties();
          props.setProperty('UITHAAL_BEDRAG', String(Math.round(n / UITHAAL_BEDRAG_STAP) * UITHAAL_BEDRAG_STAP));
          props.setProperty('UITHAAL_FASE', 'wacht');
          props.deleteProperty('UITHAAL_PIEK');
          props.deleteProperty('UITHAAL_BTC');
        } finally { if (opSlot) slot.releaseLock(); }
      }
    }
    // Yearly pocket-money goal (then applies on all devices and in the sheet); empty = no goal
    if (e.parameter.actie === 'doel') {
      const n = Math.round(parseFloat(String(e.parameter.bedrag || '').replace(',', '.')));
      PropertiesService.getScriptProperties().setProperty('ZAKGELD_DOEL', String(n > 0 && n < 10000000 ? n : 0));
    }
    const data = bouwDashboardData_();
    data.rol = rol;
    if (rol !== 'hoofd') delete data.apparaten; // the list (and disconnecting) is for the main device only
    return jsonOutput_(data);
  } catch (err) {
    return jsonOutput_({ error: 'Error reading the sheet: ' + err.message });
  }
}

/** Name and website of the exchange for the website (never keys). */
function exchangeInfo_() {
  try { const a = exchange_(); return { code: a.code, name: a.name, website: a.website }; } catch (e) { return { code: '', name: 'the exchange', website: '' }; }
}

/** Creates a random DASHBOARD_TOKEN once (does not overwrite an existing one). */
function maakDashboardToken() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('DASHBOARD_TOKEN')) {
    Logger.log('DASHBOARD_TOKEN already exists. See Project Settings -> Script Properties.');
    return;
  }
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  props.setProperty('DASHBOARD_TOKEN', token);
  Logger.log('DASHBOARD_TOKEN created. See Project Settings -> Script Properties.');
}

function bouwDashboardData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ov = ss.getSheetByName('Overview') || ss.getSheets()[0];
  const v = ov.getRange('B1:B19').getValues().map(r => r[0]);
  const d = ov.getRange('B1:B19').getDisplayValues().map(r => r[0]);
  const cel = (rij) => v[rij - 1];
  const tekst = (rij) => String(d[rij - 1] || '').trim();

  const overzicht = {
    startDatum: tekst(2),
    inleg: num_(cel(3)),
    liveKoers: num_(cel(4)),
    aantalBtc: num_(cel(5)),
    waardeBtc: num_(cel(6)),
    opgenomenBank: num_(cel(7)),
    totaleWaarde: num_(cel(8)),
    totaleWinstEur: num_(cel(9)),
    totaleWinstPct: num_(cel(10)),
    rsi: num_(cel(13)),
    sma200: num_(cel(14)),
    highWaterMark: num_(cel(15)),
    afstandTopPct: num_(cel(16)),
    marktsignaal: tekst(17),
    laatstGesynchroniseerd: tekst(18),
    versie: tekst(19),
    trezorBtc: typeof TREZOR_BTC === 'number' ? TREZOR_BTC : null,
    uithaal: uithaalInfo_(),
    syncFout: PropertiesService.getScriptProperties().getProperty('SYNC_FOUT') || null,
    zakgeld: zakgeldLijst_(ss, tekst(2)),
    verkopen: verkopenLijst_(ss),
    aankopen: aankopenLijst_(ss),
    koersAlarm: koersAlarm_(),
    jaardoel: jaardoel_(),
    kosten: kostenTotaal_(ss),
    eurSaldoBitvavo: Number(PropertiesService.getScriptProperties().getProperty('EUR_SALDO_BITVAVO')) || 0,
    exchange: exchangeInfo_(),
  };

  // Open Orders: Type | Limit price | BTC amount | Value EUR | Distance % | Status
  const openOrders = leesRijen_(ss, 'Open Orders', 6)
    .filter(r => typeof r.v[1] === 'number')
    .map(r => ({
      type: String(r.v[0]),
      limietPrijs: num_(r.v[1]),
      aantalBtc: num_(r.v[2]),
      waardeEur: num_(r.v[3]),
      afstandPct: num_(r.v[4]),
      status: String(r.v[5]),
    }));

  // Filled Orders: Date | Type | Price | BTC | Gross | Fee | Net | Order ID
  const afgehandeldeOrders = leesRijen_(ss, 'Filled Orders', 8)
    .filter(r => typeof r.v[2] === 'number')
    .map(r => ({
      datum: r.d[0],
      type: String(r.v[1]),
      koers: num_(r.v[2]),
      aantalBtc: num_(r.v[3]),
      brutoEur: num_(r.v[4]),
      feeEur: num_(r.v[5]),
      nettoEur: num_(r.v[6]),
      orderId: String(r.v[7]),
    }));

  // History: Date | Price | Total value | Profit EUR | Profit %
  const historie = leesRijen_(ss, 'History', 5)
    .filter(r => r.d[0] && typeof r.v[2] === 'number')
    .map(r => ({
      datum: r.d[0],
      koers: num_(r.v[1]),
      totaleWaarde: num_(r.v[2]),
      winstEur: num_(r.v[3]),
      winstPct: num_(r.v[4]),
    }));

  // Year Overview: Date | BTC price | Hardware wallet | Exchange | Total | BTC value | Withdrawn | Total value | Note
  const box3 = leesRijen_(ss, 'Year Overview', 9)
    .filter(r => typeof r.v[1] === 'number')   // skip the explanation row
    .map(r => ({
      peildatum: r.v[0] instanceof Date ? Utilities.formatDate(r.v[0], 'Europe/Amsterdam', 'dd-MM-yyyy') : String(r.d[0]),
      koers: num_(r.v[1]),
      trezorBtc: num_(r.v[2]),
      bitvavoBtc: num_(r.v[3]),
      totaalBtc: num_(r.v[4]),
      waardeBtc: num_(r.v[5]),
      opgenomenEur: num_(r.v[6]),
      totaleWaarde: num_(r.v[7]),
      toelichting: String(r.v[8] || ''),
    }));

  // Release notes: Version | Date | Part | Description
  const releaseNotes = leesRijen_(ss, 'Release notes', 4)
    .filter(r => String(r.v[0]).trim() !== '')
    .map(r => ({
      versie: String(r.v[0]).trim(),
      datum: r.v[1] instanceof Date ? Utilities.formatDate(r.v[1], 'Europe/Amsterdam', 'dd-MM-yyyy') : String(r.d[1]),
      onderdeel: String(r.v[2] || ''),
      beschrijving: String(r.v[3] || ''),
    }));

  return { overzicht, openOrders, afgehandeldeOrders, historie, box3, releaseNotes, apparaten: apparatenLijst_() };
}

// ===========================================================================
// Devices and keys.
//  - Main device: has the master key (DASHBOARD_TOKEN). Only that device can link new devices
//    (actie=nieuwapparaat), disconnect devices (actie=afsluiten) and change settings.
//  - Every other device gets its own key when linking (view only). The script stores only
//    the SHA-256 fingerprint (h), never the key itself. Disconnect = row removed = key no longer works.
//  - Script property APPARATEN: { id: { n: name, t: last seen (ms), h?: fingerprint,
//    hoofd?: true, p?: expires (ms, link code not used yet) } }.
//  - Main devices without their own key drop off the list after APPARAAT_ACTIEF_DAGEN; devices with
//    their own key stay until they are disconnected (otherwise a rarely used tablet would lose
//    its access). A link that is never used expires after APPARAAT_KOPPEL_MIN minutes.
//  - Menu BitCheck → Create new access code empties the list: then no old device works any more.
// ===========================================================================
const APPARAAT_ACTIEF_DAGEN = 30;   // main device without its own key: not seen for longer = clean up
const APPARAAT_BIJWERKEN_MIN = 10;  // write "last seen" at most once every 10 minutes
const APPARAAT_KOPPEL_MIN = 10;     // a new key that is not used within 10 minutes expires
const MAX_APPARATEN = 40;           // keeps the Script Property well below 9 KB

function leesApparaten_(props) {
  try { return leesApparatenStreng_(props); } catch (e) { return {}; }
}

/**
 * Same, but throws if the list cannot be read right now (Google outage) or is damaged.
 * For the key check and for changes: a read error must never mean "no devices", otherwise
 * a linked device would get "No access" or the list would be written back empty.
 */
function leesApparatenStreng_(props) {
  const ruw = props.getProperty('APPARATEN');
  if (!ruw) return {};
  const a = JSON.parse(ruw);
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('APPARATEN is damaged');
  return a;
}

function sleutelHash_(sleutel) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(sleutel), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

const geldigNummer_ = (id) => /^[a-z0-9]{16}$/.test(String(id || ''));

/** Is this device's own key correct? (Link never used: only within the link time.) */
function apparaatSleutelKlopt_(id, sleutel) {
  if (!geldigNummer_(id) || !/^[a-f0-9]{64}$/.test(String(sleutel || ''))) return false;
  const x = leesApparatenStreng_(PropertiesService.getScriptProperties())[id]; // read error → doGet reports an outage
  if (!x || !x.h || x.h !== sleutelHash_(sleutel)) return false;
  return !(x.p && Date.now() > x.p);
}

/** Change the list under a lock (two devices at once must not overwrite each other's row). */
function wijzigApparaten_(wijzig) {
  const slot = LockService.getUserLock();
  if (!slot.tryLock(5000)) return false;
  try {
    const props = PropertiesService.getScriptProperties();
    let lijst;
    try { lijst = leesApparatenStreng_(props); } catch (e) { Logger.log('Device list unreadable, nothing changed: ' + e); return false; }
    if (wijzig(lijst) === false) return true; // nothing changed
    const nu = Date.now(), grens = nu - APPARAAT_ACTIEF_DAGEN * 86400000;
    const blijft = (x) => x && (x.p ? x.p > nu : (x.h ? true : x.t >= grens));
    const ids = Object.keys(lijst).filter(k => blijft(lijst[k]))
      .sort((a, b) => (lijst[b].h ? 1 : 0) - (lijst[a].h ? 1 : 0) || lijst[b].t - lijst[a].t) // keys first
      .slice(0, MAX_APPARATEN);
    const schoon = {};
    ids.forEach(k => {
      const x = lijst[k], y = { n: String(x.n || '').slice(0, 40), t: Number(x.t) || 0 };
      if (x.h) y.h = String(x.h);
      if (x.hoofd) y.hoofd = true;
      if (x.p) y.p = Number(x.p);
      schoon[k] = y;
    });
    if (ids.length) props.setProperty('APPARATEN', JSON.stringify(schoon)); else props.deleteProperty('APPARATEN');
    return true;
  } finally { slot.releaseLock(); }
}

/** On every call: update name and "last seen"; actie=afmelden removes the device. */
function meldApparaat_(e, rol) {
  const par = (e && e.parameter) || {};
  const id = String(par.apparaat || '');
  if (!geldigNummer_(id)) return;
  const opgegeven = String(par.naam || '').replace(/[\u0000-\u001f<>"'&\\]/g, '').trim().slice(0, 40);
  const afmelden = par.actie === 'afmelden';
  const hoofd = rol === 'hoofd';
  const nu = Date.now();
  const oud = leesApparaten_(PropertiesService.getScriptProperties())[id];
  // Without a name keep the known name (do not overwrite with "Unknown device")
  const naam = opgegeven || (oud && !oud.p && oud.n) || 'Unknown device';
  if (afmelden && !oud) return;
  if (!afmelden && oud && oud.n === naam && !oud.p && !!oud.hoofd === hoofd && nu - oud.t < APPARAAT_BIJWERKEN_MIN * 60000) return; // nothing new
  let eersteKeer = false, vervangen = 0;
  const gelukt = wijzigApparaten_(function (lijst) {
    if (afmelden) { delete lijst[id]; return; }
    const x = lijst[id] || {};
    eersteKeer = !!(x.p && x.h); // link code was just used (inside the lock: two simultaneous calls give one e-mail)
    // Linked again (e.g. an iPhone that lost its data): disconnect the old link(s) with the same name,
    // so no keys keep working that nobody uses any more. Main devices and
    // Home Assistant stay. "iPhone · Safari" and "iPhone · app" are different names.
    if (eersteKeer && !hoofd) {
      Object.keys(lijst).forEach(function (k) {
        const y = lijst[k];
        if (k !== id && k !== HA_APPARAAT && y && y.h && !y.hoofd && !y.p && y.n === naam) { delete lijst[k]; vervangen++; }
      });
    }
    x.n = naam; x.t = nu;
    delete x.p; // link has been used
    if (hoofd) x.hoofd = true; else delete x.hoofd;
    lijst[id] = x;
  });
  // Security: report right away (also at night), so an unknown link is noticed immediately
  if (gelukt && eersteKeer) {
    stuurMail_('BitCheck: new device linked',
      'A new device has just been linked to BitCheck: ' + naam + '.\n' +
      'Time: ' + Utilities.formatDate(new Date(nu), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm') + '.\n' +
      (vervangen ? 'The old link of ' + naam + ' was disconnected' + (vervangen > 1 ? ' (' + vervangen + ' in total)' : '') + '.\n' : '') +
      '\nWas this you? Then you do not need to do anything.\n' +
      'Was this not you? Open BitCheck on your main device, tap ⚙️ and tap "Disconnect" next to this device. ' +
      'Then create a new access code in the sheet (menu BitCheck → Create new access code).');
  }
}

/** Main device: create a new key for a device that still has to be linked. */
function nieuwApparaat_() {
  const tekens = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
  const id = bytes.slice(0, 16).map(function (b) { return tekens[(b & 255) % 36]; }).join('');
  const sleutel = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  const nu = Date.now();
  let vol = false;
  const ok = wijzigApparaten_(function (lijst) {
    if (Object.keys(lijst).filter(k => lijst[k] && lijst[k].h).length >= MAX_APPARATEN - 5) { vol = true; return false; }
    lijst[id] = { n: 'New device (not linked yet)', t: nu, h: sleutelHash_(sleutel), p: nu + APPARAAT_KOPPEL_MIN * 60000 };
  });
  if (vol) return { error: 'Too many devices are linked already. Disconnect an old device first.' };
  if (!ok) return { error: 'That did not work just now. Please try again.' };
  return { apparaat: id, sleutel: sleutel, geldigMin: APPARAAT_KOPPEL_MIN };
}

/** Main device: disconnect another device (its key no longer works afterwards). */
function sluitApparaatAf_(id) {
  if (!geldigNummer_(id)) return { error: 'Unknown device.' };
  let gevonden = false;
  const ok = wijzigApparaten_(function (lijst) {
    if (!lijst[id]) return false;
    gevonden = true;
    delete lijst[id];
  });
  if (!ok) return { error: 'That did not work just now. Please try again.' };
  return gevonden ? { ok: true } : { error: 'This device is not (or no longer) in the list.' };
}

/**
 * Main device: only this device stays the main device. Creates a new master key that only this
 * device gets back; other devices with the old master key stop working (devices with their own
 * key keep working). If saving on the device fails: menu BitCheck → Create new access code.
 */
function alleenDitHoofdapparaat_(id) {
  const nieuw = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const ok = wijzigApparaten_(function (lijst) {
    Object.keys(lijst).forEach(k => { if (k !== id && lijst[k] && lijst[k].hoofd && !lijst[k].h) delete lijst[k]; });
  });
  if (!ok) return { error: 'That did not work just now. Please try again.' };
  PropertiesService.getScriptProperties().setProperty('DASHBOARD_TOKEN', nieuw);
  const naam = (leesApparaten_(PropertiesService.getScriptProperties())[id] || {}).n || 'unknown device';
  stuurMail_('BitCheck: main device changed',
    'The BitCheck master key has just been renewed. Only this device is now the main device: ' + naam + '.\n' +
    'Time: ' + Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm') + '.\n\n' +
    'Was this you? Then you do not need to do anything.\n' +
    'Was this not you? Then immediately create a new access code in the sheet (menu BitCheck → Create new access code) and link your own devices again.');
  return { token: nieuw };
}

/** For the main device and the Dashboard tab: all devices, newest first (without fingerprint). */
function apparatenLijst_() {
  const lijst = leesApparaten_(PropertiesService.getScriptProperties());
  const nu = Date.now(), grens = nu - APPARAAT_ACTIEF_DAGEN * 86400000;
  return Object.keys(lijst)
    .filter(k => { const x = lijst[k]; return x && (x.p ? x.p > nu : (x.h ? true : x.t >= grens)); })
    .sort((a, b) => lijst[b].t - lijst[a].t)
    .map(k => ({ id: k, naam: String(lijst[k].n || ''), laatst: Number(lijst[k].t), hoofd: !!lijst[k].hoofd, wacht: !!lijst[k].p }));
}

function leesRijen_(ss, naam, kolommen) {
  const sh = ss.getSheetByName(naam);
  if (!sh || sh.getLastRow() < 2) return [];
  const rng = sh.getRange(2, 1, sh.getLastRow() - 1, kolommen);
  const vals = rng.getValues();
  const disp = rng.getDisplayValues();
  return vals.map((v, i) => ({ v: v, d: disp[i] }));
}

function num_(x) {
  if (typeof x === 'number') return x;
  const n = parseFloat(String(x).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ===========================================================================
// vulHistorieAan — one-off: fill in missing days in the "History" tab
// from the start date (Overview!B2) up to yesterday.
// Assumption: the amount of BTC has not changed since the start date.
// ===========================================================================
function vulHistorieAan() {
  const tz = 'Europe/Amsterdam';
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ov = ss.getSheetByName('Overview');
  const hist = ss.getSheetByName('History');

  const startTxt = ov.getRange('B2').getDisplayValue().trim();       // dd-MM-yyyy
  const inleg = Number(ov.getRange('B3').getValue());
  const aantalBtc = Number(ov.getRange('B5').getValue());
  const opgenomen = Number(ov.getRange('B7').getValue());
  const [sd, sm, sy] = startTxt.split('-').map(Number);
  if (!sd || !inleg || !aantalBtc) throw new Error('Start date, investment or amount of BTC is missing in Overview.');

  const last = hist.getLastRow();
  const bestaand = last >= 2 ? hist.getRange(2, 1, last - 1, 5).getValues() : [];
  const bestaandDisp = last >= 2 ? hist.getRange(2, 1, last - 1, 1).getDisplayValues().flat() : [];
  const rijen = new Map();
  bestaand.forEach((r, i) => { if (bestaandDisp[i]) rijen.set(bestaandDisp[i], [bestaandDisp[i], r[1], r[2], r[3], r[4]]); });

  const res = UrlFetchApp.fetch('https://api.bitvavo.com/v2/BTC-EUR/candles?interval=1d&limit=60');
  const candles = JSON.parse(res.getContentText());
  const slot = new Map();
  candles.forEach(c => slot.set(Utilities.formatDate(new Date(c[0]), tz, 'dd-MM-yyyy'), parseFloat(c[4])));

  const vandaag = Utilities.formatDate(new Date(), tz, 'dd-MM-yyyy');
  let toegevoegd = 0;
  for (let d = new Date(sy, sm - 1, sd, 12); ; d.setDate(d.getDate() + 1)) {
    const key = Utilities.formatDate(d, tz, 'dd-MM-yyyy');
    if (key === vandaag || d.getTime() > Date.now()) break;
    if (rijen.has(key)) continue;
    const koers = slot.get(key);
    if (!koers) continue;
    const totaal = Math.round((aantalBtc * koers + opgenomen) * 100) / 100;
    const winst = Math.round((totaal - inleg) * 100) / 100;
    rijen.set(key, [key, koers, totaal, winst, winst / inleg]);
    toegevoegd++;
  }

  const toDate = s => { const [d, m, y] = s.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  const sorted = [...rijen.values()].sort((a, b) => toDate(a[0]) - toDate(b[0]));
  if (sorted.length) {
    hist.getRange(2, 1, Math.max(last - 1, 0) || 1, 5).clearContent();
    hist.getRange(2, 1, sorted.length, 1).setNumberFormat('@');
    hist.getRange(2, 1, sorted.length, 5).setValues(sorted);
  }
  Logger.log('History filled in: ' + toegevoegd + ' day(s) added, ' + sorted.length + ' rows in total: ' + sorted.map(r => r[0]).join(', '));
}

// ===========================================================================
// Pocket-money alerts
//  bedrag : what is taken out (chosen by the user, default UITHAAL_BEDRAG_EUR)
//  grens  : amount + safety margin (10%, at least € 20); only then does the alert come,
//           so there is still some room after selling if the price moves in the meantime
//  phase 'wacht'   (waiting) : Bitcoin is not yet worth 'grens' more than the investment
//  phase 'klaar'   (ready)   : it is -> mail 1 ("you can sell now, or wait a bit") and follow the highest price
//  phase 'verkoop' (sell)    : price drops UITHAAL_DALING_PCT below the highest price (but never
//                              below the threshold) -> mail 2 ("sell now")
//  Back to 'wacht' as soon as the surplus drops below 75% of the amount (e.g. after taking it out).
// ===========================================================================

/** Safety margin for an amount (same formula as margeVoor() on the website). */
function uithaalMarge_(bedrag) { return Math.max(UITHAAL_MARGE_MIN, Math.round(bedrag * UITHAAL_MARGE_PCT)); }

/** Chosen amount, margin, threshold and reset threshold. */
function uithaalInstelling_() {
  const v = Number(PropertiesService.getScriptProperties().getProperty('UITHAAL_BEDRAG'));
  const bedrag = v >= UITHAAL_BEDRAG_MIN && v <= UITHAAL_BEDRAG_MAX ? v : UITHAAL_BEDRAG_EUR;
  const marge = uithaalMarge_(bedrag);
  return { bedrag: bedrag, marge: marge, grens: bedrag + marge, reset: bedrag * UITHAAL_RESET_PCT };
}

function controleerUithaalSeintje_(props, sheet, liveKoers, aantalBtc) {
  const inleg = Number(sheet.getRange('B3').getValue());
  if (!inleg || !liveKoers || !aantalBtc) return;
  const ins = uithaalInstelling_();
  const overschot = aantalBtc * liveKoers - inleg;
  const grensKoers = (inleg + ins.grens) / aantalBtc;
  let fase = props.getProperty('UITHAAL_FASE');
  if (!fase) fase = props.getProperty('UITHAAL_SEINTJE_GEMELD') === '1' ? 'klaar' : 'wacht';
  props.deleteProperty('UITHAAL_SEINTJE_GEMELD');
  let piek = Number(props.getProperty('UITHAAL_PIEK') || 0);
  // Amount of BTC at mail 1: if it is lower now, you sold yourself and mail 2 is no longer needed
  const btcBijMail1 = Number(props.getProperty('UITHAAL_BTC') || 0);
  const zelfVerkocht = btcBijMail1 > 0 && aantalBtc < btcBijMail1 * 0.999;

  if (overschot < ins.reset) {
    // After mail 1 the price fell so fast that the moment for mail 2 passed within one minute: still let them know
    if (fase === 'klaar' && btcBijMail1 > 0 && !zelfVerkocht) stuurNuVerkopenMail_(piek || liveKoers, liveKoers, overschot, ins, true);
    props.setProperty('UITHAAL_FASE', 'wacht');
    props.deleteProperty('UITHAAL_PIEK');
    props.deleteProperty('UITHAAL_BTC');
    return;
  }

  // Sold yourself after mail 1 or 2: no more 'sell now', the alert starts counting again
  // (if there is still enough profit afterwards, mail 1 comes again in the next round).
  if (zelfVerkocht && (fase === 'klaar' || fase === 'verkoop')) {
    props.setProperty('UITHAAL_FASE', 'wacht');
    props.deleteProperty('UITHAAL_PIEK');
    props.deleteProperty('UITHAAL_BTC');
    return;
  }

  if (fase === 'wacht') {
    if (overschot < ins.grens) { props.setProperty('UITHAAL_FASE', 'wacht'); return; }
    props.setProperty('UITHAAL_FASE', 'klaar');
    props.setProperty('UITHAAL_PIEK', String(liveKoers));
    props.setProperty('UITHAAL_BTC', String(aantalBtc));
    const verkoopBij = Math.max(liveKoers * (1 - UITHAAL_DALING_PCT), grensKoers);
    stuurMail_('Bitcoin: you can now take out ' + eurTekst_(ins.bedrag) + ' of pocket money',
      'Good news!\n\n' +
      '1 Bitcoin now costs ' + eurTekst_(liveKoers) + '.\n' +
      'Your Bitcoin is now worth ' + eurTekst_(overschot) + ' more than your investment (' + eurTekst_(inleg) + ').\n' +
      'You can now safely sell ' + eurTekst_(ins.bedrag) + ' worth: there is still ' + eurTekst_(overschot - ins.bedrag) + ' of room above it, and your investment stays as it is.\n\n' +
      'Tip: you may want to wait a little. As long as the price rises, it only gets more.\n' +
      'We keep track of the highest price. If the price drops ' + Math.round(UITHAAL_DALING_PCT * 100) + '% below the peak (now: at ' + eurTekst_(verkoopBij) + ' per Bitcoin), you will get a second e-mail: "ALERT: SELL NOW!".\n\n' +
      'Do not want to wait? Then you can also sell right now on ' + exchangeName_() + '.');
    return;
  }

  if (fase === 'klaar') {
    if (liveKoers > piek) { piek = liveKoers; props.setProperty('UITHAAL_PIEK', String(piek)); }
    const verkoopBij = Math.max(piek * (1 - UITHAAL_DALING_PCT), grensKoers);
    if (liveKoers > verkoopBij || piek <= grensKoers) return;
    props.setProperty('UITHAAL_FASE', 'verkoop');
    stuurNuVerkopenMail_(piek, liveKoers, overschot, ins, false);
  }
  // phase 'verkoop': send nothing more until the surplus has dropped below the reset threshold
}

/** Mail 2 "sell now". snel (fast) = the price fell past the sell moment within one minute. */
function stuurNuVerkopenMail_(piek, liveKoers, overschot, ins, snel) {
  const bedrag = overschot >= ins.bedrag ? ins.bedrag : Math.floor(overschot / 10) * 10;
  if (bedrag < 10) {
    stuurMail_('Bitcoin: the price fell fast, no pocket money right now',
      'The Bitcoin price fell fast: from ' + eurTekst_(piek) + ' to ' + eurTekst_(liveKoers) + '.\n' +
      'Your Bitcoin is now no longer worth more than your investment, so there is no pocket money to take out right now.\n' +
      'Your investment stays as it is. The alert starts again: you will get another e-mail when ' + eurTekst_(ins.bedrag) + ' is available again.');
    return;
  }
  // Subject and first sentence are deliberately short and direct.
  stuurMail_('ALERT: SELL NOW!',
    'This is the right price to sell now, take your profit now!\n\n' +
    'The Bitcoin price is dropping' + (snel ? ' fast' : '') + ' from the peak (' + eurTekst_(piek) + ') to ' + eurTekst_(liveKoers) + '.\n' +
    (snel ? 'It went so fast that there is now less left than ' + eurTekst_(ins.bedrag) + '. If you still want to lock in something, you can do it now.\n\n'
          : 'This is a good moment to lock in your pocket money.\n\n') +
    'This is how you do it on ' + exchangeName_() + ':\n' +
    '1. Sell ' + eurTekst_(bedrag) + ' worth of Bitcoin.\n' +
    '2. Transfer the euros to your bank account.\n\n' +
    'Your Bitcoin is now worth ' + eurTekst_(overschot) + ' more than your investment. Your investment stays as it is.\n' +
    'Note: the price changes all the time. Check the app for the current price.' +
    (snel ? '\n\nThe alert then starts counting again.' : ''));
}

// Yearly pocket-money goal: number, 0 = deliberately no goal, null = never set (the website then uses its own value)
function jaardoel_() {
  const v = PropertiesService.getScriptProperties().getProperty('ZAKGELD_DOEL');
  return v === null ? null : (Number(v) || 0);
}

function uithaalInfo_() {
  const p = PropertiesService.getScriptProperties();
  const ins = uithaalInstelling_();
  return {
    bedrag: ins.bedrag,
    marge: ins.marge,
    grens: ins.grens,
    reset: ins.reset,
    dalingPct: UITHAAL_DALING_PCT,
    fase: p.getProperty('UITHAAL_FASE') || 'wacht',
    piek: Number(p.getProperty('UITHAAL_PIEK')) || null,
  };
}

function eurTekst_(n) {
  const r = Math.round(Number(n));
  return '€ ' + String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, ',').replace(/^/, r < 0 ? '-' : '');
}

function stuurMail_(onderwerp, tekst, bijlagen) {
  const email = Session.getEffectiveUser().getEmail() || Session.getActiveUser().getEmail();
  if (!email) return;
  const opties = bijlagen && bijlagen.length ? { attachments: bijlagen } : {};
  MailApp.sendEmail(email, onderwerp, tekst + '\n\n— BitCheck', opties);
}

// ===========================================================================
// Quiet hours (Amsterdam time): non-urgent e-mails wait until the morning.
//  - Waiting: price alarm, sell order filled, outage/recovered, big price move
//    (own night logic), year-start reminder on 1 January.
//  - Always right away: pocket-money alert and 'sell now' (time-sensitive), weekly e-mail (daytime).
//  - Queue in Script Property MAIL_WACHTRIJ; the first fetch round after STIL_TOT
//    sends everything. If an outage at night was already fixed, both e-mails are dropped.
// ===========================================================================
const STIL_VAN = 22; // from 22:00 ...
const STIL_TOT = 8;  // ... until 8:00

function isStilUur_(nu) {
  const uur = Number(Utilities.formatDate(nu || new Date(), 'Europe/Amsterdam', 'H'));
  return uur >= STIL_VAN || uur < STIL_TOT;
}

function leesWachtrij_(props) {
  try { const r = JSON.parse(props.getProperty('MAIL_WACHTRIJ') || '[]'); return Array.isArray(r) ? r : []; }
  catch (e) { return []; }
}

/** Like stuurMail_, but queued during quiet hours. soort (kind): label, e.g. 'storing' (outage) or 'hersteld' (recovered). */
function stuurMailStil_(onderwerp, tekst, soort) {
  const nu = new Date();
  if (!isStilUur_(nu)) { stuurMail_(onderwerp, tekst); return; }
  const props = PropertiesService.getScriptProperties();
  let rij = leesWachtrij_(props);
  if (soort === 'hersteld' && rij.some(function (m) { return m.soort === 'storing'; })) {
    rij = rij.filter(function (m) { return m.soort !== 'storing'; }); // outage already fixed: neither e-mail
  } else {
    rij.push({ onderwerp: onderwerp, tekst: tekst, soort: soort || '', tijd: nu.getTime() });
  }
  // A Script Property must not get too big: drop the oldest first.
  while (rij.length > 1 && JSON.stringify(rij).length > 8000) rij.shift();
  if (rij.length) props.setProperty('MAIL_WACHTRIJ', JSON.stringify(rij)); else props.deleteProperty('MAIL_WACHTRIJ');
}

/** After the quiet hours: send the waiting e-mails, with the time added. */
function verstuurWachtrij_() {
  if (isStilUur_(new Date())) return;
  const props = PropertiesService.getScriptProperties();
  const rij = leesWachtrij_(props);
  if (!rij.length) return;
  props.deleteProperty('MAIL_WACHTRIJ'); // clear first: never send twice
  rij.forEach(function (m) {
    const tijd = Utilities.formatDate(new Date(m.tijd), 'Europe/Amsterdam', 'HH:mm');
    stuurMail_(m.onderwerp, '(This message is from last night at ' + tijd + '. It was kept until the morning.)\n\n' + m.tekst);
  });
}

// ===========================================================================
// "Transactions" tab: every transaction the exchange knows, newest at the top.
//  - Buys and sells (BTC-EUR)
//  - Euros deposited (bank -> exchange) and withdrawn (exchange -> bank)
//  - Bitcoin received and sent (e.g. to a hardware wallet)
// Rewritten completely on every fetch round, unless the exchange provides no transactions
// (e.g. Manual): then the tab is left as it is.
// Returns true if the sale e-mails go through this list (all sales are in it).
// ===========================================================================
function syncTransacties_(ss, beurs) {
  const tx = beurs.transactions();
  if (!tx || !Array.isArray(tx.rows)) return false;
  const rijen = tx.rows.map(t => transactionRow_(t, beurs.name))
    .filter(r => r && r[0] instanceof Date && !isNaN(r[0].getTime()));
  schrijfTransacties_(ss, rijen, beurs.name);
  if (!tx.complete) return false;
  meldNieuweVerkopen_(rijen, ss, beurs.name);
  return true;
}

function schrijfTransacties_(ss, rijen, naam) {
  rijen = rijen.filter(x => x[0] instanceof Date && x[0] >= TRANSACTIES_VANAF);
  rijen.sort((x, y) => y[0] - x[0]);

  let sh = ss.getSheetByName('Transactions');
  if (!sh) sh = ss.insertSheet('Transactions');
  const kop = ['Date & time', 'Type', 'Bitcoin (+ in / − out)', 'Price (EUR)', 'Amount (EUR)', 'Fee (EUR)', 'Net (+ received / − paid)', 'Status', 'Reference'];
  const n = kop.length;

  sh.getRange(1, 1, 1, n).setValues([kop]);

  // Header formatting like the other tabs
  const voorbeeld = ss.getSheetByName('Filled Orders');
  if (voorbeeld) voorbeeld.getRange(1, 1).copyFormatToRange(sh, 1, n, 1, 1);
  else sh.getRange(1, 1, 1, n).setFontWeight('bold');
  sh.setFrozenRows(1);

  if (!rijen.length) {
    schrijfRijen_(sh, [['No transactions found yet on ' + naam + '.', '', '', '', '', '', '', '', '']], n);
    return;
  }
  schrijfRijen_(sh, rijen, n); // write first, then clear the rest below: never empty for a moment
  sh.getRange(2, 1, rijen.length, 1).setNumberFormat('dd-mm-yyyy hh:mm');
  sh.getRange(2, 3, rijen.length, 1).setNumberFormat('+0.00000000;-0.00000000;""');
  sh.getRange(2, 4, rijen.length, 4).setNumberFormat('€ #,##0.00;€ -#,##0.00;""');
  sh.getRange(2, 7, rijen.length, 1).setNumberFormat('+€ #,##0.00;-€ #,##0.00;""');
  [130, 270, 170, 110, 120, 110, 200, 120, 200].forEach((w, i) => sh.setColumnWidth(i + 1, w));
  sh.getRange(1, 1, 1, n).setWrap(true);
  sh.getRange(2, 9, rijen.length, 1).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
}

// ===========================================================================
// "Already withdrawn to the bank" (Overview!B7)
//   = START_GEZETTE_WINST_BANK (Script Property START_WITHDRAWN_EUR)
//   + all euro withdrawals to the bank after that
//   + euros still on the exchange (sold, not yet transferred)
// Works for every way of selling. Returns null on an error (then the old calculation stays).
// ===========================================================================
function berekenOpgenomen_(beurs, eurSaldo) {
  try {
    const opnames = Number(beurs.euroWithdrawals(OPNAMES_TELLEN_VANAF)) || 0;
    let saldo = eurSaldo;
    if (!(typeof saldo === 'number' && isFinite(saldo))) saldo = beurs.balance().eur;
    if (!(typeof saldo === 'number' && isFinite(saldo))) throw new Error('euro balance unknown');
    PropertiesService.getScriptProperties().setProperty('EUR_SALDO_BITVAVO', String(saldo));
    return Math.round((START_GEZETTE_WINST_BANK + opnames + saldo) * 100) / 100;
  } catch (e) {
    Logger.log('Calculating withdrawn amount failed: ' + e);
    return null;
  }
}

// Pocket money for the dashboard: euro withdrawals to the bank since the start date (from the Transactions tab)
function zakgeldLijst_(ss, startTxt) {
  const sh = ss.getSheetByName('Transactions');
  if (!sh || sh.getLastRow() < 2) return [];
  const p = String(startTxt || '').split('-').map(Number);
  const start = p.length === 3 ? new Date(p[2], p[1] - 1, p[0]).getTime() : 0;
  return sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues()
    .filter(r => r[0] instanceof Date && String(r[1]).indexOf('EUR withdrawn') === 0 && r[0].getTime() >= start
      && ['Cancelled', 'Failed'].indexOf(String(r[7])) < 0)
    .map(r => ({ datum: Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm'), eur: Number(r[4]) || 0 }));
}

// All buys for the dots in the price chart (from the Transactions tab).
// Including buys through the simple buy button in the app, which are not in Filled Orders.
function aankopenLijst_(ss) {
  const sh = ss.getSheetByName('Transactions');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues()
    .filter(r => r[0] instanceof Date && String(r[1]) === 'Buy' && ['Cancelled', 'Failed'].indexOf(String(r[7])) < 0)
    .map(r => {
      const bedrag = Number(r[4]) || 0, kosten = Number(r[5]) || 0;
      return {
        datum: Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm:ss'),
        btc: Math.abs(Number(r[2]) || 0),
        koers: Number(r[3]) || null,
        bedrag: bedrag,
        kosten: kosten,
        totaal: Math.abs(Number(r[6])) || bedrag + kosten, // paid including fees
      };
    });
}

// All sells for the dashboard (from the Transactions tab), newest first
function verkopenLijst_(ss) {
  const sh = ss.getSheetByName('Transactions');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues()
    .filter(r => r[0] instanceof Date && String(r[1]) === 'Sell')
    .map(r => ({
      datum: Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm:ss'),
      btc: Math.abs(Number(r[2]) || 0),
      koers: Number(r[3]) || null,
      bruto: Number(r[4]) || 0,
      kosten: Number(r[5]) || 0,
      netto: Number(r[6]) || 0,
    }));
}

// ===========================================================================
// Sale e-mail through the account history: works for every way of selling
// (simple sell button in the app and prepared orders).
// The very first time, existing sales are only recorded, not e-mailed.
// ===========================================================================
function meldNieuweVerkopen_(rijen, ss, naam) {
  const props = PropertiesService.getScriptProperties();
  const verkopen = rijen.filter(r => r[1] === 'Sell' && r[8]);
  const opgeslagen = props.getProperty('GEMELDE_VERKOOP_TX');
  if (opgeslagen === null) {
    props.setProperty('GEMELDE_VERKOOP_TX', JSON.stringify(verkopen.map(r => String(r[8])).slice(-MAX_GEMELDE_IDS)));
    return;
  }
  const ids = JSON.parse(opgeslagen || '[]');
  const nieuw = verkopen.filter(r => ids.indexOf(String(r[8])) < 0 && Date.now() - r[0].getTime() < 3 * 24 * 3600 * 1000);
  if (!nieuw.length) return;
  nieuw.forEach(r => ids.push(String(r[8])));
  props.setProperty('GEMELDE_VERKOOP_TX', JSON.stringify(ids.slice(-MAX_GEMELDE_IDS)));

  const cent = (n) => {
    const d = (Math.round(Math.abs(Number(n)) * 100) / 100).toFixed(2).split('.');
    return '€ ' + d[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + d[1];
  };
  const btc = (n) => Math.abs(Number(n)).toFixed(8);
  const ov = ss.getSheetByName('Overview') || ss.getSheets()[0];
  SpreadsheetApp.flush();
  let tekst = (nieuw.length === 1 ? 'Bitcoin was sold' : 'Bitcoin was sold ' + nieuw.length + ' times') + ' on ' + naam + ':\n\n';
  nieuw.sort((a, b) => a[0] - b[0]).forEach(r => {
    tekst += '- ' + Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy') + ' at ' + Utilities.formatDate(r[0], 'Europe/Amsterdam', 'HH:mm:ss') + '\n' +
      '  ' + btc(r[2]) + ' BTC sold at ' + cent(r[3]) + ' per Bitcoin\n' +
      '  Proceeds ' + cent(r[4]) + (r[5] ? ' − fee ' + cent(r[5]) : '') + ' = ' + cent(r[6]) + '\n\n';
  });
  tekst += 'The money is now in your account on ' + naam + '. Transfer it to your bank, then it counts as pocket money on the dashboard.\n\n' +
    'Total profit on the dashboard: ' + ov.getRange('B9').getDisplayValue() + ' (' + ov.getRange('B10').getDisplayValue() + ')';
  stuurMailStil_(nieuw.length === 1 ? 'Bitcoin sold: ' + cent(nieuw[0][6]) + ' received' : 'Bitcoin sold (' + nieuw.length + ' times)', tekst, 'verkoop');
}

// ===========================================================================
// Price alarm: e-mail when the price goes above or below a chosen amount.
// Set it through menu BitCheck in the sheet. Goes off once and is then switched off.
// ===========================================================================
function koersAlarm_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('KOERS_ALARM') || '{}') || {}; }
  catch (e) { return {}; }
}

function controleerKoersAlarm_(props, koers) {
  if (!(koers > 0)) return;
  const a = koersAlarm_();
  let veranderd = false;
  if (a.boven && koers >= a.boven) {
    stuurMailStil_('Price alarm: Bitcoin is above ' + eurTekst_(a.boven),
      '1 Bitcoin now costs ' + eurTekst_(koers) + '. That is above your limit of ' + eurTekst_(a.boven) + '.\n\n' +
      'This alarm is now switched off. You can set a new alarm in the sheet: menu BitCheck → Set price alarm…', 'koersalarm');
    delete a.boven; veranderd = true;
  }
  if (a.onder && koers <= a.onder) {
    stuurMailStil_('Price alarm: Bitcoin is below ' + eurTekst_(a.onder),
      '1 Bitcoin now costs ' + eurTekst_(koers) + '. That is below your limit of ' + eurTekst_(a.onder) + '.\n\n' +
      'This alarm is now switched off. You can set a new alarm in the sheet: menu BitCheck → Set price alarm…', 'koersalarm');
    delete a.onder; veranderd = true;
  }
  if (veranderd) props.setProperty('KOERS_ALARM', JSON.stringify(a));
}

// ===========================================================================
// Big price move: e-mail when the price rises or falls BEWEGING_PCT or more within an hour.
// Only a notification, no advice.
//  - Measured with the closing prices of the 5-minute candles of the past hour:
//    the price now against the lowest (rise) or highest (fall) point.
//  - After a notification, none in the same direction for BEWEGING_PAUZE_UUR hours.
//  - Quiet hours (STIL_VAN-STIL_TOT): send nothing, but remember it. Afterwards one
//    "last night" e-mail comes; the biggest move of the night counts.
// ===========================================================================
const BEWEGING_PCT = 0.05;
const BEWEGING_PAUZE_UUR = 3;

/** candles: Bitvavo [[time, open, high, low, close, volume], ...]. Returns {richting, pct, van, naar} or null. */
function bewegingInUur_(candles, koers) {
  if (!Array.isArray(candles) || !(koers > 0)) return null;
  const slot = candles.map(function (c) { return parseFloat(c[4]); }).filter(function (p) { return p > 0; });
  if (!slot.length) return null;
  const laag = Math.min.apply(null, slot);
  const hoog = Math.max.apply(null, slot);
  const stijging = koers / laag - 1;
  const daling = 1 - koers / hoog;
  if (stijging >= BEWEGING_PCT && stijging >= daling) return { richting: 'omhoog', pct: stijging, van: laag, naar: koers };
  if (daling >= BEWEGING_PCT) return { richting: 'omlaag', pct: daling, van: hoog, naar: koers };
  return null;
}

function controleerBeweging_(props, koers, nu) {
  if (!(koers > 0)) return;
  const res = UrlFetchApp.fetch('https://api.bitvavo.com/v2/BTC-EUR/candles?interval=5m&limit=12', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return;
  const b = bewegingInUur_(JSON.parse(res.getContentText()), koers);

  const stil = isStilUur_(nu);
  let nacht = null;
  try { nacht = JSON.parse(props.getProperty('BEWEGING_NACHT') || 'null'); } catch (e) { nacht = null; }

  if (stil) {
    if (b && (!nacht || b.pct > nacht.pct)) {
      props.setProperty('BEWEGING_NACHT', JSON.stringify({ richting: b.richting, pct: b.pct, van: b.van, naar: b.naar, tijd: nu.getTime() }));
    }
    return;
  }

  if (nacht) {
    props.deleteProperty('BEWEGING_NACHT');
    const omhoog = nacht.richting === 'omhoog';
    const tijd = Utilities.formatDate(new Date(nacht.tijd), 'Europe/Amsterdam', 'HH:mm');
    stuurMail_('Bitcoin ' + (omhoog ? 'rose' : 'fell') + ' fast last night (' + (omhoog ? '+' : '-') + pctTekst_(nacht.pct) + ' in an hour)',
      'Last night around ' + tijd + ' the price of 1 Bitcoin ' + (omhoog ? 'rose' : 'fell') + ' sharply within an hour:\n' +
      'from ' + eurTekst_(nacht.van) + ' to ' + eurTekst_(nacht.naar) + ' (' + (omhoog ? '+' : '-') + pctTekst_(nacht.pct) + ').\n\n' +
      '1 Bitcoin now costs ' + eurTekst_(koers) + '.\n\n' +
      'This is only a notification, not advice to buy or sell. The dashboard shows where things stand now.');
    props.setProperty('BEWEGING_LAATST', JSON.stringify({ richting: nacht.richting, tijd: nu.getTime() }));
    return;
  }

  if (!b) return;
  let laatst = null;
  try { laatst = JSON.parse(props.getProperty('BEWEGING_LAATST') || 'null'); } catch (e) { laatst = null; }
  if (laatst && laatst.richting === b.richting && nu.getTime() - laatst.tijd < BEWEGING_PAUZE_UUR * 3600000) return;

  const omhoog = b.richting === 'omhoog';
  stuurMail_('Bitcoin ' + (omhoog ? 'rose' : 'fell') + ' fast (' + (omhoog ? '+' : '-') + pctTekst_(b.pct) + ' in an hour)',
    'The price of 1 Bitcoin ' + (omhoog ? 'rose' : 'fell') + ' sharply in the past hour:\n' +
    'from ' + eurTekst_(b.van) + ' to ' + eurTekst_(b.naar) + ' (' + (omhoog ? '+' : '-') + pctTekst_(b.pct) + ').\n\n' +
    'This is only a notification, not advice to buy or sell. The dashboard shows where things stand now.\n' +
    'You will not get another notification about a ' + (omhoog ? 'rise' : 'fall') + ' for the next ' + BEWEGING_PAUZE_UUR + ' hours.');
  props.setProperty('BEWEGING_LAATST', JSON.stringify({ richting: b.richting, tijd: nu.getTime() }));
}

// Total fees paid to the exchange (from the Transactions tab)
function kostenTotaal_(ss) {
  const sh = ss.getSheetByName('Transactions');
  if (!sh || sh.getLastRow() < 2) return { totaal: 0, aantal: 0 };
  let totaal = 0, aantal = 0;
  sh.getRange(2, 6, sh.getLastRow() - 1, 1).getValues().forEach(r => {
    const n = Number(r[0]);
    if (typeof r[0] === 'number' && n > 0) { totaal += n; aantal++; }
  });
  return { totaal: Math.round(totaal * 100) / 100, aantal: aantal };
}

function pctTekst_(f) {
  return (Math.round(Number(f) * 1000) / 10).toFixed(1) + '%';
}

// ===========================================================================
// Weekly summary: every Sunday (after 10:00) one e-mail with the current state.
// ===========================================================================
function stuurWeekmail_(props, ss, sheet, nu) {
  const tz = 'Europe/Amsterdam';
  if (Utilities.formatDate(nu, tz, 'u') !== '7') return;          // only on Sunday
  if (Number(Utilities.formatDate(nu, tz, 'H')) < 10) return;     // not before 10:00
  const vandaag = Utilities.formatDate(nu, tz, 'dd-MM-yyyy');
  if (props.getProperty('WEEKMAIL_DATUM') === vandaag) return;    // already sent

  const tekst = maakWeekmailTekst_(ss, sheet, nu);
  // Backup of the whole sheet as an attachment (Excel), so there is a copy in the mailbox every week
  const kopie = reservekopieBlob_(ss, nu);
  stuurMail_(tekst.onderwerp, tekst.body + (kopie ? '\n\nAttached: a backup of the sheet (Excel file). Keeping it is enough; you do not need to do anything with it.' : ''), kopie ? [kopie] : null);
  props.setProperty('WEEKMAIL_DATUM', vandaag);
}

// ===========================================================================
// Backup: the whole sheet as an Excel file (data only, no script and no keys).
// Sent every Sunday with the weekly summary; also through menu BitCheck → E-mail a backup now.
// ===========================================================================
function reservekopieBlob_(ss, nu) {
  try {
    const url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { Logger.log('Backup failed: HTTP ' + res.getResponseCode()); return null; }
    const naam = 'BitCheck backup ' + Utilities.formatDate(nu || new Date(), 'Europe/Amsterdam', 'yyyy-MM-dd') + '.xlsx';
    PropertiesService.getScriptProperties().setProperty('RESERVEKOPIE_LAATST', new Date().toISOString());
    return res.getBlob().setName(naam);
  } catch (e) {
    Logger.log('Backup failed: ' + e);
    return null;
  }
}

function mailReservekopie() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const kopie = reservekopieBlob_(ss, new Date());
  let ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { /* started from the editor */ }
  if (!kopie) { if (ui) ui.alert('Creating the backup did not work. Please try again later.'); return; }
  stuurMail_('BitCheck backup', 'Attached: a backup of the sheet (Excel file), made on ' + datumNL_(new Date()) + '.', [kopie]);
  if (ui) ui.alert('The backup has been sent to your own e-mail address.');
}

// ===========================================================================
// Hardware-wallet reminder: on 2 January ask whether the fixed hardware-wallet balance (HARDWARE_WALLET_BTC) is still right.
// ===========================================================================
function stuurTrezorHerinnering_(props, nu) {
  const tz = 'Europe/Amsterdam';
  if (Utilities.formatDate(nu, tz, 'dd-MM') !== '02-01') return;
  if (isStilUur_(nu)) return;
  const jaar = Utilities.formatDate(nu, tz, 'yyyy');
  if (props.getProperty('TREZOR_MAIL_JAAR') === jaar) return;
  stuurMail_('Is the hardware-wallet balance still right?', [
    'The dashboard counts ' + btcTekst_(TREZOR_BTC) + ' on your hardware wallet.',
    'That number is not updated automatically.',
    '',
    'Check in your wallet app how much Bitcoin is on the hardware wallet.',
    'Not right (for example after a transfer from or to ' + exchangeName_() + ')? Then change the Script Property HARDWARE_WALLET_BTC.',
    '',
    'Never share the recovery phrase (the words of your hardware wallet) with anyone, not even with help desks or family by e-mail or phone.',
  ].join('\n'));
  props.setProperty('TREZOR_MAIL_JAAR', jaar);
}

// ===========================================================================
// New access code (DASHBOARD_TOKEN): for example when a phone is lost.
// All devices then have to be linked again; the dialog shows a link for the first
// device (this computer), the rest can use the link code afterwards. No QR code (deliberate choice).
// ===========================================================================
function nieuweToegangscode() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('Create a new access code?',
    'All phones, tablets and computers that show the dashboard now will then stop getting data. ' +
    'Afterwards you first link this computer with the link that appears next, and the other devices with the link code.\n\n' +
    'Do this for example when a phone is lost or stolen.', ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;

  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('DASHBOARD_TOKEN', token);
  PropertiesService.getScriptProperties().deleteProperty('APPARATEN'); // old devices can no longer connect

  const api = ScriptApp.getService().getUrl() || '';
  const site = String(instelling_('DASHBOARD_URL', '')).replace(/\/+$/, ''); // address of your own website, e.g. https://your-project.pages.dev
  const goed = /^https:\/\/script\.google\.com\/.+\/exec$/.test(api) && /^https:\/\/[^/]+/.test(site);
  const link = site + '/?api=' + encodeURIComponent(api) + '&token=' + encodeURIComponent(token);
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = HtmlService.createHtmlOutput(
    '<div style="font:16px/1.5 Arial,sans-serif;color:#111">' +
    '<p><b>The new access code has been saved.</b> Now link this computer first:</p>' +
    (goed
      ? '<p style="text-align:center;margin:18px 0"><a href="' + esc(link) + '" target="_blank" rel="noopener" style="display:inline-block;background:#111;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">Link the dashboard on this computer</a></p>'
      : '<p style="color:#be123c">The address of the web app or of the website (Script Property DASHBOARD_URL) is unknown. On the website, tap ⚙️ → "Clear data" and then enter the address and the new access code yourself (Project Settings → Script Properties → DASHBOARD_TOKEN).</p>') +
    '<p>Was this computer already linked? Then first tap ⚙️ → "Clear data" on the dashboard and click the button above once more (a link never overwrites a linked device).</p>' +
    '<p>Phone or tablet: tap ⚙️ there (if it was already linked, first tap "Clear data" at the bottom) and keep the window open. On this computer choose ⚙️ → "Link a new device (code)" on the dashboard and type the 6 digits on the phone or tablet.</p>' +
    '<p style="color:#555;font-size:14px">Do not send the link to anyone. Close this window when you are done.</p></div>'
  ).setWidth(460).setHeight(goed ? 400 : 320);
  ui.showModalDialog(html, 'New access code');
}

// ===========================================================================
// Home Assistant: fixed view-only key and a small answer (actie=ha)
// ===========================================================================
const HA_APPARAAT = 'homeassistant001'; // 16 characters a-z0-9, like every device ID

/** New view-only key for Home Assistant (replaces the previous one; does not expire). Returns { apparaat, sleutel } or { error }. */
function maakHomeAssistantSleutel_() {
  const sleutel = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  const ok = wijzigApparaten_(function (lijst) {
    lijst[HA_APPARAAT] = { n: 'Home Assistant', t: Date.now(), h: sleutelHash_(sleutel) };
  });
  return ok ? { apparaat: HA_APPARAAT, sleutel: sleutel } : { error: 'That did not work just now. Please try again.' };
}

/** Key figures for Home Assistant: same numbers as the website, without lists. */
function homeAssistantData_(rol) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ov = ss.getSheetByName('Overview') || ss.getSheets()[0];
  const v = ov.getRange('B1:B19').getValues().map(r => r[0]);
  const d = ov.getRange('B1:B19').getDisplayValues().map(r => r[0]);
  const o = {
    inleg: num_(v[2]), liveKoers: num_(v[3]), aantalBtc: num_(v[4]), waardeBtc: num_(v[5]),
    opgenomenBank: num_(v[6]), totaleWaarde: num_(v[7]), totaleWinstEur: num_(v[8]), totaleWinstPct: num_(v[9]),
    uithaal: uithaalInfo_(),
  };
  const st = uithaalStandServer_(o, o.liveKoers);
  const jaar = String(new Date().getFullYear());
  const zakgeldDitJaar = zakgeldLijst_(ss, String(d[1] || '').trim())
    .filter(x => String(x.datum || '').indexOf('-' + jaar) >= 0)
    .reduce((t, x) => t + (Number(x.eur) || 0), 0);
  return {
    rol: rol,
    inleg: o.inleg, koers: o.liveKoers, aantalBtc: o.aantalBtc, waardeBtc: o.waardeBtc,
    opgenomenBank: o.opgenomenBank, totaleWaarde: o.totaleWaarde, winstEur: o.totaleWinstEur, winstPct: o.totaleWinstPct,
    zakgeldDitJaar: Math.round(zakgeldDitJaar * 100) / 100,
    bijgewerkt: String(d[17] || '').trim(),
    syncFout: PropertiesService.getScriptProperties().getProperty('SYNC_FOUT') || '',
    seintje: st ? { bedrag: st.bedrag, grens: st.grens, over: st.over, grensKoers: st.grensKoers, fase: st.fase, verkoopKoers: st.verkoopKoers } : null,
  };
}

/** Menu BitCheck → Key for Home Assistant: shows the line for secrets.yaml once. */
function sleutelVoorHomeAssistant() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('Create a key for Home Assistant?',
    'Home Assistant gets its own key to view (not change anything). ' +
    'An earlier key for Home Assistant will stop working. You can always disconnect it on the main device under ⚙️.',
    ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  const api = ScriptApp.getService().getUrl() || '';
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(api)) { ui.alert('The address of the web app could not be determined.'); return; }
  const k = maakHomeAssistantSleutel_();
  if (k.error) { ui.alert(k.error); return; }
  const regel = 'bitcheck_url: "' + api + '?actie=ha&apparaat=' + k.apparaat + '&naam=Home%20Assistant&token=' + k.sleutel + '"';
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = HtmlService.createHtmlOutput(
    '<div style="font:15px/1.5 Arial,sans-serif;color:#111">' +
    '<p><b>Put this line in Home Assistant in the file <code>secrets.yaml</code></b> (config folder, for example with the File editor app). If there is already a line <code>bitcheck_url:</code>, replace it.</p>' +
    '<textarea readonly onclick="this.select()" style="width:100%;height:110px;font:12px monospace">' + esc(regel) + '</textarea>' +
    '<p>Then in Home Assistant: Settings → System → Restart.</p>' +
    '<p style="color:#555;font-size:13px">Do not share this line with anyone. It is not stored anywhere: if you close this window, simply create a new one later.</p></div>'
  ).setWidth(520).setHeight(340);
  ui.showModalDialog(html, 'Key for Home Assistant');
}

function maakWeekmailTekst_(ss, sheet, nu) {
  const tz = 'Europe/Amsterdam';
  const vandaag = Utilities.formatDate(nu, tz, 'dd-MM-yyyy');
  const inleg = Number(sheet.getRange('B3').getValue());
  const koers = Number(sheet.getRange('B4').getValue());
  const aantal = Number(sheet.getRange('B5').getValue());
  const winst = Number(sheet.getRange('B9').getValue());
  const winstPct = Number(sheet.getRange('B10').getValue());

  // Position a week ago (History tab: Date | Price | Total value | Profit EUR | Profit %)
  let vorige = null;
  const hist = ss.getSheetByName('History');
  if (hist && hist.getLastRow() >= 2) {
    const n = hist.getLastRow() - 1;
    const disp = hist.getRange(2, 1, n, 1).getDisplayValues().flat();
    const vals = hist.getRange(2, 1, n, 5).getValues();
    const weekTerug = Utilities.formatDate(new Date(nu.getTime() - 7 * 86400000), tz, 'dd-MM-yyyy');
    const i = disp.indexOf(weekTerug);
    if (i >= 0 && typeof vals[i][3] === 'number') vorige = { datum: weekTerug, koers: Number(vals[i][1]), winst: Number(vals[i][3]) };
  }

  const regels = [];
  regels.push('This is where things stand on Sunday ' + vandaag + ':');
  regels.push('');
  regels.push(winst >= 0
    ? 'We are ' + eurTekst_(winst) + ' in profit (' + pctTekst_(winstPct) + ' more than we put in).'
    : 'We are ' + eurTekst_(-winst) + ' at a loss (' + pctTekst_(-winstPct) + ' less than we put in).');
  if (vorige) {
    const verschil = winst - vorige.winst;
    regels.push('Compared with last week (' + vorige.datum + '): ' +
      (Math.abs(verschil) < 1 ? 'about the same.' : eurTekst_(Math.abs(verschil)) + (verschil > 0 ? ' better.' : ' worse.')));
  }
  regels.push('');
  regels.push('1 Bitcoin now costs ' + eurTekst_(koers) + (vorige && vorige.koers ? ' (last week ' + eurTekst_(vorige.koers) + ').' : '.'));

  // Pocket-money alert (chosen amount + margin)
  if (inleg && aantal) {
    const ins = uithaalInstelling_();
    const over = aantal * koers - inleg;
    const grensKoers = (inleg + ins.grens) / aantal;
    regels.push(over >= ins.grens
      ? 'Your Bitcoin is worth ' + eurTekst_(over) + ' more than the investment: you can take out ' + eurTekst_(ins.bedrag) + ' of pocket money.'
      : 'Until the alert for ' + eurTekst_(ins.bedrag) + ': ' + eurTekst_(ins.grens - over) + ' to go (at a price of about ' + eurTekst_(grensKoers) + ').');
  }

  // Pocket money this year
  const jaar = Utilities.formatDate(nu, tz, 'yyyy');
  const zakgeld = zakgeldLijst_(ss, sheet.getRange('B2').getDisplayValue())
    .filter(z => String(z.datum).slice(6, 10) === jaar)
    .reduce((t, z) => t + z.eur, 0);
  regels.push('Pocket money to the bank in ' + jaar + ': ' + eurTekst_(zakgeld) + '.');

  const a = koersAlarm_();
  if (a.boven || a.onder) {
    regels.push('');
    regels.push('Price alarm is on: ' + [a.boven ? 'above ' + eurTekst_(a.boven) : '', a.onder ? 'below ' + eurTekst_(a.onder) : ''].filter(String).join(' and ') + '.');
  }
  regels.push('');
  regels.push('Open the dashboard for the details.');

  return {
    onderwerp: 'Bitcoin weekly summary: ' + (winst >= 0 ? eurTekst_(winst) + ' in profit' : eurTekst_(-winst) + ' at a loss'),
    body: regels.join('\n'),
  };
}

// ===========================================================================
// Year-start reminder: on 1 January one e-mail with the value on that date (useful for a tax return,
// e.g. the Dutch Box 3). The value itself is already recorded automatically in 'Year Overview'.
// ===========================================================================
function stuurBox3Herinnering_(props, ss, nu) {
  const tz = 'Europe/Amsterdam';
  if (Utilities.formatDate(nu, tz, 'dd-MM') !== '01-01') return;
  if (isStilUur_(nu)) return; // not in the middle of New Year's night
  const jaar = Utilities.formatDate(nu, tz, 'yyyy');
  if (props.getProperty('BOX3_MAIL_JAAR') === jaar) return;
  const tekst = maakBox3Tekst_(ss, nu);
  if (!tekst) return;
  stuurMail_(tekst.onderwerp, tekst.body);
  props.setProperty('BOX3_MAIL_JAAR', jaar);
}

function maakBox3Tekst_(ss, nu) {
  const tz = 'Europe/Amsterdam';
  const sh = ss.getSheetByName('Year Overview');
  if (!sh || sh.getLastRow() < 2) return null;
  const peil = Utilities.formatDate(nu, tz, 'dd-MM-yyyy');
  const n = sh.getLastRow() - 1;
  const disp = sh.getRange(2, 1, n, 1).getDisplayValues().flat();
  const i = disp.lastIndexOf(peil);
  if (i < 0) return null;
  const r = sh.getRange(i + 2, 1, 1, 9).getValues()[0];
  // Date | BTC price | Hardware wallet | Exchange | Total | BTC value | Withdrawn | Total value | Note
  const btc = (x) => Number(x).toFixed(8);
  const eurSaldo = Number(PropertiesService.getScriptProperties().getProperty('EUR_SALDO_BITVAVO')) || 0;
  const body = [
    'Today is the start of a new year. The value of your Bitcoin on this date has been recorded automatically (useful for a tax return, e.g. the Dutch Box 3):',
    '',
    'Date: 1 January ' + Utilities.formatDate(nu, tz, 'yyyy'),
    'Price of 1 Bitcoin: ' + eurTekst_(r[1]),
    'Amount of Bitcoin: ' + btc(r[4]) + ' (hardware wallet ' + btc(r[2]) + ', ' + exchangeName_() + ' ' + btc(r[3]) + ')',
    'Value of the Bitcoin: ' + eurTekst_(r[5]),
    eurSaldo > 0 ? 'In addition there are ' + eurTekst_(eurSaldo) + ' in euros on ' + exchangeName_() + '.' : '',
    '',
    'Check your local tax rules to see whether and how you need this value.',
    'You can also find the amounts in the sheet, tab "Year Overview".',
  ].filter(x => x !== null).join('\n').replace(/\n\n\n/g, '\n\n');
  return { onderwerp: 'Value of your Bitcoin on 1 January ' + Utilities.formatDate(nu, tz, 'yyyy'), body: body };
}

// ===========================================================================
// "Dashboard" tab: the sheet as a backup for the website.
// Shows the same parts as the website (same data via
// bouwDashboardData_), plus a price chart since the start with the buys.
// Rewritten on every fetch round; do not edit by hand.
// A sheet cannot be live (every few seconds): the price is the one from the last fetch round.
// ===========================================================================
const DASH_TAB = 'Dashboard';
const DASH_KLEUR = { kop: '#7c4a1e', kopTekst: '#ffffff', vak: '#fbf3ea', plus: '#15803d', min: '#be123c', grijs: '#6b7280', lijn: '#e5e7eb', plusVlak: '#f0fdf4', minVlak: '#fff1f2' };

/** Menu BitCheck → Update Dashboard tab */
function werkDashboardBij() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/price?market=BTC-EUR', { muteHttpExceptions: true });
  const koers = res.getResponseCode() === 200 ? parseFloat(JSON.parse(res.getContentText()).price) : null;
  schrijfDashboardTab_(ss, koers, true);
}

/** Menu BitCheck → Set price alarm… */
function koersAlarmInstellen() {
  const ui = SpreadsheetApp.getUi();
  const a = koersAlarm_();
  const lees = (x) => { const n = Math.round(parseFloat(String(x || '').replace(/[€\s,]/g, ''))); return n > 0 && n < 100000000 ? n : null; };
  const vraag = (kant, huidig) => {
    const r = ui.prompt('Price alarm: ' + kant,
      'You get an e-mail when 1 Bitcoin goes ' + kant + ' this amount (in euros, for example 50000).\n' +
      'Now: ' + (huidig ? eurTekst_(huidig) : 'off') + '. Leave empty to switch the alarm off.', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return undefined;
    return lees(r.getResponseText());
  };
  const boven = vraag('above', a.boven);
  if (boven === undefined) return;
  const onder = vraag('below', a.onder);
  if (onder === undefined) return;
  const nieuw = {};
  if (boven) nieuw.boven = boven;
  if (onder) nieuw.onder = onder;
  PropertiesService.getScriptProperties().setProperty('KOERS_ALARM', JSON.stringify(nieuw));
  ui.alert('Price alarm', 'Saved. Above: ' + (boven ? eurTekst_(boven) : 'off') + ' · Below: ' + (onder ? eurTekst_(onder) : 'off') +
    '.\nThe alarm goes off once.', ui.ButtonSet.OK);
  werkDashboardBij();
}

function centTekst_(n) {
  const x = Number(n);
  const d = (Math.round(Math.abs(x) * 100) / 100).toFixed(2).split('.');
  return (x < 0 ? '-' : '') + '€ ' + d[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + d[1];
}
function btcTekst_(n) { return (Math.round(Number(n) * 1e8) / 1e8).toFixed(8) + ' BTC'; }
function datumNL_(t) { return Utilities.formatDate(t instanceof Date ? t : new Date(t), 'Europe/Amsterdam', 'd-M-yyyy'); }

/** Same calculation as uithaalStand() on the website. */
function uithaalStandServer_(o, koers) {
  if (!(o.aantalBtc > 0) || !(o.inleg > 0) || !(koers > 0)) return null;
  const u = o.uithaal || {};
  const bedrag = u.bedrag > 0 ? u.bedrag : (u.grens > 0 ? u.grens : UITHAAL_BEDRAG_EUR);
  const grens = u.grens > 0 ? u.grens : bedrag + uithaalMarge_(bedrag);
  const reset = u.reset > 0 ? u.reset : bedrag * UITHAAL_RESET_PCT;
  const daling = u.dalingPct > 0 ? u.dalingPct : UITHAAL_DALING_PCT;
  const over = o.aantalBtc * koers - o.inleg;
  const grensKoers = (o.inleg + grens) / o.aantalBtc;
  let fase = u.fase || (over >= grens ? 'klaar' : 'wacht');
  if (over < reset) fase = 'wacht';
  else if (fase === 'wacht' && over >= grens) fase = 'klaar';
  const piek = Math.max(u.piek || 0, koers);
  const verkoopKoers = Math.max(piek * (1 - daling), grensKoers);
  if (fase === 'klaar' && koers <= verkoopKoers && piek > grensKoers) fase = 'verkoop';
  return { bedrag: bedrag, grens: grens, daling: daling, over: over, grensKoers: grensKoers, fase: fase, piek: piek, verkoopKoers: verkoopKoers };
}

function schrijfDashboardTab_(ss, liveKoers, forceerGrafiek) {
  const data = bouwDashboardData_();
  const o = data.overzicht;
  const koers = liveKoers > 0 ? liveKoers : o.liveKoers;
  let sh = ss.getSheetByName(DASH_TAB);
  const nieuw = !sh;
  if (nieuw) sh = ss.insertSheet(DASH_TAB, 1);

  // 24 hours ago (like the website)
  let open24 = null;
  try {
    const t = UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/24h?market=BTC-EUR', { muteHttpExceptions: true });
    if (t.getResponseCode() === 200) open24 = parseFloat(JSON.parse(t.getContentText()).open) || null;
  } catch (e) { /* not a problem */ }

  const rijen = [];   // [A, B, C]
  const stijl = [];   // per row: 'titel' (title) | 'sub' | 'kop' (heading) | 'zin+' | 'zin-' (sentence) | 'rij' (row) | 'leeg' (empty) | 'tip'
  const add = (st, a, b, c) => { rijen.push([a == null ? '' : a, b == null ? '' : b, c == null ? '' : c]); stijl.push(st); };

  const winst = o.aantalBtc > 0 && koers > 0 && o.totaleWinstEur != null && o.liveKoers ? o.totaleWinstEur + o.aantalBtc * (koers - o.liveKoers) : o.totaleWinstEur;
  const waarde = o.inleg != null && winst != null ? o.inleg + winst : o.totaleWaarde;

  add('titel', 'BitCheck');
  add('sub', 'Updated ' + Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'd-M-yyyy HH:mm') + ' · refreshes by itself every 5 to 10 minutes · same figures as the website');
  if (o.syncFout) add('tip', '⚠️ Fetching from ' + exchangeName_() + ' did not work last time: ' + o.syncFout);
  add('leeg');

  add('kop', 'How are we doing?');
  if (winst != null && Math.round(winst) !== 0) add(winst > 0 ? 'zin+' : 'zin-', winst > 0 ? 'We are ' + eurTekst_(winst) + ' in profit' : 'We are ' + eurTekst_(-winst) + ' at a loss');
  else add('zin+', winst != null ? 'We are exactly break-even' : 'No data yet');
  add('rij', 'What we put in', centTekst_(o.inleg || 0));
  add('rij', 'What it is worth now', centTekst_(waarde || 0), 'Bitcoin + what has already been withdrawn');
  if (winst != null && o.inleg) add(winst >= 0 ? 'rij+' : 'rij-', 'Difference', (winst >= 0 ? '+' : '') + centTekst_(winst), pctTekst_(winst / o.inleg) + (winst >= 0 ? ' more' : ' less') + ' than the investment');
  add('leeg');

  add('kop', 'What is it made of?');
  if (o.trezorBtc != null && o.aantalBtc != null) {
    const bv = Math.max(0, o.aantalBtc - o.trezorBtc);
    add('rij', 'Bitcoin on the hardware wallet (safe)', centTekst_(o.trezorBtc * koers), btcTekst_(o.trezorBtc));
    add('rij', 'Bitcoin on ' + exchangeName_(), centTekst_(bv * koers), btcTekst_(bv));
  }
  add('rij', 'Already withdrawn (bank + euros on ' + exchangeName_() + ')', centTekst_(o.opgenomenBank || 0));
  if (o.kosten && o.kosten.totaal) add('rij', 'Fees paid to ' + exchangeName_(), centTekst_(o.kosten.totaal), o.kosten.aantal + ' times');
  add('leeg');

  add('kop', 'The Bitcoin price');
  add('rij', '1 Bitcoin now costs', centTekst_(koers), 'price from the last fetch round');
  if (open24) {
    const d = koers - open24;
    add(d >= 0 ? 'rij+' : 'rij-', 'Last 24 hours', (d >= 0 ? '▲ ' : '▼ ') + pctTekst_(Math.abs(d / open24)), (d >= 0 ? 'up' : 'down') + ' by ' + eurTekst_(Math.abs(d)));
  }
  if (o.marktsignaal) add('lang', 'Market signal (a tool, not advice)', o.marktsignaal);
  add('leeg');

  const st = uithaalStandServer_(o, koers);
  const quitte = o.aantalBtc > 0 && o.inleg != null ? (o.inleg - (o.opgenomenBank || 0)) / o.aantalBtc : null;
  if (st && quitte) {
    add('kop', 'At what price…?');
    const grensRij = (titel, g) => {
      const ok = koers >= g;
      add(ok ? 'rij+' : 'rij', titel, eurTekst_(g), ok ? '✓ Already reached' : eurTekst_(g - koers) + ' higher to go (' + pctTekst_(g / koers - 1) + ')');
    };
    grensRij('In profit from', quitte);
    grensRij('Take out ' + eurTekst_(st.bedrag) + ' from', st.grensKoers);
    add('leeg');

    add('kop', 'Alert at ' + eurTekst_(st.bedrag) + ' profit (+ ' + eurTekst_(st.grens - st.bedrag) + ' margin)');
    if (st.fase === 'verkoop') {
      const bedrag = st.over >= st.bedrag ? st.bedrag : Math.max(0, Math.floor(st.over / 10) * 10);
      add('zin+', '💶 Sell now: take out ' + eurTekst_(bedrag));
      add('tip', 'The price is dropping from the peak (' + eurTekst_(st.piek) + '). Sell ' + eurTekst_(bedrag) + ' worth of Bitcoin on ' + exchangeName_() + ' and transfer the euros to the bank.');
    } else if (st.fase === 'klaar') {
      add('zin+', '✅ You can take out ' + eurTekst_(st.bedrag));
      add('rij', 'Highest price', eurTekst_(st.piek));
      add('rij', '"Sell now" alert at', eurTekst_(st.verkoopKoers), pctTekst_(st.daling) + ' below the highest price');
      add('tip', 'Tip: wait a little. As long as the price rises, it only gets more. You may also take out ' + eurTekst_(st.bedrag) + ' right now.');
    } else {
      add('rij', 'Worth more than the investment now', st.over > 0 ? eurTekst_(st.over) : '€ 0', 'of ' + eurTekst_(st.grens));
      add('rij', 'Still to go', eurTekst_(Math.max(0, st.grens - st.over)), 'at ± ' + eurTekst_(st.grensKoers) + ' per Bitcoin (then e-mail)');
    }
    add('leeg');
  }

  add('kop', 'Pocket money');
  const zak = (o.zakgeld || []).map(function (z) { return { d: z.datum, eur: Number(z.eur) || 0 }; });
  const jaar = Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'yyyy');
  const ditJaar = zak.filter(function (z) { return String(z.d).split(' ')[0].split('-')[2] === jaar; }).reduce(function (t, z) { return t + z.eur; }, 0);
  add('rij', 'To the bank this year (' + jaar + ')', centTekst_(ditJaar));
  add('rij', 'Total to the bank', centTekst_(zak.reduce(function (t, z) { return t + z.eur; }, 0)), 'since the start');
  if (o.eurSaldoBitvavo > 0.005) add('tip', '💡 There is still ' + centTekst_(o.eurSaldoBitvavo) + ' in your account on ' + exchangeName_() + ' (sold, not yet sent to the bank).');
  zak.slice().reverse().slice(0, 5).forEach(function (z) { add('rij', '   ' + String(z.d).split(' ')[0], '+' + centTekst_(z.eur)); });
  if (o.jaardoel > 0) {
    add(ditJaar >= o.jaardoel ? 'rij+' : 'rij', 'Goal for ' + jaar, centTekst_(o.jaardoel),
      ditJaar >= o.jaardoel ? '🎉 Goal reached!' : centTekst_(o.jaardoel - ditJaar) + ' to go');
  }
  add('leeg');

  add('kop', 'Bitcoin sold');
  const vk = (o.verkopen || []).slice().sort(function (a, b) { return String(b.datum).split(' ')[0].split('-').reverse().join('') < String(a.datum).split(' ')[0].split('-').reverse().join('') ? -1 : 1; });
  if (!vk.length) add('rij', 'Nothing sold yet.');
  else {
    const totNetto = vk.reduce(function (t, v) { return t + (v.netto || 0); }, 0);
    add('rij', vk.length === 1 ? 'Sold once' : 'Sold ' + vk.length + ' times', '+' + centTekst_(totNetto), 'received after fees');
    vk.slice(0, 5).forEach(function (v) {
      add('rij', '   ' + v.datum, '+' + centTekst_(v.netto), btcTekst_(v.btc) + (v.koers ? ' at ' + eurTekst_(v.koers) : ''));
    });
  }
  add('leeg');

  add('kop', 'Price alarm');
  const a = o.koersAlarm || {};
  add('rij', 'E-mail when the price is above', a.boven ? eurTekst_(a.boven) : 'off', a.boven ? pctTekst_(Math.abs(a.boven / koers - 1)) + ' ' + (a.boven >= koers ? 'up' : 'down') + ' to go' : '');
  add('rij', 'E-mail when the price is below', a.onder ? eurTekst_(a.onder) : 'off', a.onder ? pctTekst_(Math.abs(a.onder / koers - 1)) + ' ' + (a.onder >= koers ? 'up' : 'down') + ' to go' : '');
  add('tip', 'Set it: menu BitCheck → Set price alarm…. The alarm goes off once.');
  add('leeg');

  add('kop', '🛡️ Stay safe');
  add('tip', 'Your exchange, the bank or "the police" never call, e-mail or text to ask for your password, codes or the words of your hardware wallet (the recovery phrase). Nor to move Bitcoin somewhere "safe".');
  add('tip', 'Get a question like that? Hang up or do not reply, and first call someone you trust.');
  add('leeg');
  add('kop', 'Connected devices');
  const app = data.apparaten || [];
  if (!app.length) add('rij', 'No device seen yet', '', 'counts from the moment a device opens the dashboard');
  app.forEach(x => add('rij', (x.naam || 'Unknown device') + (x.hoofd ? ' (main device)' : ''),
    x.wacht ? 'waiting to be linked' : 'last opened', x.wacht ? '' : Utilities.formatDate(new Date(x.laatst), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm')));
  add('tip', 'Disconnect a device: on the main device under ⚙️ → Disconnect. Disconnect everything at once: menu BitCheck → Create new access code (then link all devices again).');
  add('leeg');
  add('kop', 'E-mails that come by themselves');
  const overdag = STIL_TOT + ':00–' + STIL_VAN + ':00', nacht = 'at night kept until ' + STIL_TOT + ':00';
  add('rij', 'Alert ' + eurTekst_(uithaalInstelling_().bedrag) + ' / "sell now"', 'right away', 'also at night');
  add('rij', 'Big price move (' + Math.round(BEWEGING_PCT * 100) + '% in an hour)', overdag, nacht);
  add('rij', 'Price alarm, sale, outage', overdag, nacht);
  add('rij', 'Weekly summary', 'Sunday', 'after 10:00');
  add('rij', 'Year-start value', '1 January', 'after ' + STIL_TOT + ':00');
  add('rij', 'Is the hardware-wallet balance still right?', '2 January', 'after ' + STIL_TOT + ':00');
  add('rij', 'Backup of this sheet', 'Sunday', 'attached to the weekly summary');
  if (data.box3 && data.box3.length) {
    const b = data.box3[data.box3.length - 1];
    add('leeg');
    add('kop', 'Year-start value (for a tax return)');
    add('rij', 'Value on ' + b.peildatum, centTekst_(b.totaleWaarde || b.waardeBtc || 0), 'see tab Year Overview');
  }

  // ---- write ----
  const n = rijen.length;
  const oud = Math.max(sh.getMaxRows(), n);
  sh.getRange(1, 1, oud, 3).clear();
  sh.getRange(1, 1, oud, 3).breakApart();
  sh.getRange(1, 1, oud, 3).setNumberFormat('@'); // keep as text (otherwise Sheets turns '€ 0' into a number)
  sh.getRange(1, 1, n, 3).setValues(rijen)
    .setFontFamily('Roboto').setFontSize(12).setVerticalAlignment('middle').setFontColor('#111827');
  sh.getRange(1, 2, n, 1).setHorizontalAlignment('right').setFontWeight('bold');
  sh.getRange(1, 3, n, 1).setFontColor(DASH_KLEUR.grijs).setFontSize(11);
  stijl.forEach(function (s, i) {
    const r = sh.getRange(i + 1, 1, 1, 3);
    if (s === 'titel') { r.merge().setFontSize(24).setFontWeight('bold').setFontColor(DASH_KLEUR.kop); sh.setRowHeight(i + 1, 44); }
    else if (s === 'sub') { r.merge().setFontSize(10).setFontColor(DASH_KLEUR.grijs).setFontWeight('normal'); }
    else if (s === 'kop') { r.merge().setBackground(DASH_KLEUR.kop).setFontColor(DASH_KLEUR.kopTekst).setFontWeight('bold').setFontSize(13); sh.setRowHeight(i + 1, 30); }
    else if (s === 'zin+' || s === 'zin-') { r.merge().setFontSize(18).setFontWeight('bold').setHorizontalAlignment('left').setFontColor(s === 'zin+' ? DASH_KLEUR.plus : DASH_KLEUR.min).setBackground(s === 'zin+' ? DASH_KLEUR.plusVlak : DASH_KLEUR.minVlak); sh.setRowHeight(i + 1, 38); }
    else if (s === 'tip') { r.merge().setWrap(true).setFontSize(11).setFontWeight('normal').setFontColor('#374151').setBackground('#fffbeb').setHorizontalAlignment('left'); sh.setRowHeight(i + 1, 36); }
    else if (s === 'lang') {
      sh.getRange(i + 1, 2, 1, 2).merge().setHorizontalAlignment('left').setWrap(true);
      r.setBorder(null, null, true, null, null, null, DASH_KLEUR.lijn, SpreadsheetApp.BorderStyle.SOLID);
      sh.setRowHeight(i + 1, 30);
    }
    else if (s === 'rij' || s === 'rij+' || s === 'rij-') {
      r.setBorder(null, null, true, null, null, null, DASH_KLEUR.lijn, SpreadsheetApp.BorderStyle.SOLID);
      if (s !== 'rij') sh.getRange(i + 1, 2).setFontColor(s === 'rij+' ? DASH_KLEUR.plus : DASH_KLEUR.min);
      sh.setRowHeight(i + 1, 26);
    } else sh.setRowHeight(i + 1, 12);
  });
  if (nieuw) {
    sh.setColumnWidth(1, 300); sh.setColumnWidth(2, 170); sh.setColumnWidth(3, 300); sh.setColumnWidth(4, 24);
    sh.setHiddenGridlines(true);
  }

  try { schrijfDashboardGrafiek_(sh, data, koers, forceerGrafiek); } catch (e) { Logger.log('Dashboard chart failed: ' + e); }
}

/**
 * Price chart since the start, to the right of the summary. Data in the hidden columns H:K
 * (Date | Price | Bought | Sold). The daily prices are fetched at most once an hour;
 * the last point gets the current price on every round.
 */
function schrijfDashboardGrafiek_(sh, data, koers, forceer) {
  const props = PropertiesService.getScriptProperties();
  const o = data.overzicht;
  const p = String(o.startDatum || '').split('-').map(Number);
  const start = p.length === 3 && p[2] > 2000 ? new Date(p[2], p[1] - 1, p[0]) : new Date(Date.now() - 365 * 86400000);
  let rijen = null;
  const vorige = Number(props.getProperty('DASH_GRAFIEK_TIJD') || 0);
  if (forceer || Date.now() - vorige > 3600000 || sh.getRange('H2').isBlank()) {
    const url = 'https://api.bitvavo.com/v2/BTC-EUR/candles?interval=1d&limit=1440&start=' + (start.getTime() - 3 * 86400000);
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return;
    const candles = JSON.parse(res.getContentText()).map(function (c) { return [Number(c[0]), parseFloat(c[4])]; }).sort(function (x, y) { return x[0] - y[0]; });
    if (!candles.length) return;

    // Buys and sells from the Transactions tab (also through the simple buy/sell button)
    const dag = function (t) { return Utilities.formatDate(new Date(t), 'Europe/Amsterdam', 'yyyy-MM-dd'); };
    const gekocht = {}, verkocht = {};
    const tr = sh.getParent().getSheetByName('Transactions');
    if (tr && tr.getLastRow() > 1) {
      tr.getRange(2, 1, tr.getLastRow() - 1, 4).getValues().forEach(function (r) {
        if (!(r[0] instanceof Date) || !(Number(r[3]) > 0)) return;
        if (String(r[1]) === 'Buy') gekocht[dag(r[0])] = Number(r[3]);
        if (String(r[1]) === 'Sell') verkocht[dag(r[0])] = Number(r[3]);
      });
    }
    // The start itself (the first buy is often not in Transactions): price of that day
    const startDag = dag(start);
    const heeftStart = Object.keys(gekocht).some(function (k) { return Math.abs(new Date(k) - new Date(startDag)) <= 86400000; });

    rijen = candles.map(function (c) {
      const d = dag(c[0]);
      let k = gekocht[d] || null;
      if (!k && !heeftStart && d === startDag) k = c[1];
      return [new Date(c[0]), c[1], k, verkocht[d] || null];
    });
    props.setProperty('DASH_GRAFIEK_TIJD', String(Date.now()));
  }

  const kopRij = [['Date', 'Price', 'Bought', 'Sold']];
  if (rijen) {
    sh.getRange('H:K').clearContent();
    sh.getRange(1, 8, 1, 4).setValues(kopRij);
    sh.getRange(2, 8, rijen.length, 4).setValues(rijen);
    sh.getRange(2, 8, rijen.length, 1).setNumberFormat('d mmm yyyy');
    sh.getRange(2, 9, rijen.length, 3).setNumberFormat('€ #,##0');
  }
  const laatste = sh.getRange('H:H').getValues().filter(function (r) { return r[0] !== ''; }).length;
  if (laatste < 2) return;
  if (koers > 0) sh.getRange(laatste, 9).setValue(koers); // last point = current price

  const bereik = sh.getRange(1, 8, laatste, 4);
  const grafieken = sh.getCharts();
  const titel = 'The price since the start (' + datumNL_(start) + ') · blue dot = bought, orange = sold';
  if (grafieken.length && !rijen) return; // only the last point changed
  grafieken.forEach(function (g) { sh.removeChart(g); });
  const prijzen = sh.getRange(2, 9, laatste - 1, 3).getValues().reduce(function (t, r) { return t.concat(r); }, []).filter(function (x) { return typeof x === 'number' && x > 0; });
  const lo = Math.min.apply(null, prijzen), hi = Math.max.apply(null, prijzen);
  const stap = Math.pow(10, Math.floor(Math.log10(Math.max(hi - lo, 1000)))); // round limits, not from € 0
  const eerste = Number(sh.getRange(2, 9).getValue());
  const lijnKleur = koers > 0 && eerste > 0 && koers < eerste ? '#be123c' : '#15803d'; // red when the price is lower than at the start
  const grafiek = sh.newChart()
    .asLineChart()
    .addRange(bereik)
    .setHiddenDimensionStrategy(Charts.ChartHiddenDimensionStrategy.SHOW_BOTH) // data is in hidden columns
    .setNumHeaders(1)
    .setPosition(1, 5, 10, 10)
    .setOption('title', titel)
    .setOption('titleTextStyle', { fontSize: 14, bold: true, color: '#111827' })
    .setOption('legend', { position: 'bottom' })
    .setOption('width', 760)
    .setOption('height', 440)
    .setOption('curveType', 'none')
    .setOption('vAxis', { format: '€ #,##0', gridlines: { color: '#e5e7eb' }, viewWindow: { min: Math.floor(lo * 0.98 / stap) * stap, max: Math.ceil(hi * 1.02 / stap) * stap } })
    .setOption('hAxis', { format: 'MMM yyyy' })
    .setOption('series', {
      0: { color: lijnKleur, lineWidth: 3, pointSize: 0 },
      1: { color: '#1d4ed8', lineWidth: 0, pointSize: 11 },
      2: { color: '#b45309', lineWidth: 0, pointSize: 11 },
    })
    .setOption('interpolateNulls', false)
    .build();
  sh.insertChart(grafiek);
  sh.hideColumns(8, 4);
}
