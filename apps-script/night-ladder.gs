/**
 * Night Ladder: in the evening limit sell orders above the investment, gone again in the morning.
 *
 * Rule: the investment (Overview!B3, never lower than NIGHT_LADDER_MIN_INVESTMENT_EUR) always stays in Bitcoin
 * (hardware wallet + Bitvavo). Only the profit above it is sold in steps (NACHTLADDER_STAPPEN, EUR gross):
 *  - ±21:00 plaatsNachtladder()  → limit orders (postOnly, GTC), only when there is no open sell order
 *  - ±07:30 annuleerNachtladder() → cancel the ladder's orders that are still open
 *
 * Testing safely: Script Property DRY_RUN is on by default (missing = 'true'). Then it only
 * logs what would happen; no new order goes to Bitvavo. Real orders that the ladder placed
 * earlier (NACHTLADDER_ORDERS) ARE cancelled in the morning: setting DRY_RUN back to true is
 * a way to stop, and then the last ladder must not stay open.
 *
 * Setup (once):
 *  1. Bitvavo → Settings → API: create a NEW key with only "View" + "Trade"
 *     (NEVER "Withdraw"). The existing key stays "View" only.
 *  2. Apps Script → Project Settings → Script Properties: BITVAVO_TRADE_API_KEY,
 *     BITVAVO_TRADE_API_SECRET, BITVAVO_OPERATOR_ID (a number of your own, e.g. 1001) and DRY_RUN = true.
 *  3. Menu BitCheck → Night Ladder: place: check in Executions (Logger) which orders it would create.
 *  4. If it is right: DRY_RUN = false and menu BitCheck → Night Ladder: activate triggers (21:00 / 07:30).
 *  Times: NACHTLADDER_PLAATS_UUR/_MIN and NACHTLADDER_ANNULEER_UUR/_MIN below (Google starts within ±15 min).
 *  After changing a time: choose the menu item again (it replaces the old triggers).
 */

// The investment comes from the sheet (Overview!B3), so buying more counts automatically. Safety net: never
// lower than this amount (an empty or misread cell must never make the ladder sell earlier).
const NACHTLADDER_INLEG_MIN_EUR = Number(PropertiesService.getScriptProperties().getProperty('NIGHT_LADDER_MIN_INVESTMENT_EUR') || 0) || 0; // Script Property
const NACHTLADDER_STAPPEN = [200, 300, 500, 300];
const NACHTLADDER_MIN_EUR = 5;            // Bitvavo: minimum order value (minOrderInQuoteAsset)
const NACHTLADDER_MIN_BTC = 0.00011272;   // Bitvavo: minimum amount (minOrderInBaseAsset), fetched live
const NACHTLADDER_MARKT = 'BTC-EUR';
// Times (Europe/Amsterdam). Google starts a daily trigger within ±15 minutes of this moment.
const NACHTLADDER_PLAATS_UUR = 21, NACHTLADDER_PLAATS_MIN = 0;       // before bedtime
const NACHTLADDER_ANNULEER_UUR = 7, NACHTLADDER_ANNULEER_MIN = 30;   // around getting up
const nlTijd_ = (u, m) => ('0' + u).slice(-2) + ':' + ('0' + m).slice(-2);

/**
 * Pure calculation (no API): the ladder with limit prices and amounts.
 * After each step (remaining total BTC × limit price) ≈ the investment: the investment stays.
 * Stops safely when the Bitvavo pot is too small or a step falls below the minimum.
 * Skips a step (without selling) when the limit price is not above the live price.
 *
 * @return {{orders: Array<{stap:number, winstStap:number, limietPrijs:number, aantalBtc:number, eurBruto:number}>,
 *           overgeslagen: Array<{stap:number, reden:string}>}}
 */
function berekenNachtladder(totaalBtc, bitvavoBeschikbaarBtc, inlegEur, stappenEur, liveKoers, minBtc) {
  const orders = [], overgeslagen = [];
  let restTotaal = Number(totaalBtc), restBitvavo = Number(bitvavoBeschikbaarBtc);
  const min = Number(minBtc) > 0 ? Number(minBtc) : NACHTLADDER_MIN_BTC;
  if (!(restTotaal > 0) || !(restBitvavo > 0) || !(inlegEur > 0)) return { orders: orders, overgeslagen: overgeslagen };
  for (let i = 0; i < stappenEur.length; i++) {
    const winstStap = Number(stappenEur[i]);
    const limietPrijs = Math.round((inlegEur + winstStap) / restTotaal);
    const aantalBtc = Number((winstStap / limietPrijs).toFixed(8));
    if (!(winstStap >= NACHTLADDER_MIN_EUR) || !(aantalBtc >= min)) {
      overgeslagen.push({ stap: i + 1, reden: 'below the Bitvavo minimum' }); break;
    }
    if (aantalBtc > restBitvavo) {
      overgeslagen.push({ stap: i + 1, reden: 'not enough BTC on Bitvavo' }); break;
    }
    if (liveKoers > 0 && limietPrijs <= liveKoers) {
      overgeslagen.push({ stap: i + 1, reden: 'limit price not above the live price' }); continue;
    }
    orders.push({ stap: i + 1, winstStap: winstStap, limietPrijs: limietPrijs, aantalBtc: aantalBtc,
      eurBruto: Math.round(aantalBtc * limietPrijs * 100) / 100 });
    restTotaal -= aantalBtc;
    restBitvavo -= aantalBtc;
  }
  return { orders: orders, overgeslagen: overgeslagen };
}

/** HMAC-SHA256 (hex) per Bitvavo v2: timestamp + METHOD + path (with /v2 and query) + body. */
function bitvavoHandtekening_(timestamp, method, path, bodyString, apiSecret) {
  const tekst = String(timestamp) + method + path + (bodyString || '');
  return Utilities.computeHmacSha256Signature(tekst, apiSecret)
    .map(function (b) { return ('0' + (b & 0xFF).toString(16)).slice(-2); }).join('');
}

/** GET/POST/DELETE to Bitvavo with signature. Throws on any status other than 200. */
function bitvavoPrivateRequest_(method, path, bodyObj, apiKey, apiSecret) {
  const m = String(method).toUpperCase();
  if (['GET', 'POST', 'DELETE'].indexOf(m) < 0) throw new Error('Method not supported: ' + method);
  const timestamp = Date.now().toString();
  const body = bodyObj && m === 'POST' ? JSON.stringify(bodyObj) : '';
  const options = {
    method: m.toLowerCase(),
    headers: {
      'Bitvavo-Access-Key': apiKey,
      'Bitvavo-Access-Signature': bitvavoHandtekening_(timestamp, m, path, body, apiSecret),
      'Bitvavo-Access-Timestamp': timestamp,
      'Bitvavo-Access-Window': '10000',
    },
    contentType: 'application/json',
    muteHttpExceptions: true,
  };
  if (body) options.payload = body;
  const res = UrlFetchApp.fetch('https://api.bitvavo.com' + path, options);
  const code = res.getResponseCode(), tekst = res.getContentText();
  if (code !== 200) throw new Error('Bitvavo API error (' + code + ') on ' + m + ' ' + path.split('?')[0] + ': ' + tekst);
  return tekst ? JSON.parse(tekst) : {};
}

/** Trading key (separate properties), otherwise the existing key. */
function nachtladderSleutels_() {
  const p = PropertiesService.getScriptProperties();
  const key = p.getProperty('BITVAVO_TRADE_API_KEY') || p.getProperty('BITVAVO_API_KEY');
  const secret = p.getProperty('BITVAVO_TRADE_API_SECRET') || p.getProperty('BITVAVO_API_SECRET');
  if (!key || !secret) throw new Error('Set BITVAVO_TRADE_API_KEY and BITVAVO_TRADE_API_SECRET first (Script Properties).');
  return { key: key, secret: secret };
}

/** DRY_RUN is on unless the property is exactly 'false'. */
function nachtladderDryRun_() {
  return String(PropertiesService.getScriptProperties().getProperty('DRY_RUN') || 'true').trim().toLowerCase() !== 'false';
}

function nachtladderOperatorId_() {
  const n = Number(PropertiesService.getScriptProperties().getProperty('BITVAVO_OPERATOR_ID') || 1);
  return n > 0 ? Math.floor(n) : 1;
}

/** Investment from Overview!B3. Throws (then nothing is placed) if it is not a valid amount. */
function nachtladderInleg_() {
  const ov = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Overview');
  if (!ov) throw new Error('Overview tab not found: investment unknown, nothing was placed.');
  const w = ov.getRange('B3').getValue();
  const inleg = typeof w === 'number' ? w : (typeof num_ === 'function' ? num_(w) : Number(w));
  if (!(inleg > 0)) throw new Error('The investment in Overview!B3 is not a valid amount (' + w + '): nothing was placed.');
  if (inleg < NACHTLADDER_INLEG_MIN_EUR) {
    nachtladderLog_('Investment in the sheet (€ ' + inleg + ') is lower than the safety net: the ladder uses € ' + NACHTLADDER_INLEG_MIN_EUR + '.');
    return NACHTLADDER_INLEG_MIN_EUR;
  }
  return Math.round(inleg * 100) / 100;
}

/**
 * Protection against an outdated hardware-wallet number: HARDWARE_WALLET_BTC is a fixed number. If BTC is sent
 * to Bitvavo (e.g. from the hardware wallet), the script counts it twice and the ladder would sell too
 * cheaply. So: every BTC deposit on Bitvavo after NACHTLADDER_STORTING_OK (ms) stops the ladder until the
 * user confirms through menu BitCheck → "Night Ladder: BTC deposit processed" that the number is right.
 * First time (property missing): count from now. If fetching fails: also place nothing.
 * @return {Array<{tijd:number, btc:number}>} deposits that have not been confirmed yet
 */
function nachtladderNieuweStortingen_(s) {
  const props = PropertiesService.getScriptProperties();
  const ok = Number(props.getProperty('NACHTLADDER_STORTING_OK') || 0);
  if (!(ok > 0)) { props.setProperty('NACHTLADDER_STORTING_OK', String(Date.now())); return []; }
  const lijst = bitvavoPrivateRequest_('GET', '/v2/depositHistory?symbol=BTC&start=' + (ok + 1), null, s.key, s.secret) || [];
  return lijst
    .filter(function (d) { return d && (!d.symbol || d.symbol === 'BTC') && Number(d.timestamp) > ok; })
    .map(function (d) { return { tijd: Number(d.timestamp), btc: Number(d.amount) || 0 }; });
}

/** Menu: the BTC deposit has been processed (hardware-wallet number is right again); the ladder may place again. */
function nachtladderStortingVerwerkt() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('NACHTLADDER_STORTING_OK', String(Date.now()));
  props.deleteProperty('NACHTLADDER_STORTING_GEMELD');
  const msg = 'Confirmed: BTC deposits so far have been processed. The Night Ladder will place orders again tonight. ' +
    'Hardware-wallet number in the script: ' + (typeof TREZOR_BTC === 'number' ? TREZOR_BTC : '?') + ' BTC.';
  nachtladderLog_(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* not started from the sheet */ }
}

/** Open sell orders on BTC-EUR. */
function nachtladderOpenVerkopen_(s) {
  const lijst = bitvavoPrivateRequest_('GET', '/v2/ordersOpen?market=' + NACHTLADDER_MARKT, null, s.key, s.secret) || [];
  return lijst.filter(function (o) { return o && o.side === 'sell'; });
}

function nachtladderLog_(tekst) { Logger.log('[Night Ladder] ' + tekst); console.log('[Night Ladder] ' + tekst); }

/** The Night Ladder only works with Bitvavo (order rules, operatorId, deposit check). */
function nachtladderAlleenBitvavo_() {
  const a = String(PropertiesService.getScriptProperties().getProperty('EXCHANGE') || 'bitvavo').trim().toLowerCase();
  if (a === 'bitvavo') return true;
  nachtladderLog_('The Night Ladder only works with Bitvavo (EXCHANGE = ' + a + '). Nothing was placed.');
  return false;
}
/** Evening (trigger, ±21:00) or menu: place the ladder. */
function plaatsNachtladder() {
  if (!nachtladderAlleenBitvavo_()) return;
  const slot = LockService.getDocumentLock() || LockService.getScriptLock();
  if (!slot.tryLock(20000)) { nachtladderLog_('Night Ladder already running; skipped this time.'); return; }
  const dry = nachtladderDryRun_();
  let fout = null;
  try {
    const s = nachtladderSleutels_();
    const inleg = nachtladderInleg_();
    const stortingen = nachtladderNieuweStortingen_(s);
    if (stortingen.length) {
      const btcIn = stortingen.reduce(function (t, d) { return t + d.btc; }, 0);
      const tekst = 'BTC was sent to Bitvavo (' + stortingen.length + ' deposit(s), ' + btcIn.toFixed(8) + ' BTC in total). ' +
        'If it came from the hardware wallet, the hardware-wallet number in the script (' + (typeof TREZOR_BTC === 'number' ? TREZOR_BTC : '?') +
        ' BTC) is no longer right and the ladder would sell too cheaply.';
      if (!dry) {
        nachtladderLog_(tekst + ' Nothing placed.');
        const laatste = Math.max.apply(null, stortingen.map(function (d) { return d.tijd; }));
        const props = PropertiesService.getScriptProperties();
        if (Number(props.getProperty('NACHTLADDER_STORTING_GEMELD') || 0) < laatste && typeof stuurMail_ === 'function') {
          stuurMail_('BitCheck: Night Ladder paused (BTC deposit)', tekst + '\n\n' +
            'The Night Ladder places no orders until this is resolved:\n' +
            '1. Set the Script Property HARDWARE_WALLET_BTC to what is really on the hardware wallet now.\n' +
            '2. Then choose menu BitCheck → "Night Ladder: BTC deposit processed" in the sheet.');
          props.setProperty('NACHTLADDER_STORTING_GEMELD', String(laatste));
        }
        return;
      }
      nachtladderLog_('DRY_RUN: ' + tekst + ' For real nothing would be placed now; the calculation below is for checking.');
    }
    const open = nachtladderOpenVerkopen_(s);
    if (open.length) {
      if (!dry) {
        nachtladderLog_('There are already ' + open.length + ' open sell order(s): nothing placed.');
        return;
      }
      // Dry run: calculate and log anyway, so the ladder can be checked (nothing goes to Bitvavo anyway).
      nachtladderLog_('DRY_RUN: there are already ' + open.length + ' open sell order(s). For real (DRY_RUN = false) nothing would be placed now; the calculation below is for checking.');
    }
    const ticker = JSON.parse(UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/price?market=' + NACHTLADDER_MARKT).getContentText());
    const liveKoers = Number(ticker.price);
    if (!(liveKoers > 0)) throw new Error('No valid price from Bitvavo.');
    let minBtc = NACHTLADDER_MIN_BTC;
    try {
      const markt = JSON.parse(UrlFetchApp.fetch('https://api.bitvavo.com/v2/markets?market=' + NACHTLADDER_MARKT).getContentText());
      if (Number(markt.minOrderInBaseAsset) > 0) minBtc = Number(markt.minOrderInBaseAsset);
    } catch (e) { /* keep the default */ }
    const saldi = bitvavoPrivateRequest_('GET', '/v2/balance?symbol=BTC', null, s.key, s.secret) || [];
    const btc = saldi.filter(function (x) { return x.symbol === 'BTC'; })[0] || {};
    const beschikbaar = Number(btc.available) || 0;
    const totaal = (typeof TREZOR_BTC === 'number' ? TREZOR_BTC : 0) + beschikbaar + (Number(btc.inOrder) || 0);

    const ladder = berekenNachtladder(totaal, beschikbaar, inleg, NACHTLADDER_STAPPEN, liveKoers, minBtc);
    nachtladderLog_((dry ? 'DRY_RUN: ' : '') + 'price € ' + liveKoers + ', investment € ' + inleg + ', total ' + totaal.toFixed(8) + ' BTC, on Bitvavo ' + beschikbaar.toFixed(8) + ' BTC.');
    ladder.orders.forEach(function (o) {
      nachtladderLog_('Step ' + o.stap + ': sell ' + o.aantalBtc.toFixed(8) + ' BTC at € ' + o.limietPrijs + ' (≈ € ' + o.eurBruto.toFixed(2) + ' gross)');
    });
    ladder.overgeslagen.forEach(function (o) { nachtladderLog_('Step ' + o.stap + ' skipped: ' + o.reden + '.'); });
    if (dry) { nachtladderLog_('DRY_RUN is on: nothing was sent to Bitvavo.'); return; }

    const geplaatst = [];
    try {
      ladder.orders.forEach(function (o) {
        const r = bitvavoPrivateRequest_('POST', '/v2/order', {
          market: NACHTLADDER_MARKT, side: 'sell', orderType: 'limit',
          amount: o.aantalBtc.toFixed(8), price: String(o.limietPrijs),
          timeInForce: 'GTC', postOnly: true, operatorId: nachtladderOperatorId_(),
        }, s.key, s.secret);
        if (r && r.orderId) geplaatst.push(r.orderId);
        nachtladderLog_('Placed: step ' + o.stap + ' (order ' + (r && r.orderId) + ').');
      });
    } finally {
      // Also on an error halfway: remember the orders already placed, so the morning trigger cancels them.
      PropertiesService.getScriptProperties().setProperty('NACHTLADDER_ORDERS', JSON.stringify(geplaatst));
    }
  } catch (e) {
    fout = e;
    nachtladderLog_('Error: ' + e.message);
    if (!dry && typeof stuurMail_ === 'function') {
      stuurMail_('BitCheck: Night Ladder not (fully) placed', 'Something went wrong while placing the Night Ladder:\n\n' + e.message +
        '\n\nCheck in the Bitvavo app which sell orders are open now.');
    }
  } finally {
    slot.releaseLock();
  }
  // Update the figures right away; an outage there must not make the ladder itself end as failed.
  if (!dry && typeof syncBitvavo === 'function') { try { syncBitvavo(); } catch (e) { nachtladderLog_('Sync after the ladder failed: ' + e.message); } }
  if (fout) throw fout;
}

/** Morning (trigger, ±07:30) or menu: cancel the ladder's orders that are still open. */
function annuleerNachtladder() {
  const slot = LockService.getDocumentLock() || LockService.getScriptLock();
  if (!slot.tryLock(20000)) { nachtladderLog_('Night Ladder already running; skipped this time.'); return; }
  // Cancelling only reduces risk: real ladder orders are cancelled even with DRY_RUN on.
  // (NACHTLADDER_ORDERS only holds really placed orders; a dry run never writes that list.)
  const props = PropertiesService.getScriptProperties();
  let fout = null, geenSync = false;
  try {
    const s = nachtladderSleutels_();
    let eigen = [];
    try { eigen = JSON.parse(props.getProperty('NACHTLADDER_ORDERS') || '[]'); } catch (e) { eigen = []; }
    const open = nachtladderOpenVerkopen_(s);
    // Only orders the ladder placed itself; your own sell order stays.
    const weg = open.filter(function (o) { return eigen.indexOf(o.orderId) >= 0; });
    const anders = open.length - weg.length;
    if (anders) nachtladderLog_(anders + ' other open sell order(s) stay (not from the Night Ladder).');
    if (!weg.length) { nachtladderLog_('No open Night Ladder orders.'); }
    // Each order separately: if one fails (e.g. just filled), the others are still cancelled.
    let mislukt = [], laatsteFout = null;
    weg.forEach(function (o) {
      try {
        bitvavoPrivateRequest_('DELETE', '/v2/order?market=' + NACHTLADDER_MARKT + '&orderId=' + encodeURIComponent(o.orderId) +
          '&operatorId=' + nachtladderOperatorId_(), null, s.key, s.secret);
        nachtladderLog_('Cancelled: ' + o.orderId);
      } catch (e) { mislukt.push(o.orderId); laatsteFout = e; nachtladderLog_('Cancelling failed: ' + o.orderId + ' (' + e.message + ')'); }
    });
    if (mislukt.length) {
      // What is no longer open has been filled or is already gone in the meantime: that is fine.
      const nogOpen = nachtladderOpenVerkopen_(s).map(function (o) { return o.orderId; });
      mislukt = mislukt.filter(function (id) { return nogOpen.indexOf(id) >= 0; });
    }
    if (mislukt.length) {
      // Remember them, so a next attempt (menu or tomorrow morning) still cancels them.
      props.setProperty('NACHTLADDER_ORDERS', JSON.stringify(mislukt));
      throw new Error(mislukt.length + ' Night Ladder order(s) are still open: ' + mislukt.join(', ') +
        (laatsteFout ? '\n' + laatsteFout.message : ''));
    }
    geenSync = !weg.length && nachtladderDryRun_(); // nothing cancelled and dry run: no need to update the figures
    props.deleteProperty('NACHTLADDER_ORDERS');
  } catch (e) {
    fout = e;
    nachtladderLog_('Error: ' + e.message);
    if (typeof stuurMail_ === 'function') {
      stuurMail_('BitCheck: Night Ladder not cancelled', 'Something went wrong while cancelling the Night Ladder:\n\n' + e.message +
        '\n\nCheck in the Bitvavo app whether there are still open sell orders.');
    }
  } finally {
    slot.releaseLock();
  }
  // Update the figures right away; an outage there must not make the ladder itself end as failed.
  if (!geenSync && typeof syncBitvavo === 'function') { try { syncBitvavo(); } catch (e) { nachtladderLog_('Sync after the ladder failed: ' + e.message); } }
  if (fout) throw fout;
}

/** Menu: daily triggers (place in the evening, cancel in the morning), old ones removed first. */
function installeerNachtladderTriggers() {
  if (!nachtladderAlleenBitvavo_()) return;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const f = t.getHandlerFunction();
    if (f === 'plaatsNachtladder' || f === 'annuleerNachtladder') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('plaatsNachtladder').timeBased().everyDays(1)
    .atHour(NACHTLADDER_PLAATS_UUR).nearMinute(NACHTLADDER_PLAATS_MIN).inTimezone('Europe/Amsterdam').create();
  ScriptApp.newTrigger('annuleerNachtladder').timeBased().everyDays(1)
    .atHour(NACHTLADDER_ANNULEER_UUR).nearMinute(NACHTLADDER_ANNULEER_MIN).inTimezone('Europe/Amsterdam').create();
  const msg = 'Night triggers are on: place around ' + nlTijd_(NACHTLADDER_PLAATS_UUR, NACHTLADDER_PLAATS_MIN) + ', cancel around ' +
    nlTijd_(NACHTLADDER_ANNULEER_UUR, NACHTLADDER_ANNULEER_MIN) + ' (±15 min). DRY_RUN = ' + (nachtladderDryRun_() ? 'true (log only)' : 'false (real orders)') + '.';
  nachtladderLog_(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* not started from the sheet */ }
}
