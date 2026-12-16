/**
 * Nachtladder: 's avonds limiet-verkooporders boven de inleg, 's ochtends weer weg.
 *
 * Spelregel: de inleg (Overzicht!B3, nooit lager dan NACHTLADDER_INLEG_MIN_EUR) blijft altijd in Bitcoin staan (Trezor + Bitvavo).
 * Alleen de winst daarboven wordt in stappen (NACHTLADDER_STAPPEN, EUR bruto) verkocht:
 *  - ±21:00 plaatsNachtladder()  → limietorders (postOnly, GTC), alleen als er geen open verkooporder staat
 *  - ±07:30 annuleerNachtladder() → de nog openstaande orders van de ladder annuleren
 *
 * Veilig testen: Scripteigenschap DRY_RUN staat standaard aan (ontbreekt = 'true'). Dan wordt er
 * alleen gelogd wat er zou gebeuren; er gaat geen nieuwe order naar Bitvavo. Echte orders die de ladder
 * eerder plaatste (NACHTLADDER_ORDERS) worden 's ochtends wél geannuleerd: DRY_RUN terug op true is
 * een manier om te stoppen, en dan mag de laatste ladder niet blijven openstaan.
 *
 * Handleiding (eenmalig):
 *  1. Bitvavo → Instellingen → API: maak een NIEUWE sleutel met alleen "Bekijken" + "Handelen"
 *     (NOOIT "Opnemen"), het liefst met IP-whitelist uit. De bestaande sleutel blijft alleen "Bekijken".
 *  2. Apps Script → Projectinstellingen → Scripteigenschappen: BITVAVO_TRADE_API_KEY,
 *     BITVAVO_TRADE_API_SECRET, BITVAVO_OPERATOR_ID (een eigen getal, bv. 1001) en DRY_RUN = true.
 *  3. Menu BitCheck → Nachtladder plaatsen: bekijk in Uitvoeringen (Logger) welke orders het zouden worden.
 *  4. Klopt het: DRY_RUN = false en menu BitCheck → Nacht-triggers activeren (21:00 / 07:30).
 *  Tijden: NACHTLADDER_PLAATS_UUR/_MIN en NACHTLADDER_ANNULEER_UUR/_MIN (Google start binnen ±15 min).
 *  Na het veranderen van een tijd: het menu-item opnieuw kiezen (vervangt de oude triggers).
 */

// De inleg komt uit de sheet (Overzicht!B3), zodat bijkopen vanzelf meetelt. Vangnet: nooit lager dan dit
// bedrag (een leeg of verkeerd gelezen vakje mag de ladder nooit eerder laten verkopen).
const NACHTLADDER_INLEG_MIN_EUR = Number(PropertiesService.getScriptProperties().getProperty('NACHTLADDER_INLEG_MIN_EUR') || 0) || 0; // Scripteigenschap
const NACHTLADDER_STAPPEN = [200, 300, 500, 300];
const NACHTLADDER_MIN_EUR = 5;            // Bitvavo: minimale orderwaarde (minOrderInQuoteAsset)
const NACHTLADDER_MIN_BTC = 0.00011272;   // Bitvavo: minimale hoeveelheid (minOrderInBaseAsset), wordt live opgehaald
const NACHTLADDER_MARKT = 'BTC-EUR';
// Tijden (Europe/Amsterdam). Google start een dagelijkse trigger binnen ±15 minuten van dit moment.
const NACHTLADDER_PLAATS_UUR = 21, NACHTLADDER_PLAATS_MIN = 0;       // vóór het slapengaan (21:30)
const NACHTLADDER_ANNULEER_UUR = 7, NACHTLADDER_ANNULEER_MIN = 30;   // rond het opstaan (7:30)
const nlTijd_ = (u, m) => ('0' + u).slice(-2) + ':' + ('0' + m).slice(-2);

/**
 * Pure berekening (geen API): de ladder met limietprijzen en hoeveelheden.
 * Na elke stap is (resterend totaal BTC × limietprijs) ≈ de inleg: de inleg blijft staan.
 * Stopt veilig als de Bitvavo-pot te klein is of een stap onder het minimum valt.
 * Slaat een stap over (zonder te verkopen) als de limietprijs niet boven de live koers ligt.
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
      overgeslagen.push({ stap: i + 1, reden: 'onder het minimum van Bitvavo' }); break;
    }
    if (aantalBtc > restBitvavo) {
      overgeslagen.push({ stap: i + 1, reden: 'te weinig BTC op Bitvavo' }); break;
    }
    if (liveKoers > 0 && limietPrijs <= liveKoers) {
      overgeslagen.push({ stap: i + 1, reden: 'limietprijs niet boven de live koers' }); continue;
    }
    orders.push({ stap: i + 1, winstStap: winstStap, limietPrijs: limietPrijs, aantalBtc: aantalBtc,
      eurBruto: Math.round(aantalBtc * limietPrijs * 100) / 100 });
    restTotaal -= aantalBtc;
    restBitvavo -= aantalBtc;
  }
  return { orders: orders, overgeslagen: overgeslagen };
}

/** HMAC-SHA256 (hex) volgens Bitvavo v2: timestamp + METHOD + pad (met /v2 en zoekdeel) + body. */
function bitvavoHandtekening_(timestamp, method, path, bodyString, apiSecret) {
  const tekst = String(timestamp) + method + path + (bodyString || '');
  return Utilities.computeHmacSha256Signature(tekst, apiSecret)
    .map(function (b) { return ('0' + (b & 0xFF).toString(16)).slice(-2); }).join('');
}

/** GET/POST/DELETE naar Bitvavo met handtekening. Gooit een fout bij een andere status dan 200. */
function bitvavoPrivateRequest_(method, path, bodyObj, apiKey, apiSecret) {
  const m = String(method).toUpperCase();
  if (['GET', 'POST', 'DELETE'].indexOf(m) < 0) throw new Error('Methode niet ondersteund: ' + method);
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
  if (code !== 200) throw new Error('Bitvavo API fout (' + code + ') bij ' + m + ' ' + path.split('?')[0] + ': ' + tekst);
  return tekst ? JSON.parse(tekst) : {};
}

/** Handelssleutel (aparte eigenschappen), anders de bestaande sleutel. */
function nachtladderSleutels_() {
  const p = PropertiesService.getScriptProperties();
  const key = p.getProperty('BITVAVO_TRADE_API_KEY') || p.getProperty('BITVAVO_API_KEY');
  const secret = p.getProperty('BITVAVO_TRADE_API_SECRET') || p.getProperty('BITVAVO_API_SECRET');
  if (!key || !secret) throw new Error('Stel eerst BITVAVO_TRADE_API_KEY en BITVAVO_TRADE_API_SECRET in (Scripteigenschappen).');
  return { key: key, secret: secret };
}

/** DRY_RUN staat aan tenzij de eigenschap precies 'false' is. */
function nachtladderDryRun_() {
  return String(PropertiesService.getScriptProperties().getProperty('DRY_RUN') || 'true').trim().toLowerCase() !== 'false';
}

function nachtladderOperatorId_() {
  const n = Number(PropertiesService.getScriptProperties().getProperty('BITVAVO_OPERATOR_ID') || 1);
  return n > 0 ? Math.floor(n) : 1;
}

/** Inleg uit Overzicht!B3. Gooit een fout (dan wordt er niets geplaatst) als het geen geldig bedrag is. */
function nachtladderInleg_() {
  const ov = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Overzicht');
  if (!ov) throw new Error('Tabblad Overzicht niet gevonden: inleg onbekend, er is niets geplaatst.');
  const w = ov.getRange('B3').getValue();
  const inleg = typeof w === 'number' ? w : (typeof num_ === 'function' ? num_(w) : Number(w));
  if (!(inleg > 0)) throw new Error('De inleg in Overzicht!B3 is geen geldig bedrag (' + w + '): er is niets geplaatst.');
  if (inleg < NACHTLADDER_INLEG_MIN_EUR) {
    nachtladderLog_('Inleg in de sheet (€ ' + inleg + ') is lager dan het vangnet: de ladder rekent met € ' + NACHTLADDER_INLEG_MIN_EUR + '.');
    return NACHTLADDER_INLEG_MIN_EUR;
  }
  return Math.round(inleg * 100) / 100;
}

/**
 * Beveiliging tegen een verouderd Trezor-getal: TREZOR_BTC staat vast in het script. Wordt er BTC naar
 * Bitvavo gestuurd (bijv. van de Trezor), dan telt het script die dubbel en zou de ladder te goedkoop
 * verkopen. Daarom: elke BTC-storting op Bitvavo ná NACHTLADDER_STORTING_OK (ms) stopt de ladder tot de
 * gebruiker via menu BitCheck → "Nachtladder: BTC-storting verwerkt" bevestigt dat het Trezor-getal klopt.
 * Eerste keer (eigenschap ontbreekt): vanaf nu tellen. Lukt het ophalen niet: dan ook niets plaatsen.
 * @return {Array<{tijd:number, btc:number}>} stortingen die nog niet zijn bevestigd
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

/** Menu: de BTC-storting is verwerkt (Trezor-getal klopt weer); de ladder mag weer plaatsen. */
function nachtladderStortingVerwerkt() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('NACHTLADDER_STORTING_OK', String(Date.now()));
  props.deleteProperty('NACHTLADDER_STORTING_GEMELD');
  const msg = 'Bevestigd: BTC-stortingen tot nu toe zijn verwerkt. De Nachtladder plaatst vanavond weer orders. ' +
    'Trezor-getal in het script: ' + (typeof TREZOR_BTC === 'number' ? TREZOR_BTC : '?') + ' BTC.';
  nachtladderLog_(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* niet vanuit de sheet gestart */ }
}

/** Openstaande verkooporders op BTC-EUR. */
function nachtladderOpenVerkopen_(s) {
  const lijst = bitvavoPrivateRequest_('GET', '/v2/ordersOpen?market=' + NACHTLADDER_MARKT, null, s.key, s.secret) || [];
  return lijst.filter(function (o) { return o && o.side === 'sell'; });
}

function nachtladderLog_(tekst) { Logger.log('[Nachtladder] ' + tekst); console.log('[Nachtladder] ' + tekst); }

/** Avond (trigger, ±21:00) of menu: de ladder plaatsen. */
/** De Nachtladder werkt alleen met Bitvavo (orderregels, operatorId, stortingscontrole). */
function nachtladderAlleenBitvavo_() {
  const a = String(PropertiesService.getScriptProperties().getProperty('AANBIEDER') || 'bitvavo').trim().toLowerCase();
  if (a === 'bitvavo') return true;
  nachtladderLog_('De Nachtladder werkt alleen met Bitvavo (AANBIEDER = ' + a + '). Er is niets geplaatst.');
  return false;
}

function plaatsNachtladder() {
  if (!nachtladderAlleenBitvavo_()) return;
  const slot = LockService.getDocumentLock() || LockService.getScriptLock();
  if (!slot.tryLock(20000)) { nachtladderLog_('Nachtladder loopt al; deze keer overgeslagen.'); return; }
  const dry = nachtladderDryRun_();
  let fout = null;
  try {
    const s = nachtladderSleutels_();
    const inleg = nachtladderInleg_();
    const stortingen = nachtladderNieuweStortingen_(s);
    if (stortingen.length) {
      const btcIn = stortingen.reduce(function (t, d) { return t + d.btc; }, 0);
      const tekst = 'Er is BTC naar Bitvavo gestuurd (' + stortingen.length + ' storting(en), samen ' + btcIn.toFixed(8) + ' BTC). ' +
        'Kwam die van de Trezor, dan klopt het Trezor-getal in het script (' + (typeof TREZOR_BTC === 'number' ? TREZOR_BTC : '?') +
        ' BTC) niet meer en zou de ladder te goedkoop verkopen.';
      if (!dry) {
        nachtladderLog_(tekst + ' Niets geplaatst.');
        const laatste = Math.max.apply(null, stortingen.map(function (d) { return d.tijd; }));
        const props = PropertiesService.getScriptProperties();
        if (Number(props.getProperty('NACHTLADDER_STORTING_GEMELD') || 0) < laatste && typeof stuurMail_ === 'function') {
          stuurMail_('BitCheck: Nachtladder gepauzeerd (BTC-storting)', tekst + '\n\n' +
            'De Nachtladder plaatst geen orders tot dit is opgelost:\n' +
            '1. Pas de Scripteigenschap TREZOR_BTC aan aan wat er nu echt op de Trezor staat.\n' +
            '2. Kies daarna in de sheet menu BitCheck → "Nachtladder: BTC-storting verwerkt".');
          props.setProperty('NACHTLADDER_STORTING_GEMELD', String(laatste));
        }
        return;
      }
      nachtladderLog_('DRY_RUN: ' + tekst + ' Echt zou er nu niets geplaatst worden; hieronder de berekening ter controle.');
    }
    const open = nachtladderOpenVerkopen_(s);
    if (open.length) {
      if (!dry) {
        nachtladderLog_('Er staan al ' + open.length + ' openstaande verkooporder(s): niets geplaatst.');
        return;
      }
      // Proefrun: toch berekenen en loggen, zodat de ladder te controleren is (er gaat toch niets naar Bitvavo).
      nachtladderLog_('DRY_RUN: er staan al ' + open.length + ' openstaande verkooporder(s). Echt (DRY_RUN = false) zou er nu niets geplaatst worden; hieronder de berekening ter controle.');
    }
    const ticker = JSON.parse(UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/price?market=' + NACHTLADDER_MARKT).getContentText());
    const liveKoers = Number(ticker.price);
    if (!(liveKoers > 0)) throw new Error('Geen geldige koers van Bitvavo.');
    let minBtc = NACHTLADDER_MIN_BTC;
    try {
      const markt = JSON.parse(UrlFetchApp.fetch('https://api.bitvavo.com/v2/markets?market=' + NACHTLADDER_MARKT).getContentText());
      if (Number(markt.minOrderInBaseAsset) > 0) minBtc = Number(markt.minOrderInBaseAsset);
    } catch (e) { /* standaardwaarde houden */ }
    const saldi = bitvavoPrivateRequest_('GET', '/v2/balance?symbol=BTC', null, s.key, s.secret) || [];
    const btc = saldi.filter(function (x) { return x.symbol === 'BTC'; })[0] || {};
    const beschikbaar = Number(btc.available) || 0;
    const totaal = (typeof TREZOR_BTC === 'number' ? TREZOR_BTC : 0) + beschikbaar + (Number(btc.inOrder) || 0);

    const ladder = berekenNachtladder(totaal, beschikbaar, inleg, NACHTLADDER_STAPPEN, liveKoers, minBtc);
    nachtladderLog_((dry ? 'DRY_RUN: ' : '') + 'koers € ' + liveKoers + ', inleg € ' + inleg + ', totaal ' + totaal.toFixed(8) + ' BTC, op Bitvavo ' + beschikbaar.toFixed(8) + ' BTC.');
    ladder.orders.forEach(function (o) {
      nachtladderLog_('Stap ' + o.stap + ': verkoop ' + o.aantalBtc.toFixed(8) + ' BTC à € ' + o.limietPrijs + ' (≈ € ' + o.eurBruto.toFixed(2) + ' bruto)');
    });
    ladder.overgeslagen.forEach(function (o) { nachtladderLog_('Stap ' + o.stap + ' overgeslagen: ' + o.reden + '.'); });
    if (dry) { nachtladderLog_('DRY_RUN staat aan: er is niets naar Bitvavo gestuurd.'); return; }

    const geplaatst = [];
    try {
      ladder.orders.forEach(function (o) {
        const r = bitvavoPrivateRequest_('POST', '/v2/order', {
          market: NACHTLADDER_MARKT, side: 'sell', orderType: 'limit',
          amount: o.aantalBtc.toFixed(8), price: String(o.limietPrijs),
          timeInForce: 'GTC', postOnly: true, operatorId: nachtladderOperatorId_(),
        }, s.key, s.secret);
        if (r && r.orderId) geplaatst.push(r.orderId);
        nachtladderLog_('Geplaatst: stap ' + o.stap + ' (order ' + (r && r.orderId) + ').');
      });
    } finally {
      // Ook bij een fout halverwege: de al geplaatste orders onthouden, zodat de ochtend-trigger ze annuleert.
      PropertiesService.getScriptProperties().setProperty('NACHTLADDER_ORDERS', JSON.stringify(geplaatst));
    }
  } catch (e) {
    fout = e;
    nachtladderLog_('Fout: ' + e.message);
    if (!dry && typeof stuurMail_ === 'function') {
      stuurMail_('BitCheck: Nachtladder niet (helemaal) geplaatst', 'Bij het plaatsen van de Nachtladder ging iets mis:\n\n' + e.message +
        '\n\nKijk in de Bitvavo-app welke verkooporders er nu openstaan.');
    }
  } finally {
    slot.releaseLock();
  }
  // Stand meteen bijwerken; een storing daarbij mag de ladder zelf niet als mislukt laten eindigen.
  if (!dry && typeof syncBitvavo === 'function') { try { syncBitvavo(); } catch (e) { nachtladderLog_('Sync na de ladder mislukt: ' + e.message); } }
  if (fout) throw fout;
}

/** Ochtend (trigger, ±07:30) of menu: de nog openstaande orders van de ladder annuleren. */
function annuleerNachtladder() {
  const slot = LockService.getDocumentLock() || LockService.getScriptLock();
  if (!slot.tryLock(20000)) { nachtladderLog_('Nachtladder loopt al; deze keer overgeslagen.'); return; }
  // Annuleren verkleint alleen het risico: ook met DRY_RUN aan worden echte ladderorders geannuleerd.
  // (NACHTLADDER_ORDERS bevat alleen echt geplaatste orders; een proefrun schrijft die lijst nooit.)
  const props = PropertiesService.getScriptProperties();
  let fout = null, geenSync = false;
  try {
    const s = nachtladderSleutels_();
    let eigen = [];
    try { eigen = JSON.parse(props.getProperty('NACHTLADDER_ORDERS') || '[]'); } catch (e) { eigen = []; }
    const open = nachtladderOpenVerkopen_(s);
    // Alleen orders die de ladder zelf plaatste; een eigen verkooporder blijft staan.
    const weg = open.filter(function (o) { return eigen.indexOf(o.orderId) >= 0; });
    const anders = open.length - weg.length;
    if (anders) nachtladderLog_(anders + ' andere openstaande verkooporder(s) blijven staan (niet van de Nachtladder).');
    if (!weg.length) { nachtladderLog_('Geen openstaande orders van de Nachtladder.'); }
    // Elke order apart: mislukt er één (bijv. net uitgevoerd), dan worden de andere toch geannuleerd.
    let mislukt = [], laatsteFout = null;
    weg.forEach(function (o) {
      try {
        bitvavoPrivateRequest_('DELETE', '/v2/order?market=' + NACHTLADDER_MARKT + '&orderId=' + encodeURIComponent(o.orderId) +
          '&operatorId=' + nachtladderOperatorId_(), null, s.key, s.secret);
        nachtladderLog_('Geannuleerd: ' + o.orderId);
      } catch (e) { mislukt.push(o.orderId); laatsteFout = e; nachtladderLog_('Annuleren mislukt: ' + o.orderId + ' (' + e.message + ')'); }
    });
    if (mislukt.length) {
      // Wat niet meer openstaat, is intussen uitgevoerd of al weg: dat is in orde.
      const nogOpen = nachtladderOpenVerkopen_(s).map(function (o) { return o.orderId; });
      mislukt = mislukt.filter(function (id) { return nogOpen.indexOf(id) >= 0; });
    }
    if (mislukt.length) {
      // Onthouden, zodat een volgende poging (menu of morgenochtend) ze alsnog annuleert.
      props.setProperty('NACHTLADDER_ORDERS', JSON.stringify(mislukt));
      throw new Error(mislukt.length + ' order(s) van de Nachtladder staan nog open: ' + mislukt.join(', ') +
        (laatsteFout ? '\n' + laatsteFout.message : ''));
    }
    geenSync = !weg.length && nachtladderDryRun_(); // niets geannuleerd en proefstand: stand bijwerken is niet nodig
    props.deleteProperty('NACHTLADDER_ORDERS');
  } catch (e) {
    fout = e;
    nachtladderLog_('Fout: ' + e.message);
    if (typeof stuurMail_ === 'function') {
      stuurMail_('BitCheck: Nachtladder niet geannuleerd', 'Bij het annuleren van de Nachtladder ging iets mis:\n\n' + e.message +
        '\n\nKijk in de Bitvavo-app of er nog verkooporders openstaan.');
    }
  } finally {
    slot.releaseLock();
  }
  // Stand meteen bijwerken; een storing daarbij mag de ladder zelf niet als mislukt laten eindigen.
  if (!geenSync && typeof syncBitvavo === 'function') { try { syncBitvavo(); } catch (e) { nachtladderLog_('Sync na de ladder mislukt: ' + e.message); } }
  if (fout) throw fout;
}

/** Menu: dagelijkse triggers (plaatsen 's avonds, annuleren 's ochtends), oude eerst weg. */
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
  const msg = 'Nacht-triggers staan aan: rond ' + nlTijd_(NACHTLADDER_PLAATS_UUR, NACHTLADDER_PLAATS_MIN) + ' plaatsen, rond ' +
    nlTijd_(NACHTLADDER_ANNULEER_UUR, NACHTLADDER_ANNULEER_MIN) + ' annuleren (±15 min). DRY_RUN = ' + (nachtladderDryRun_() ? 'true (alleen loggen)' : 'false (echte orders)') + '.';
  nachtladderLog_(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* niet vanuit de sheet gestart */ }
}
