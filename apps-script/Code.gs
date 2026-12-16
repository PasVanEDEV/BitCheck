// Persoonlijke instellingen staan NOOIT in de code maar in de Scripteigenschappen
// (Projectinstellingen → Scripteigenschappen). Zie README.md → "Instellingen".
function instelling_(naam, standaard) {
  try {
    const v = PropertiesService.getScriptProperties().getProperty(naam);
    return v === null || v === '' ? standaard : v;
  } catch (e) { return standaard; }
}
const TREZOR_BTC = Number(instelling_('TREZOR_BTC', 0)) || 0;                            // BTC op een hardware wallet (vast getal, niet via de blockchain)
const START_GEZETTE_WINST_BANK = Number(instelling_('START_OPGENOMEN_EUR', 0)) || 0;   // al naar de bank opgenomen vóór deze koppeling
const OPNAMES_TELLEN_VANAF = new Date(instelling_('OPNAMES_TELLEN_VANAF', '2000-01-01T00:00:00Z')).getTime(); // opnames hierna komen bovenop START_OPGENOMEN_EUR
const TRANSACTIES_VANAF = new Date(instelling_('TRANSACTIES_VANAF', '2000-01-01T00:00:00Z')); // oudere transacties niet tonen
const UITHAAL_BEDRAG_EUR = 200;  // Standaardbedrag zakgeld; zelf te kiezen op de website (Script property UITHAAL_BEDRAG)
const UITHAAL_BEDRAG_MIN = 100;  // Schuif op de website: van ... 
const UITHAAL_BEDRAG_MAX = 1000; // ... tot ...
const UITHAAL_BEDRAG_STAP = 25;  // ... in stappen van
const ZWARE_RONDE_MIN = 5;     // orders, transacties en tabbladen hooguit elke 5 minuten (of meteen bij een ander saldo)
const MAX_GEMELDE_IDS = 150;  // gemelde verkoop-ID's onthouden (150 × ~39 tekens blijft onder de 9 KB per Scripteigenschap)
const UITHAAL_MARGE_PCT = 0.10;  // Veiligheidsmarge bovenop het bedrag (10%) ...
const UITHAAL_MARGE_MIN = 20;    // ... maar minstens € 20; het seintje komt bij bedrag + marge
const UITHAAL_DALING_PCT = 0.03; // 'Nu verkopen' als de prijs 3% onder de hoogste stand zakt
const UITHAAL_RESET_PCT = 0.75;  // Nieuw seintje pas nadat het overschot eerst onder 75% van het bedrag is gezakt

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Bitvavo')
    .addItem('Sheet klaarmaken (eerste keer)', 'maakSheetKlaar')
    .addItem('Nu verversen', 'syncBitvavo')
    .addItem('Koersalarm instellen…', 'koersAlarmInstellen')
    .addItem('Tabblad Dashboard bijwerken', 'werkDashboardBij')
    .addItem('Nu een reservekopie mailen', 'mailReservekopie')
    .addItem('Nieuwe toegangscode maken…', 'nieuweToegangscode')
    .addItem('Sleutel voor Home Assistant…', 'sleutelVoorHomeAssistant')
    .addSeparator()
    .addItem('Nachtladder plaatsen', 'plaatsNachtladder')
    .addItem('Nachtladder annuleren', 'annuleerNachtladder')
    .addItem('Nacht-triggers activeren (21:00 / 07:30)', 'installeerNachtladderTriggers')
    .addItem('Nachtladder: BTC-storting verwerkt', 'nachtladderStortingVerwerkt')
    .addSeparator()
    .addItem('Box 3-snapshot maken', 'maakBox3Snapshot')
    .addToUi();
}

// Ophalen met foutbewaking: mail als het langer dan een half uur niet lukt
function syncBitvavo(e) {
  // Eén sync tegelijk: duurt een run langer dan een minuut, dan slaat de volgende trigger zijn beurt over
  // (anders dubbele mails en door elkaar geschreven tabbladen).
  const slot = LockService.getScriptLock();
  if (!slot.tryLock(1000)) { Logger.log('Vorige sync loopt nog, deze beurt overgeslagen.'); return; }
  // Via de trigger (elke minuut): de zware onderdelen alleen als het nodig is. Handmatig (menu, editor): altijd alles.
  const volledig = !(e && e.triggerUid);
  try {
    syncBitvavoMetBewaking_(volledig);
  } catch (err) {
    // Handmatig: de fout tonen. Via de trigger: alleen loggen. Een korte storing (Bitvavo even onbereikbaar)
    // gaf anders elke keer een foutmail van Google; de eigen storingsbewaking mailt na een half uur toch.
    if (volledig) throw err;
    console.warn('Sync mislukt (wordt bewaakt, volgende minuut opnieuw): ' + ((err && err.message) || err));
  } finally { slot.releaseLock(); }
}

function syncBitvavoMetBewaking_(volledig) {
  const props = PropertiesService.getScriptProperties();
  try { verstuurWachtrij_(); } catch (e) { Logger.log('Wachtrij versturen mislukt: ' + e); }
  try {
    syncBitvavoIntern_(volledig);
    if (props.getProperty('SYNC_FOUT_SINDS')) {
      const gemaild = props.getProperty('SYNC_FOUT_GEMAILD');
      props.deleteProperty('SYNC_FOUT_SINDS');
      props.deleteProperty('SYNC_FOUT');
      props.deleteProperty('SYNC_FOUT_GEMAILD');
      if (gemaild) stuurMailStil_('Bitcoin-dashboard werkt weer', 'Het ophalen van de gegevens bij Bitvavo werkt weer. De cijfers op het dashboard zijn weer actueel.', 'hersteld');
    }
  } catch (e) {
    const nu = Date.now();
    const melding = String((e && e.message) || e).slice(0, 200);
    props.setProperty('SYNC_FOUT', Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm') + ': ' + melding);
    const sinds = Number(props.getProperty('SYNC_FOUT_SINDS') || 0) || nu;
    props.setProperty('SYNC_FOUT_SINDS', String(sinds));
    if (nu - sinds >= 30 * 60 * 1000 && !props.getProperty('SYNC_FOUT_GEMAILD')) {
      props.setProperty('SYNC_FOUT_GEMAILD', String(nu));
      stuurMailStil_('Let op: Bitcoin-dashboard wordt niet bijgewerkt',
        'Het ophalen van de gegevens bij Bitvavo lukt al meer dan een half uur niet. De bedragen op het dashboard zijn daardoor verouderd (de live prijs klopt wel).\n\n' +
        'Melding: ' + melding + '\n\n' +
        'Vaak lost dit zichzelf op, bijvoorbeeld na een storing bij Bitvavo of Google. U krijgt een mail zodra het weer werkt.\n' +
        'Blijft het langer dan een dag zo? Dan is de Bitvavo-sleutel misschien verlopen.', 'storing');
    }
    throw e;
  }
}

function syncBitvavoIntern_(volledig) {
  const props = PropertiesService.getScriptProperties();
  const apiKey = props.getProperty('BITVAVO_API_KEY');
  const apiSecret = props.getProperty('BITVAVO_API_SECRET');

  if (!apiKey || !apiSecret) {
    throw new Error('Stel eerst BITVAVO_API_KEY en BITVAVO_API_SECRET in bij Projectinstellingen -> Scripteigenschappen.');
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Overzicht') || ss.getSheets()[0];

  // 1. Live BTC/EUR koers ophalen
  const priceRes = UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/price?market=BTC-EUR');
  const liveKoers = parseFloat(JSON.parse(priceRes.getContentText()).price);
  if (!(liveKoers > 0)) throw new Error('Bitvavo gaf geen geldige koers terug.');

  // 2. Actueel Bitvavo BTC-saldo ophalen (beschikbaar + in open orders)
  const balances = bitvavoPrivateGet_('/v2/balance?symbol=BTC', apiKey, apiSecret);
  let bitvavoBtc = 0;
  if (Array.isArray(balances) && balances.length > 0) {
    bitvavoBtc = parseFloat(balances[0].available || 0) + parseFloat(balances[0].inOrder || 0);
  }

  // Euro-saldo op Bitvavo (verkocht maar nog niet naar de bank)
  let eurSaldo = null;
  try {
    const eb = bitvavoPrivateGet_('/v2/balance?symbol=EUR', apiKey, apiSecret);
    eurSaldo = Array.isArray(eb) && eb.length ? (parseFloat(eb[0].available) || 0) + (parseFloat(eb[0].inOrder) || 0) : 0;
  } catch (e) { Logger.log('Euro-saldo ophalen mislukt: ' + e); }

  // Zware ronde (orders, transacties, tabbladen): om de ZWARE_RONDE_MIN minuten, of meteen als een saldo
  // veranderd is (kopen, verkopen, opnemen), of bij handmatig verversen. De rest gebeurt elke minuut.
  const saldi = bitvavoBtc.toFixed(8) + '|' + (eurSaldo === null ? '?' : eurSaldo.toFixed(2));
  const vorigeZwaar = Number(props.getProperty('SYNC_ZWAAR_LAATST') || 0);
  const zwaar = volledig !== false || saldi !== props.getProperty('SYNC_SALDI') ||
    Date.now() - vorigeZwaar >= ZWARE_RONDE_MIN * 60000;

  // 5. High Water Mark bijwerken
  let hwm = parseFloat(props.getProperty('HIGH_WATER_MARK') || '0');
  if (liveKoers > hwm) {
    hwm = liveKoers;
    props.setProperty('HIGH_WATER_MARK', hwm.toString());
  }

  // 7. Waarden wegschrijven naar Overzicht (koers en aantal elke minuut)
  const nu = new Date();
  sheet.getRange('B4').setValue(liveKoers);
  sheet.getRange('B5').setValue(TREZOR_BTC + bitvavoBtc);
  sheet.getRange('B15').setValue(hwm);
  sheet.getRange('B18').setValue(Utilities.formatDate(nu, 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm'));

  if (zwaar) {
    // 3. Afgehandelde verkooporders sinds 12 dec 2026 ophalen + mailmelding bij nieuwe order
    const startTimestamp = new Date('2026-12-12T00:00:00Z').getTime();
    const orders = bitvavoPrivateGet_('/v2/orders?market=BTC-EUR&start=' + startTimestamp, apiKey, apiSecret);

    const notifiedIds = JSON.parse(props.getProperty('NOTIFIED_SELL_ORDER_IDS') || '[]');
    const nieuweUitgevoerdeOrders = [];
    const afgehandeldeOrders = [];
    let extraVerkochtNetto = 0;

    if (Array.isArray(orders)) {
      orders.forEach(order => {
        if (order.side === 'sell' && order.status === 'filled') {
          const brutoEur = parseFloat(order.filledAmountQuote || 0);
          const feeEur = parseFloat(order.feePaid || 0);
          const nettoEur = brutoEur - feeEur;
          const btc = parseFloat(order.filledAmount || 0);
          const koers = btc > 0 ? brutoEur / btc : parseFloat(order.price || liveKoers);
          const datumTijd = Utilities.formatDate(new Date(order.updated || order.created), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm');

          extraVerkochtNetto += nettoEur;
          afgehandeldeOrders.push([datumTijd, 'Verkoop', koers, btc, brutoEur, feeEur, nettoEur, order.orderId]);

          // Alleen recente orders melden: de lijst met gemelde orders wordt ingekort (een Scripteigenschap mag max. 9 KB zijn)
          const recent = Date.now() - new Date(order.updated || order.created).getTime() < 3 * 24 * 3600 * 1000;
          if (recent && !notifiedIds.includes(order.orderId)) {
            nieuweUitgevoerdeOrders.push({ id: order.orderId, btc: btc, koers: koers, netto: nettoEur });
            notifiedIds.push(order.orderId);
          }
        }
      });
    }

    // 4./6. Marktsignalen (14-daagse RSI & SMA200) en signaal (alleen nog voor de sheet)
    const { rsi, sma200 } = berekenMarktIndicatoren_();
    let signaal = 'Neutraal — Ladder laten lopen';
    if (rsi >= 70) signaal = 'Oververhit (RSI ≥ 70) — Winst afromen';
    else if (rsi <= 35) signaal = 'Oververkocht (RSI ≤ 35) — Dip / Bijkopen';
    else if (sma200 > 0 && liveKoers < sma200) signaal = 'Onder SMA200 — Voorzichtig / Dip-zone';

    // Al naar de bank: start + euro-opnames daarna + euro's die nog op Bitvavo staan.
    // Zo telt elke verkoop mee, ook via de eenvoudige verkoopknop in de app.
    const opgenomen = berekenOpgenomen_(apiKey, apiSecret, eurSaldo);
    // Lukt het ophalen niet, dan de vorige waarde laten staan (de oude berekening mist verkopen via de
    // eenvoudige knop en latere opnames); alleen als B7 nog leeg is die oude berekening als begin.
    if (opgenomen !== null) sheet.getRange('B7').setValue(opgenomen);
    else if (sheet.getRange('B7').getValue() === '') sheet.getRange('B7').setValue(START_GEZETTE_WINST_BANK + extraVerkochtNetto);
    sheet.getRange('B13').setValue(rsi);
    sheet.getRange('B14').setValue(sma200);
    sheet.getRange('B17').setValue(signaal);
    SpreadsheetApp.flush();

    // 8. Openstaande en afgehandelde orders bijwerken
    syncOpenstaandeOrders_(ss, apiKey, apiSecret, liveKoers);
    syncAfgehandeldeOrders_(ss, afgehandeldeOrders);

    // Alle transacties (aankopen, verkopen, stortingen, opnames) in tabblad 'Transacties'
    let historieOk = false; // true = verkoopmails gaan via de rekeninggeschiedenis
    try { historieOk = syncTransacties_(ss, apiKey, apiSecret); } catch (e) { Logger.log('Transacties bijwerken mislukt: ' + e); }

    // 11. E-mailmelding sturen bij nieuw uitgevoerde verkooporders
    if (nieuweUitgevoerdeOrders.length > 0) {
      props.setProperty('NOTIFIED_SELL_ORDER_IDS', JSON.stringify(notifiedIds.slice(-MAX_GEMELDE_IDS)));
      if (!historieOk) stuurVerkoopMail_(nieuweUitgevoerdeOrders, sheet); // anders al gemeld via de rekeninggeschiedenis
    }
  }
  SpreadsheetApp.flush();

  // 9. Dagelijkse historie bijwerken (1 regel per dag voor de verloopgrafiek)
  logDagelijkseHistorie_(ss, sheet, nu, liveKoers);

  // 10. Automatische Box 3-snapshot op 1 januari
  if (Utilities.formatDate(nu, 'Europe/Amsterdam', 'dd-MM') === '01-01') {
    schrijfBox3Snapshot_(ss, sheet, nu, liveKoers, bitvavoBtc, 'Automatische 1 januari peildatum');
  }

  // 12. Seintje: Bitcoin is het gekozen bedrag + marge meer waard dan de inleg
  controleerUithaalSeintje_(props, sheet, liveKoers, TREZOR_BTC + bitvavoBtc);

  // 13. Koersalarm, weekoverzicht (zondag) en Box 3-herinnering (1 januari)
  try { controleerKoersAlarm_(props, liveKoers); } catch (e) { Logger.log('Koersalarm mislukt: ' + e); }
  try { controleerBeweging_(props, liveKoers, nu); } catch (e) { Logger.log('Bewegingsmelding mislukt: ' + e); }
  try { stuurWeekmail_(props, ss, sheet, nu); } catch (e) { Logger.log('Weekmail mislukt: ' + e); }
  try { stuurBox3Herinnering_(props, ss, nu); } catch (e) { Logger.log('Box 3-mail mislukt: ' + e); }
  try { stuurTrezorHerinnering_(props, nu); } catch (e) { Logger.log('Trezor-herinnering mislukt: ' + e); }

  // 14. Tabblad "Dashboard": dezelfde onderdelen als de website, als reserve in de sheet
  if (zwaar) {
    try { SpreadsheetApp.flush(); schrijfDashboardTab_(ss, liveKoers); } catch (e) { Logger.log('Tabblad Dashboard mislukt: ' + e); }
    props.setProperty('SYNC_SALDI', saldi);
    props.setProperty('SYNC_ZWAAR_LAATST', String(Date.now()));
  }
}

function maakBox3Snapshot() {
  syncBitvavo();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Overzicht') || ss.getSheets()[0];
  const liveKoers = parseFloat(sheet.getRange('B4').getValue() || 0);
  const totaalBtc = parseFloat(sheet.getRange('B5').getValue() || 0);
  const bitvavoBtc = Math.max(0, totaalBtc - TREZOR_BTC);
  schrijfBox3Snapshot_(ss, sheet, new Date(), liveKoers, bitvavoBtc, 'Handmatige snapshot');
}

function schrijfBox3Snapshot_(ss, sheet, datum, liveKoers, bitvavoBtc, toelichting) {
  const box3Sheet = ss.getSheetByName('Jaaroverzicht / Box 3');
  if (!box3Sheet) return;

  const peildatumStr = Utilities.formatDate(datum, 'Europe/Amsterdam', 'dd-MM-yyyy');
  const lastRow = box3Sheet.getLastRow();

  // Voorkom dubbele automatische peildatum op dezelfde dag
  if (toelichting.indexOf('Automatische') === 0 && lastRow >= 2) {
    const bestaandeDatums = box3Sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues().flat();
    if (bestaandeDatums.includes(peildatumStr)) return;
  }

  const totaalBtc = TREZOR_BTC + bitvavoBtc;
  const waardeBtc = parseFloat(sheet.getRange('B6').getValue() || 0);
  const opgenomen = parseFloat(sheet.getRange('B7').getValue() || 0);
  const totaleWaarde = parseFloat(sheet.getRange('B8').getValue() || 0);

  const rij = [peildatumStr, liveKoers, TREZOR_BTC, bitvavoBtc, totaalBtc, waardeBtc, opgenomen, totaleWaarde, toelichting];
  const eersteCel = box3Sheet.getRange('A2').getDisplayValue();
  const doelRij = eersteCel.indexOf('Wordt automatisch') === 0 ? 2 : lastRow + 1;

  box3Sheet.getRange(doelRij, 1, 1, 9).setValues([rij]);
}

function logDagelijkseHistorie_(ss, sheet, datum, liveKoers) {
  const histSheet = ss.getSheetByName('Historie');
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
      doelRij = idx + 2; // Werk de meting van vandaag bij
    }
  }

  histSheet.getRange(doelRij, 1, 1, 5).setValues([[vandaagStr, liveKoers, totaleWaarde, totaleWinstEur, totaleWinstPct]]);
}

function syncAfgehandeldeOrders_(ss, afgehandeldeOrders) {
  const filledSheet = ss.getSheetByName('Afgehandelde Orders');
  if (!filledSheet) return;

  schrijfRijen_(filledSheet, afgehandeldeOrders.length ? afgehandeldeOrders
    : [['Nog geen afgehandelde verkooporders', '', '', '', '', '', '', '']], 8);
}

/**
 * Schrijft rijen vanaf rij 2 en wist daarna alleen wat er van vroeger nog onder staat.
 * Zo is het tabblad nooit even leeg (de website kan het op elk moment lezen).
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

function syncOpenstaandeOrders_(ss, apiKey, apiSecret, liveKoers) {
  const orderSheet = ss.getSheetByName('Openstaande Orders');
  if (!orderSheet) return;

  const openOrders = bitvavoPrivateGet_('/v2/ordersOpen?market=BTC-EUR', apiKey, apiSecret);

  if (!Array.isArray(openOrders) || openOrders.length === 0) {
    schrijfRijen_(orderSheet, [['Geen openstaande BTC-EUR orders gevonden', '', '', '', '', '']], 6);
    return;
  }

  const rows = openOrders
    .map(order => {
      const type = order.side === 'sell' ? 'Verkoop' : 'Koop';
      const limietPrijs = parseFloat(order.price || 0);
      const aantalBtc = parseFloat(order.amountRemaining || order.amount || 0);
      const waardeEur = limietPrijs * aantalBtc;
      const afstandPct = liveKoers > 0 ? (limietPrijs - liveKoers) / liveKoers : 0;
      const status = order.status === 'partiallyFilled' ? 'Deels uitgevoerd' : 'Open';
      return [type, limietPrijs, aantalBtc, waardeEur, afstandPct, status];
    })
    .sort((a, b) => a[1] - b[1]);

  schrijfRijen_(orderSheet, rows, 6);
}

function stuurVerkoopMail_(nieuweOrders, sheet) {
  SpreadsheetApp.flush();
  const totaleWinstEur = sheet.getRange('B9').getDisplayValue();
  const totaleWinstPct = sheet.getRange('B10').getDisplayValue();

  let tekst = 'Er is een Bitvavo verkooporder uitgevoerd:\n\n';
  nieuweOrders.forEach(o => {
    tekst += `- Verkocht: ${o.btc.toFixed(8)} BTC op € ${o.koers.toFixed(2)}\n`;
    tekst += `  Netto opbrengst: € ${o.netto.toFixed(2)}\n\n`;
  });
  tekst += `Actuele totale winst in je dashboard: ${totaleWinstEur} (${totaleWinstPct})\n`;

  stuurMailStil_('Bitvavo: Verkooporder uitgevoerd', tekst, 'verkoop');
}

function bitvavoPrivateGet_(path, apiKey, apiSecret) {
  const timestamp = Date.now().toString();
  const payload = timestamp + 'GET' + path;

  const rawSig = Utilities.computeHmacSha256Signature(payload, apiSecret);
  const signature = rawSig.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');

  const options = {
    method: 'get',
    headers: {
      'Bitvavo-Access-Key': apiKey,
      'Bitvavo-Access-Signature': signature,
      'Bitvavo-Access-Timestamp': timestamp,
      'Bitvavo-Access-Window': '10000'
    },
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch('https://api.bitvavo.com' + path, options);
  const code = response.getResponseCode();
  const body = response.getContentText();

  if (code !== 200) {
    throw new Error('Bitvavo API fout (' + code + '): ' + body);
  }
  return JSON.parse(body);
}

// ===========================================================================
// Web-API voor het BTC-dashboard (Cloudflare Pages)
// Aanroep: GET <web-app-url>?token=<DASHBOARD_TOKEN>
// De token staat in Projectinstellingen -> Scripteigenschappen -> DASHBOARD_TOKEN
// (eenmalig aanmaken via de functie maakDashboardToken).
// ===========================================================================

function doGet(e) {
  const verwacht = PropertiesService.getScriptProperties().getProperty('DASHBOARD_TOKEN');
  const par = (e && e.parameter) || {};
  const token = String(par.token || '');
  if (!verwacht) return jsonOutput_({ error: 'DASHBOARD_TOKEN is nog niet ingesteld.' });
  // Hoofdsleutel (DASHBOARD_TOKEN) = hoofdapparaat; eigen sleutel per apparaat = meekijken.
  let rol;
  try {
    rol = token === verwacht ? 'hoofd' : (apparaatSleutelKlopt_(par.apparaat, token) ? 'kijk' : '');
  } catch (err) {
    // Storing bij het lezen van de apparatenlijst: niet "Ongeldige token" zeggen (dan wist iemand zijn koppeling).
    Logger.log('Sleutelcontrole mislukt: ' + err);
    return jsonOutput_({ error: 'Het lukte even niet. Probeer het zo opnieuw.' });
  }
  if (!rol) return jsonOutput_({ error: 'Ongeldige token.' });

  // Verbonden apparaten bijhouden (mag het dashboard nooit laten mislukken)
  try { meldApparaat_(e, rol); } catch (err) { Logger.log('Apparaat bijhouden mislukt: ' + err); }
  if (par.actie === 'afmelden') return jsonOutput_({ ok: true });

  // Koppelen, afsluiten en instellingen veranderen: alleen het hoofdapparaat
  if (['alarm', 'uithaal', 'doel', 'nieuwapparaat', 'afsluiten', 'alleenhoofd'].indexOf(par.actie) >= 0 && rol !== 'hoofd') {
    return jsonOutput_({ error: 'Dit kan alleen op het hoofdapparaat.' });
  }
  if (par.actie === 'nieuwapparaat') return jsonOutput_(nieuwApparaat_());
  if (par.actie === 'alleenhoofd') return jsonOutput_(alleenDitHoofdapparaat_(par.apparaat));
  if (par.actie === 'afsluiten') {
    const r = sluitApparaatAf_(par.id);
    if (r.error) return jsonOutput_(r);
  }
  // Home Assistant: alleen de kerncijfers (klein antwoord, alleen lezen)
  if (par.actie === 'ha') {
    try { return jsonOutput_(homeAssistantData_(rol)); } catch (err) { return jsonOutput_({ error: 'Fout bij lezen van de sheet: ' + err.message }); }
  }

  try {
    // Koersalarm instellen vanaf het dashboard (vervangt het vorige alarm)
    if (e.parameter.actie === 'alarm') {
      const lees = (x) => { const n = Math.round(parseFloat(String(x || '').replace(',', '.'))); return n > 0 && n < 100000000 ? n : null; };
      const a = {};
      const boven = lees(e.parameter.boven), onder = lees(e.parameter.onder);
      if (boven) a.boven = boven;
      if (onder) a.onder = onder;
      PropertiesService.getScriptProperties().setProperty('KOERS_ALARM', JSON.stringify(a));
    }
    // Bedrag voor het zakgeld-seintje (schuif op de website). Opnieuw beginnen bij 'wacht',
    // zodat het seintje bij het nieuwe bedrag opnieuw (en op het juiste moment) komt.
    if (e.parameter.actie === 'uithaal') {
      const n = Math.round(parseFloat(String(e.parameter.bedrag || '').replace(',', '.')));
      if (n >= UITHAAL_BEDRAG_MIN && n <= UITHAAL_BEDRAG_MAX) {
        // Eerst wachten tot een lopende sync klaar is (zelfde slot als syncBitvavo), anders kan die
        // de oude fase terugschrijven en valt het seintje voor het nieuwe bedrag weg.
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
    // Jaardoel voor het zakgeld (geldt dan op alle apparaten en in de sheet); leeg = geen doel
    if (e.parameter.actie === 'doel') {
      const n = Math.round(parseFloat(String(e.parameter.bedrag || '').replace(',', '.')));
      PropertiesService.getScriptProperties().setProperty('ZAKGELD_DOEL', String(n > 0 && n < 10000000 ? n : 0));
    }
    const data = bouwDashboardData_();
    data.rol = rol;
    if (rol !== 'hoofd') delete data.apparaten; // de lijst (en het afsluiten) is alleen voor het hoofdapparaat
    return jsonOutput_(data);
  } catch (err) {
    return jsonOutput_({ error: 'Fout bij lezen van de sheet: ' + err.message });
  }
}

/** Maakt eenmalig een willekeurige DASHBOARD_TOKEN aan (overschrijft een bestaande niet). */
function maakDashboardToken() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('DASHBOARD_TOKEN')) {
    Logger.log('DASHBOARD_TOKEN bestaat al. Bekijk hem bij Projectinstellingen -> Scripteigenschappen.');
    return;
  }
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  props.setProperty('DASHBOARD_TOKEN', token);
  Logger.log('DASHBOARD_TOKEN aangemaakt. Bekijk hem bij Projectinstellingen -> Scripteigenschappen.');
}

function bouwDashboardData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ov = ss.getSheetByName('Overzicht') || ss.getSheets()[0];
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
  };

  // Openstaande Orders: Type | Limietprijs | Aantal BTC | Waarde EUR | Afstand % | Status
  const openOrders = leesRijen_(ss, 'Openstaande Orders', 6)
    .filter(r => typeof r.v[1] === 'number')
    .map(r => ({
      type: String(r.v[0]),
      limietPrijs: num_(r.v[1]),
      aantalBtc: num_(r.v[2]),
      waardeEur: num_(r.v[3]),
      afstandPct: num_(r.v[4]),
      status: String(r.v[5]),
    }));

  // Afgehandelde Orders: Datum | Type | Koers | BTC | Bruto | Fee | Netto | Order ID
  const afgehandeldeOrders = leesRijen_(ss, 'Afgehandelde Orders', 8)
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

  // Historie: Datum | Koers | Totale waarde | Winst EUR | Winst %
  const historie = leesRijen_(ss, 'Historie', 5)
    .filter(r => r.d[0] && typeof r.v[2] === 'number')
    .map(r => ({
      datum: r.d[0],
      koers: num_(r.v[1]),
      totaleWaarde: num_(r.v[2]),
      winstEur: num_(r.v[3]),
      winstPct: num_(r.v[4]),
    }));

  // Jaaroverzicht / Box 3: Peildatum | BTC-koers | Trezor | Bitvavo | Totaal | Waarde BTC | Opgenomen | Totale waarde | Toelichting
  const box3 = leesRijen_(ss, 'Jaaroverzicht / Box 3', 9)
    .filter(r => typeof r.v[1] === 'number')   // sla de uitlegregel over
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

  // Release notes: Versie | Datum | Onderdeel | Beschrijving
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
// Apparaten en sleutels.
//  - Hoofdapparaat: heeft de hoofdsleutel (DASHBOARD_TOKEN). Alleen dat apparaat kan nieuwe apparaten
//    koppelen (actie=nieuwapparaat), apparaten afsluiten (actie=afsluiten) en instellingen veranderen.
//  - Elk ander apparaat krijgt bij het koppelen een eigen sleutel (alleen meekijken). Het script bewaart
//    alleen de SHA-256-vingerafdruk (h), nooit de sleutel zelf. Afsluiten = regel weg = sleutel werkt niet meer.
//  - Script property APPARATEN: { nummer: { n: naam, t: laatst gezien (ms), h?: vingerafdruk,
//    hoofd?: true, p?: verloopt (ms, koppelcode nog niet gebruikt) } }.
//  - Hoofdapparaten zonder eigen sleutel vallen na APPARAAT_ACTIEF_DAGEN af uit de lijst; apparaten met
//    een eigen sleutel blijven staan tot ze worden afgesloten (anders verliest een zelden gebruikte
//    tablet zijn toegang). Een nooit gebruikte koppeling vervalt na APPARAAT_KOPPEL_MIN minuten.
//  - Menu Bitvavo → Nieuwe toegangscode maakt de lijst leeg: dan werkt geen enkel oud apparaat meer.
// ===========================================================================
const APPARAAT_ACTIEF_DAGEN = 30;   // hoofdapparaat zonder eigen sleutel: langer niet gezien = opruimen
const APPARAAT_BIJWERKEN_MIN = 10;  // "laatst gezien" hooguit eens per 10 minuten wegschrijven
const APPARAAT_KOPPEL_MIN = 10;     // nieuwe sleutel die niet binnen 10 minuten wordt gebruikt, vervalt
const MAX_APPARATEN = 40;           // Scripteigenschap blijft zo ruim onder 9 KB

function leesApparaten_(props) {
  try { return leesApparatenStreng_(props); } catch (e) { return {}; }
}

/**
 * Zelfde, maar gooit een fout als de lijst even niet te lezen is (storing bij Google) of beschadigd is.
 * Voor de sleutelcontrole en het wijzigen: een leesfout mag nooit "geen apparaten" betekenen, anders
 * krijgt een gekoppeld apparaat "Geen toegang" of wordt de lijst leeg teruggeschreven.
 */
function leesApparatenStreng_(props) {
  const ruw = props.getProperty('APPARATEN');
  if (!ruw) return {};
  const a = JSON.parse(ruw);
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('APPARATEN is beschadigd');
  return a;
}

function sleutelHash_(sleutel) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(sleutel), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

const geldigNummer_ = (id) => /^[a-z0-9]{16}$/.test(String(id || ''));

/** Klopt de eigen sleutel van dit apparaat? (Nooit gebruikte koppeling: alleen binnen de koppeltijd.) */
function apparaatSleutelKlopt_(id, sleutel) {
  if (!geldigNummer_(id) || !/^[a-f0-9]{64}$/.test(String(sleutel || ''))) return false;
  const x = leesApparatenStreng_(PropertiesService.getScriptProperties())[id]; // leesfout → doGet meldt een storing
  if (!x || !x.h || x.h !== sleutelHash_(sleutel)) return false;
  return !(x.p && Date.now() > x.p);
}

/** Lijst aanpassen onder een slot (twee apparaten tegelijk mogen elkaars regel niet overschrijven). */
function wijzigApparaten_(wijzig) {
  const slot = LockService.getUserLock();
  if (!slot.tryLock(5000)) return false;
  try {
    const props = PropertiesService.getScriptProperties();
    let lijst;
    try { lijst = leesApparatenStreng_(props); } catch (e) { Logger.log('Apparatenlijst niet te lezen, niets gewijzigd: ' + e); return false; }
    if (wijzig(lijst) === false) return true; // niets veranderd
    const nu = Date.now(), grens = nu - APPARAAT_ACTIEF_DAGEN * 86400000;
    const blijft = (x) => x && (x.p ? x.p > nu : (x.h ? true : x.t >= grens));
    const ids = Object.keys(lijst).filter(k => blijft(lijst[k]))
      .sort((a, b) => (lijst[b].h ? 1 : 0) - (lijst[a].h ? 1 : 0) || lijst[b].t - lijst[a].t) // sleutels gaan voor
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

/** Bij elke aanroep: naam en "laatst gezien" bijwerken; actie=afmelden haalt het apparaat weg. */
function meldApparaat_(e, rol) {
  const par = (e && e.parameter) || {};
  const id = String(par.apparaat || '');
  if (!geldigNummer_(id)) return;
  const opgegeven = String(par.naam || '').replace(/[\u0000-\u001f<>"'&\\]/g, '').trim().slice(0, 40);
  const afmelden = par.actie === 'afmelden';
  const hoofd = rol === 'hoofd';
  const nu = Date.now();
  const oud = leesApparaten_(PropertiesService.getScriptProperties())[id];
  // Zonder naam de bekende naam houden (niet overschrijven met "Onbekend apparaat")
  const naam = opgegeven || (oud && !oud.p && oud.n) || 'Onbekend apparaat';
  if (afmelden && !oud) return;
  if (!afmelden && oud && oud.n === naam && !oud.p && !!oud.hoofd === hoofd && nu - oud.t < APPARAAT_BIJWERKEN_MIN * 60000) return; // niets nieuws
  let eersteKeer = false, vervangen = 0;
  const gelukt = wijzigApparaten_(function (lijst) {
    if (afmelden) { delete lijst[id]; return; }
    const x = lijst[id] || {};
    eersteKeer = !!(x.p && x.h); // koppelcode is net gebruikt (binnen het slot: twee gelijktijdige aanroepen geven één mail)
    // Opnieuw gekoppeld (bijv. een iPhone die zijn gegevens kwijt was): de oude koppeling(en) met dezelfde naam
    // afsluiten, zodat er geen sleutels blijven werken die niemand meer gebruikt. Hoofdapparaten en
    // Home Assistant blijven staan. "iPhone · Safari" en "iPhone · app" zijn verschillende namen.
    if (eersteKeer && !hoofd) {
      Object.keys(lijst).forEach(function (k) {
        const y = lijst[k];
        if (k !== id && k !== HA_APPARAAT && y && y.h && !y.hoofd && !y.p && y.n === naam) { delete lijst[k]; vervangen++; }
      });
    }
    x.n = naam; x.t = nu;
    delete x.p; // koppeling is gebruikt
    if (hoofd) x.hoofd = true; else delete x.hoofd;
    lijst[id] = x;
  });
  // Beveiliging: meteen laten weten (ook 's nachts), zodat een onbekende koppeling direct opvalt
  if (gelukt && eersteKeer) {
    stuurMail_('BitCheck: nieuw apparaat gekoppeld',
      'Er is zojuist een nieuw apparaat gekoppeld aan BitCheck: ' + naam + '.\n' +
      'Tijdstip: ' + Utilities.formatDate(new Date(nu), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm') + '.\n' +
      (vervangen ? 'De oude koppeling van ' + naam + ' is daarbij afgesloten' + (vervangen > 1 ? ' (' + vervangen + ' stuks)' : '') + '.\n' : '') +
      '\nWas u dit zelf? Dan hoeft u niets te doen.\n' +
      'Was u dit niet? Open BitCheck op uw hoofdapparaat, tik op ⚙️ en tik bij dit apparaat op "Afsluiten". ' +
      'Maak daarna in de sheet een nieuwe toegangscode (menu Bitvavo → Nieuwe toegangscode).');
  }
}

/** Hoofdapparaat: nieuwe eigen sleutel maken voor een apparaat dat nog gekoppeld moet worden. */
function nieuwApparaat_() {
  const tekens = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
  const id = bytes.slice(0, 16).map(function (b) { return tekens[(b & 255) % 36]; }).join('');
  const sleutel = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  const nu = Date.now();
  let vol = false;
  const ok = wijzigApparaten_(function (lijst) {
    if (Object.keys(lijst).filter(k => lijst[k] && lijst[k].h).length >= MAX_APPARATEN - 5) { vol = true; return false; }
    lijst[id] = { n: 'Nieuw apparaat (nog niet gekoppeld)', t: nu, h: sleutelHash_(sleutel), p: nu + APPARAAT_KOPPEL_MIN * 60000 };
  });
  if (vol) return { error: 'Er zijn al te veel apparaten gekoppeld. Sluit eerst een oud apparaat af.' };
  if (!ok) return { error: 'Het lukte even niet. Probeer het opnieuw.' };
  return { apparaat: id, sleutel: sleutel, geldigMin: APPARAAT_KOPPEL_MIN };
}

/** Hoofdapparaat: een ander apparaat afsluiten (zijn sleutel werkt daarna niet meer). */
function sluitApparaatAf_(id) {
  if (!geldigNummer_(id)) return { error: 'Onbekend apparaat.' };
  let gevonden = false;
  const ok = wijzigApparaten_(function (lijst) {
    if (!lijst[id]) return false;
    gevonden = true;
    delete lijst[id];
  });
  if (!ok) return { error: 'Het lukte even niet. Probeer het opnieuw.' };
  return gevonden ? { ok: true } : { error: 'Dit apparaat staat niet (meer) in de lijst.' };
}

/**
 * Hoofdapparaat: alleen dit apparaat blijft hoofdapparaat. Maakt een nieuwe hoofdsleutel die alleen dit
 * apparaat terugkrijgt; andere apparaten met de oude hoofdsleutel werken niet meer (apparaten met een eigen
 * sleutel blijven werken). Lukt het opslaan op het apparaat niet: menu Bitvavo → Nieuwe toegangscode.
 */
function alleenDitHoofdapparaat_(id) {
  const nieuw = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const ok = wijzigApparaten_(function (lijst) {
    Object.keys(lijst).forEach(k => { if (k !== id && lijst[k] && lijst[k].hoofd && !lijst[k].h) delete lijst[k]; });
  });
  if (!ok) return { error: 'Het lukte even niet. Probeer het opnieuw.' };
  PropertiesService.getScriptProperties().setProperty('DASHBOARD_TOKEN', nieuw);
  const naam = (leesApparaten_(PropertiesService.getScriptProperties())[id] || {}).n || 'onbekend apparaat';
  stuurMail_('BitCheck: hoofdapparaat veranderd',
    'De hoofdsleutel van BitCheck is zojuist vernieuwd. Alleen dit apparaat is nu hoofdapparaat: ' + naam + '.\n' +
    'Tijdstip: ' + Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm') + '.\n\n' +
    'Was u dit zelf? Dan hoeft u niets te doen.\n' +
    'Was u dit niet? Maak dan meteen in de sheet een nieuwe toegangscode (menu Bitvavo → Nieuwe toegangscode) en koppel uw eigen apparaten opnieuw.');
  return { token: nieuw };
}

/** Voor het hoofdapparaat en het tabblad Dashboard: alle apparaten, nieuwste eerst (zonder vingerafdruk). */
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
// vulHistorieAan — eenmalig: ontbrekende dagen in tabblad "Historie" aanvullen
// vanaf de startdatum (Overzicht!B2) t/m gisteren.
// Aanname: het aantal BTC is sinds de startdatum niet veranderd.
// ===========================================================================
function vulHistorieAan() {
  const tz = 'Europe/Amsterdam';
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ov = ss.getSheetByName('Overzicht');
  const hist = ss.getSheetByName('Historie');

  const startTxt = ov.getRange('B2').getDisplayValue().trim();       // dd-MM-yyyy
  const inleg = Number(ov.getRange('B3').getValue());
  const aantalBtc = Number(ov.getRange('B5').getValue());
  const opgenomen = Number(ov.getRange('B7').getValue());
  const [sd, sm, sy] = startTxt.split('-').map(Number);
  if (!sd || !inleg || !aantalBtc) throw new Error('Startdatum, inleg of aantal BTC ontbreekt in Overzicht.');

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
  Logger.log('Historie aangevuld: ' + toegevoegd + ' dag(en) toegevoegd, totaal ' + sorted.length + ' rijen: ' + sorted.map(r => r[0]).join(', '));
}

// ===========================================================================
// Zakgeld-seintjes
//  bedrag : wat er uitgehaald wordt (zelf gekozen, standaard UITHAAL_BEDRAG_EUR)
//  grens  : bedrag + veiligheidsmarge (10%, minstens € 20); pas dan komt het seintje,
//           zodat er na het verkopen nog wat speling is als de prijs intussen beweegt
//  fase 'wacht'   : Bitcoin nog geen 'grens' meer waard dan de inleg
//  fase 'klaar'   : wel -> mail 1 ("u kunt nu verkopen, wacht eventueel nog even") en de hoogste prijs volgen
//  fase 'verkoop' : prijs zakt UITHAAL_DALING_PCT onder de hoogste prijs (maar nooit
//                   onder de grens) -> mail 2 ("nu verkopen")
//  Terug naar 'wacht' zodra het overschot onder 75% van het bedrag zakt (bijv. na het uithalen).
// ===========================================================================

/** Veiligheidsmarge bij een bedrag (zelfde formule als margeVoor() op de website). */
function uithaalMarge_(bedrag) { return Math.max(UITHAAL_MARGE_MIN, Math.round(bedrag * UITHAAL_MARGE_PCT)); }

/** Gekozen bedrag, marge, grens en resetgrens. */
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
  // Aantal BTC bij mail 1: is het nu minder, dan heeft u zelf verkocht en is er geen mail 2 meer nodig
  const btcBijMail1 = Number(props.getProperty('UITHAAL_BTC') || 0);
  const zelfVerkocht = btcBijMail1 > 0 && aantalBtc < btcBijMail1 * 0.999;

  if (overschot < ins.reset) {
    // Na mail 1 zo snel gezakt dat het moment voor mail 2 binnen één minuut voorbij was: toch nog laten weten
    if (fase === 'klaar' && btcBijMail1 > 0 && !zelfVerkocht) stuurNuVerkopenMail_(piek || liveKoers, liveKoers, overschot, ins, true);
    props.setProperty('UITHAAL_FASE', 'wacht');
    props.deleteProperty('UITHAAL_PIEK');
    props.deleteProperty('UITHAAL_BTC');
    return;
  }

  // Na mail 1 of 2 zelf verkocht: geen 'nu verkopen' meer, het seintje begint opnieuw te tellen
  // (zit er daarna nog genoeg winst in, dan komt bij de volgende ronde weer mail 1).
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
    stuurMail_('Bitcoin: u kunt nu ' + eurTekst_(ins.bedrag) + ' zakgeld uithalen',
      'Goed nieuws!\n\n' +
      '1 Bitcoin kost nu ' + eurTekst_(liveKoers) + '.\n' +
      'Uw Bitcoin is nu ' + eurTekst_(overschot) + ' meer waard dan uw inleg (' + eurTekst_(inleg) + ').\n' +
      'U kunt nu veilig voor ' + eurTekst_(ins.bedrag) + ' verkopen: er zit nog ' + eurTekst_(overschot - ins.bedrag) + ' speling boven, en uw inleg blijft gewoon staan.\n\n' +
      'Tip: wacht eventueel nog even. Zolang de prijs stijgt, wordt het alleen maar meer.\n' +
      'Wij houden de hoogste prijs bij. Zakt de prijs ' + Math.round(UITHAAL_DALING_PCT * 100) + '% onder de hoogste stand (nu: bij ' + eurTekst_(verkoopBij) + ' per Bitcoin), dan krijgt u een tweede mail: "ALERT VERKOOP NU!".\n\n' +
      'Wilt u niet wachten? Dan kunt u ook nu al verkopen in de Bitvavo-app.');
    return;
  }

  if (fase === 'klaar') {
    if (liveKoers > piek) { piek = liveKoers; props.setProperty('UITHAAL_PIEK', String(piek)); }
    const verkoopBij = Math.max(piek * (1 - UITHAAL_DALING_PCT), grensKoers);
    if (liveKoers > verkoopBij || piek <= grensKoers) return;
    props.setProperty('UITHAAL_FASE', 'verkoop');
    stuurNuVerkopenMail_(piek, liveKoers, overschot, ins, false);
  }
  // fase 'verkoop': niets meer sturen tot het overschot onder de resetgrens is gezakt
}

/** Mail 2 "nu verkopen". snel = de prijs zakte binnen één minuut voorbij het verkoopmoment. */
function stuurNuVerkopenMail_(piek, liveKoers, overschot, ins, snel) {
  const bedrag = overschot >= ins.bedrag ? ins.bedrag : Math.floor(overschot / 10) * 10;
  if (bedrag < 10) {
    stuurMail_('Bitcoin: de prijs is snel gezakt, nu geen zakgeld',
      'De prijs van Bitcoin is snel gezakt: van ' + eurTekst_(piek) + ' naar ' + eurTekst_(liveKoers) + '.\n' +
      'Uw Bitcoin is nu niet meer waard dan uw inleg, dus er is nu geen zakgeld om uit te halen.\n' +
      'Uw inleg blijft gewoon staan. Het seintje begint opnieuw: u krijgt weer een mail als ' + eurTekst_(ins.bedrag) + ' er opnieuw in zit.');
    return;
  }
  // Onderwerp en eerste zin op verzoek van de gebruiker (14-12-2026).
  stuurMail_('ALERT VERKOOP NU!',
    'Dit is nu de juiste prijs om te verkopen, verkoop nu je winst!\n\n' +
    'De prijs van Bitcoin zakt' + (snel ? ' snel' : '') + ' van de hoogste stand (' + eurTekst_(piek) + ') naar ' + eurTekst_(liveKoers) + '.\n' +
    (snel ? 'Het ging zo snel dat er nu minder over is dan ' + eurTekst_(ins.bedrag) + '. Wilt u toch iets vastzetten, dan kan dat nu.\n\n'
          : 'Dit is een goed moment om uw zakgeld vast te zetten.\n\n') +
    'Zo doet u dat in de Bitvavo-app:\n' +
    '1. Verkoop voor ' + eurTekst_(bedrag) + ' aan Bitcoin.\n' +
    "2. Maak de euro's over naar uw bankrekening.\n\n" +
    'Uw Bitcoin is nu ' + eurTekst_(overschot) + ' meer waard dan uw inleg. Uw inleg blijft gewoon staan.\n' +
    'Let op: de prijs verandert steeds. Kijk in de app wat het op dit moment is.' +
    (snel ? '\n\nHet seintje begint daarna opnieuw te tellen.' : ''));
}

// Jaardoel zakgeld: getal, 0 = bewust geen doel, null = nog nooit ingesteld (website gebruikt dan haar eigen waarde)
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
  return '€ ' + String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, '.').replace(/^/, r < 0 ? '-' : '');
}

function stuurMail_(onderwerp, tekst, bijlagen) {
  const email = Session.getEffectiveUser().getEmail() || Session.getActiveUser().getEmail();
  if (!email) return;
  const opties = bijlagen && bijlagen.length ? { attachments: bijlagen } : {};
  MailApp.sendEmail(email, onderwerp, tekst + '\n\n— BitCheck', opties);
}

// ===========================================================================
// Stille uren (Amsterdamse tijd): niet-dringende mails wachten tot de ochtend.
//  - Wachten: koersalarm, verkoop uitgevoerd, storing/hersteld, grote beweging
//    (eigen nachtlogica), Box 3 op 1 januari.
//  - Altijd direct: €200-seintje en 'nu verkopen' (tijdgevoelig), weekmail (overdag).
//  - Wachtrij in Scripteigenschap MAIL_WACHTRIJ; de eerste ophaalronde na STIL_TOT
//    verstuurt alles. Is een storing in de nacht al verholpen, dan vervallen beide mails.
// ===========================================================================
const STIL_VAN = 22; // vanaf 22:00 ...
const STIL_TOT = 8;  // ... tot 8:00

function isStilUur_(nu) {
  const uur = Number(Utilities.formatDate(nu || new Date(), 'Europe/Amsterdam', 'H'));
  return uur >= STIL_VAN || uur < STIL_TOT;
}

function leesWachtrij_(props) {
  try { const r = JSON.parse(props.getProperty('MAIL_WACHTRIJ') || '[]'); return Array.isArray(r) ? r : []; }
  catch (e) { return []; }
}

/** Zoals stuurMail_, maar tijdens de stille uren in de wachtrij. soort: label, bijv. 'storing' of 'hersteld'. */
function stuurMailStil_(onderwerp, tekst, soort) {
  const nu = new Date();
  if (!isStilUur_(nu)) { stuurMail_(onderwerp, tekst); return; }
  const props = PropertiesService.getScriptProperties();
  let rij = leesWachtrij_(props);
  if (soort === 'hersteld' && rij.some(function (m) { return m.soort === 'storing'; })) {
    rij = rij.filter(function (m) { return m.soort !== 'storing'; }); // storing al verholpen: geen van beide mails
  } else {
    rij.push({ onderwerp: onderwerp, tekst: tekst, soort: soort || '', tijd: nu.getTime() });
  }
  // Een Scripteigenschap mag niet te groot worden: oudste eerst laten vallen.
  while (rij.length > 1 && JSON.stringify(rij).length > 8000) rij.shift();
  if (rij.length) props.setProperty('MAIL_WACHTRIJ', JSON.stringify(rij)); else props.deleteProperty('MAIL_WACHTRIJ');
}

/** Na de stille uren: wachtende mails versturen, met het tijdstip erbij. */
function verstuurWachtrij_() {
  if (isStilUur_(new Date())) return;
  const props = PropertiesService.getScriptProperties();
  const rij = leesWachtrij_(props);
  if (!rij.length) return;
  props.deleteProperty('MAIL_WACHTRIJ'); // eerst wissen: nooit twee keer sturen
  rij.forEach(function (m) {
    const tijd = Utilities.formatDate(new Date(m.tijd), 'Europe/Amsterdam', 'HH:mm');
    stuurMail_(m.onderwerp, '(Deze melding is van vannacht ' + tijd + ' uur. Hij is tot de ochtend bewaard.)\n\n' + m.tekst);
  });
}

// ===========================================================================
// Tabblad "Transacties": alles wat Bitvavo aan transacties kent, nieuwste bovenaan.
//  - Aankopen en verkopen (BTC-EUR)
//  - Euro's gestort (bank -> Bitvavo) en opgenomen (Bitvavo -> bank)
//  - Bitcoin ontvangen en verzonden (bijv. naar de Trezor-kluis)
// Wordt bij elke ophaalronde helemaal opnieuw geschreven; zelf iets invullen heeft dus geen zin.
// ===========================================================================
function syncTransacties_(ss, apiKey, apiSecret) {
  const lijst = (x) => (Array.isArray(x) ? x : []);
  const status = (s) => ({ completed: 'Afgerond', awaiting_processing: 'In behandeling', awaiting_email_confirmation: 'Wacht op bevestiging', awaiting_bank_transfer_processing: 'In behandeling', processing: 'In behandeling', pending: 'In behandeling', canceled: 'Geannuleerd', cancelled: 'Geannuleerd', failed: 'Mislukt' }[s] || s || '');
  const getal = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
  // Nieuwe bron: volledige rekeninggeschiedenis (ook verkopen via de eenvoudige knop),
  // aangevuld met oudere regels uit de oude bronnen (die gaan verder terug in de tijd).
  const historie = leesRekeninghistorie_(apiKey, apiSecret, status);
  const rijen = [];

  // 1. Aankopen en verkopen
  lijst(bitvavoPrivateGet_('/v2/trades?market=BTC-EUR&limit=1000', apiKey, apiSecret)).forEach(t => {
    const btc = getal(t.amount), koers = getal(t.price), bedrag = btc * koers;
    let kosten = getal(t.fee);
    if (t.feeCurrency && t.feeCurrency !== 'EUR') kosten = kosten * koers;
    const verkoop = t.side === 'sell';
    rijen.push([new Date(Number(t.timestamp)), verkoop ? 'Verkoop' : 'Aankoop', verkoop ? -btc : btc, koers, bedrag, kosten,
      verkoop ? bedrag - kosten : -(bedrag + kosten), t.settled === false ? 'In behandeling' : 'Afgerond', t.orderId || t.id || '']);
  });

  // 2. Stortingen (euro's of Bitcoin naar Bitvavo)
  lijst(bitvavoPrivateGet_('/v2/depositHistory?limit=500', apiKey, apiSecret)).forEach(d => {
    const bedrag = getal(d.amount), kosten = getal(d.fee), datum = new Date(Number(d.timestamp));
    if (d.symbol === 'EUR') rijen.push([datum, 'Euro gestort (bank → Bitvavo)', '', '', bedrag, kosten, '', status(d.status), d.paymentId || d.txId || '']);
    else if (d.symbol === 'BTC') rijen.push([datum, 'Bitcoin ontvangen op Bitvavo', bedrag, '', '', '', '', status(d.status), d.txId || '']);
  });

  // 3. Opnames (euro's naar de bank, Bitcoin naar bijv. de Trezor)
  lijst(bitvavoPrivateGet_('/v2/withdrawalHistory?limit=500', apiKey, apiSecret)).forEach(w => {
    const bedrag = getal(w.amount), kosten = getal(w.fee), datum = new Date(Number(w.timestamp));
    if (w.symbol === 'EUR') rijen.push([datum, 'Euro opgenomen (Bitvavo → bank)', '', '', bedrag, kosten, '', status(w.status), w.txId || '']);
    else if (w.symbol === 'BTC') rijen.push([datum, 'Bitcoin verzonden (bijv. naar Trezor)', -bedrag, '', '', '', '', status(w.status), w.txId || '']);
  });

  if (historie && historie.length) {
    const oudste = Math.min.apply(null, historie.map(x => x[0].getTime()));
    schrijfTransacties_(ss, historie.concat(rijen.filter(x => x[0].getTime() < oudste - 60000)));
  } else {
    schrijfTransacties_(ss, rijen);
  }
  if (!historie) return false;
  meldNieuweVerkopen_(historie, ss);
  return true;
}

function schrijfTransacties_(ss, rijen) {
  rijen = rijen.filter(x => x[0] instanceof Date && x[0] >= TRANSACTIES_VANAF);
  rijen.sort((x, y) => y[0] - x[0]);

  let sh = ss.getSheetByName('Transacties');
  if (!sh) sh = ss.insertSheet('Transacties');
  const kop = ['Datum & tijd', 'Soort', 'Bitcoin (+ erbij / − eraf)', 'Koers (EUR)', 'Bedrag (EUR)', 'Kosten (EUR)', 'Netto (+ ontvangen / − betaald)', 'Status', 'Referentie'];
  const n = kop.length;

  sh.getRange(1, 1, 1, n).setValues([kop]);

  // Kopopmaak gelijk aan de andere tabbladen
  const voorbeeld = ss.getSheetByName('Afgehandelde Orders');
  if (voorbeeld) voorbeeld.getRange(1, 1).copyFormatToRange(sh, 1, n, 1, 1);
  else sh.getRange(1, 1, 1, n).setFontWeight('bold');
  sh.setFrozenRows(1);

  if (!rijen.length) {
    schrijfRijen_(sh, [['Nog geen transacties gevonden bij Bitvavo.', '', '', '', '', '', '', '', '']], n);
    return;
  }
  schrijfRijen_(sh, rijen, n); // eerst schrijven, dan de rest eronder wissen: nooit even leeg
  sh.getRange(2, 1, rijen.length, 1).setNumberFormat('dd-mm-yyyy hh:mm');
  sh.getRange(2, 3, rijen.length, 1).setNumberFormat('+0.00000000;-0.00000000;""');
  sh.getRange(2, 4, rijen.length, 4).setNumberFormat('€ #,##0.00;€ -#,##0.00;""');
  sh.getRange(2, 7, rijen.length, 1).setNumberFormat('+€ #,##0.00;-€ #,##0.00;""');
  [130, 270, 170, 110, 120, 110, 200, 120, 200].forEach((w, i) => sh.setColumnWidth(i + 1, w));
  sh.getRange(1, 1, 1, n).setWrap(true);
  sh.getRange(2, 9, rijen.length, 1).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
}

// ===========================================================================
// "Al naar de bank gehaald" (Overzicht!B7)
//   = START_GEZETTE_WINST_BANK (Scripteigenschap START_OPGENOMEN_EUR)
//   + alle euro-opnames naar de bank daarna
//   + euro's die nog op Bitvavo staan (verkocht, nog niet overgemaakt)
// Werkt voor elke manier van verkopen. Geeft null bij een fout (dan blijft de oude berekening).
// ===========================================================================
function berekenOpgenomen_(apiKey, apiSecret, eurSaldo) {
  try {
    const lijst = (x) => (Array.isArray(x) ? x : []);
    const opnames = lijst(bitvavoPrivateGet_('/v2/withdrawalHistory?symbol=EUR&limit=500', apiKey, apiSecret))
      .filter(w => Number(w.timestamp) > OPNAMES_TELLEN_VANAF && !/cancel|fail/i.test(String(w.status || '')))
      .reduce((t, w) => t + (parseFloat(w.amount) || 0), 0);
    let saldo = eurSaldo;
    if (!(typeof saldo === 'number' && isFinite(saldo))) {
      const bal = lijst(bitvavoPrivateGet_('/v2/balance?symbol=EUR', apiKey, apiSecret));
      saldo = bal.length ? (parseFloat(bal[0].available) || 0) + (parseFloat(bal[0].inOrder) || 0) : 0;
    }
    PropertiesService.getScriptProperties().setProperty('EUR_SALDO_BITVAVO', String(saldo));
    return Math.round((START_GEZETTE_WINST_BANK + opnames + saldo) * 100) / 100;
  } catch (e) {
    Logger.log('Opgenomen berekenen mislukt: ' + e);
    return null;
  }
}

// Zakgeld voor het dashboard: euro-opnames naar de bank sinds de startdatum (uit tabblad Transacties)
function zakgeldLijst_(ss, startTxt) {
  const sh = ss.getSheetByName('Transacties');
  if (!sh || sh.getLastRow() < 2) return [];
  const p = String(startTxt || '').split('-').map(Number);
  const start = p.length === 3 ? new Date(p[2], p[1] - 1, p[0]).getTime() : 0;
  return sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues()
    .filter(r => r[0] instanceof Date && String(r[1]).indexOf('Euro opgenomen') === 0 && r[0].getTime() >= start
      && ['Geannuleerd', 'Mislukt'].indexOf(String(r[7])) < 0)
    .map(r => ({ datum: Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm'), eur: Number(r[4]) || 0 }));
}

// ===========================================================================
// Volledige rekeninggeschiedenis van Bitvavo (/v2/account/history).
// Bevat ook verkopen en aankopen via de eenvoudige koop/verkoop-knop in de app,
// die niet in de lijst met handelsopdrachten staan. Geeft null als het niet lukt.
// ===========================================================================
function leesRekeninghistorie_(apiKey, apiSecret, status) {
  try {
    const items = [];
    for (let pagina = 1; pagina <= 20; pagina++) {
      const r = bitvavoPrivateGet_('/v2/account/history?maxItems=100&page=' + pagina, apiKey, apiSecret);
      if (!r || !Array.isArray(r.items)) return null;
      items.push.apply(items, r.items);
      if (!r.totalPages || pagina >= r.totalPages) break;
    }
    const getal = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
    const rijen = [];
    items.forEach(t => {
      const datum = new Date(t.executedAt);
      if (isNaN(datum)) return;
      const kosten = t.feesCurrency === 'EUR' ? getal(t.feesAmount) : 0;
      if (t.type === 'sell' && t.sentCurrency === 'BTC') {
        const btc = getal(t.sentAmount), bruto = getal(t.receivedAmount);
        rijen.push([datum, 'Verkoop', -btc, getal(t.priceAmount), bruto, kosten, bruto - kosten, 'Afgerond', t.transactionId || '']);
      } else if (t.type === 'buy' && t.receivedCurrency === 'BTC') {
        const btc = getal(t.receivedAmount), bedrag = getal(t.sentAmount);
        rijen.push([datum, 'Aankoop', btc, getal(t.priceAmount), bedrag, kosten, -(bedrag + kosten), 'Afgerond', t.transactionId || '']);
      } else if (t.type === 'deposit' && t.receivedCurrency === 'EUR') {
        rijen.push([datum, 'Euro gestort (bank → Bitvavo)', '', '', getal(t.receivedAmount), kosten, '', 'Afgerond', t.transactionId || '']);
      } else if (t.type === 'deposit' && t.receivedCurrency === 'BTC') {
        rijen.push([datum, 'Bitcoin ontvangen op Bitvavo', getal(t.receivedAmount), '', '', '', '', 'Afgerond', t.transactionId || '']);
      } else if (t.type === 'withdrawal' && t.sentCurrency === 'EUR') {
        rijen.push([datum, 'Euro opgenomen (Bitvavo → bank)', '', '', getal(t.sentAmount), kosten, '', 'Afgerond', t.transactionId || '']);
      } else if (t.type === 'withdrawal' && t.sentCurrency === 'BTC') {
        rijen.push([datum, 'Bitcoin verzonden (bijv. naar Trezor)', -getal(t.sentAmount), '', '', '', '', 'Afgerond', t.transactionId || '']);
      }
      // overige soorten (zoals staking-beloningen in andere munten) worden overgeslagen
    });
    return rijen;
  } catch (e) {
    Logger.log('Rekeninggeschiedenis lezen mislukt: ' + e);
    return null;
  }
}

// Alle aankopen voor de stippen in de koersgrafiek (uit tabblad Transacties).
// Ook kopen via de eenvoudige koopknop in de app, die niet bij Afgehandelde Orders staan.
function aankopenLijst_(ss) {
  const sh = ss.getSheetByName('Transacties');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues()
    .filter(r => r[0] instanceof Date && String(r[1]) === 'Aankoop' && ['Geannuleerd', 'Mislukt'].indexOf(String(r[7])) < 0)
    .map(r => {
      const bedrag = Number(r[4]) || 0, kosten = Number(r[5]) || 0;
      return {
        datum: Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm:ss'),
        btc: Math.abs(Number(r[2]) || 0),
        koers: Number(r[3]) || null,
        bedrag: bedrag,
        kosten: kosten,
        totaal: Math.abs(Number(r[6])) || bedrag + kosten, // betaald inclusief kosten
      };
    });
}

// Alle verkopen voor het dashboard (uit tabblad Transacties), nieuwste eerst
function verkopenLijst_(ss) {
  const sh = ss.getSheetByName('Transacties');
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues()
    .filter(r => r[0] instanceof Date && String(r[1]) === 'Verkoop')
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
// Verkoopmail via de rekeninggeschiedenis: werkt voor elke manier van verkopen
// (eenvoudige verkoopknop in de app én klaargezette opdrachten).
// Bij de allereerste keer worden bestaande verkopen alleen genoteerd, niet gemaild.
// ===========================================================================
function meldNieuweVerkopen_(rijen, ss) {
  const props = PropertiesService.getScriptProperties();
  const verkopen = rijen.filter(r => r[1] === 'Verkoop' && r[8]);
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
    return '€ ' + d[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + d[1];
  };
  const btc = (n) => Math.abs(Number(n)).toFixed(8).replace('.', ',');
  const ov = ss.getSheetByName('Overzicht') || ss.getSheets()[0];
  SpreadsheetApp.flush();
  let tekst = (nieuw.length === 1 ? 'Er is Bitcoin verkocht' : 'Er is ' + nieuw.length + ' keer Bitcoin verkocht') + ' op Bitvavo:\n\n';
  nieuw.sort((a, b) => a[0] - b[0]).forEach(r => {
    tekst += '- ' + Utilities.formatDate(r[0], 'Europe/Amsterdam', 'dd-MM-yyyy') + ' om ' + Utilities.formatDate(r[0], 'Europe/Amsterdam', 'HH:mm:ss') + '\n' +
      '  ' + btc(r[2]) + ' BTC verkocht à ' + cent(r[3]) + ' per Bitcoin\n' +
      '  Opbrengst ' + cent(r[4]) + (r[5] ? ' − kosten ' + cent(r[5]) : '') + ' = ' + cent(r[6]) + '\n\n';
  });
  tekst += 'Het geld staat nu op uw Bitvavo-rekening. Maak het over naar uw bank, dan telt het in het dashboard mee als zakgeld.\n\n' +
    'Totale winst in het dashboard: ' + ov.getRange('B9').getDisplayValue() + ' (' + ov.getRange('B10').getDisplayValue() + ')';
  stuurMailStil_(nieuw.length === 1 ? 'Bitcoin verkocht: ' + cent(nieuw[0][6]) + ' ontvangen' : 'Bitcoin verkocht (' + nieuw.length + ' keer)', tekst, 'verkoop');
}

// ===========================================================================
// Koersalarm: e-mail als de prijs boven of onder een gekozen bedrag komt.
// In te stellen via menu Bitvavo in de sheet. Gaat één keer af en staat daarna uit.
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
    stuurMailStil_('Koersalarm: Bitcoin is boven ' + eurTekst_(a.boven),
      '1 Bitcoin kost nu ' + eurTekst_(koers) + '. Dat is boven uw grens van ' + eurTekst_(a.boven) + '.\n\n' +
      'Dit alarm staat nu uit. Een nieuw alarm instellen kan in de sheet: menu Bitvavo → Koersalarm instellen…', 'koersalarm');
    delete a.boven; veranderd = true;
  }
  if (a.onder && koers <= a.onder) {
    stuurMailStil_('Koersalarm: Bitcoin is onder ' + eurTekst_(a.onder),
      '1 Bitcoin kost nu ' + eurTekst_(koers) + '. Dat is onder uw grens van ' + eurTekst_(a.onder) + '.\n\n' +
      'Dit alarm staat nu uit. Een nieuw alarm instellen kan in de sheet: menu Bitvavo → Koersalarm instellen…', 'koersalarm');
    delete a.onder; veranderd = true;
  }
  if (veranderd) props.setProperty('KOERS_ALARM', JSON.stringify(a));
}

// ===========================================================================
// Grote koersbeweging: e-mail als de prijs binnen een uur BEWEGING_PCT of meer
// stijgt of daalt. Alleen een melding, geen advies.
//  - Gemeten met de slotprijzen van de 5-minutencandles van het afgelopen uur:
//    de prijs nu tegenover het laagste (stijging) of hoogste (daling) punt.
//  - Na een melding BEWEGING_PAUZE_UUR geen nieuwe in dezelfde richting.
//  - Stille uren (STIL_VAN-STIL_TOT): niets sturen, wel onthouden. Daarna komt
//    één mail "vannacht"; de grootste beweging van de nacht telt.
// ===========================================================================
const BEWEGING_PCT = 0.05;
const BEWEGING_PAUZE_UUR = 3;

/** candles: Bitvavo [[tijd, open, hoog, laag, slot, volume], ...]. Geeft {richting, pct, van, naar} of null. */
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
    stuurMail_('Bitcoin is vannacht snel ' + (omhoog ? 'gestegen' : 'gedaald') + ' (' + (omhoog ? '+' : '-') + pctTekst_(nacht.pct) + ' in een uur)',
      'Vannacht rond ' + tijd + ' uur is de prijs van 1 Bitcoin binnen een uur flink ' + (omhoog ? 'gestegen' : 'gedaald') + ':\n' +
      'van ' + eurTekst_(nacht.van) + ' naar ' + eurTekst_(nacht.naar) + ' (' + (omhoog ? '+' : '-') + pctTekst_(nacht.pct) + ').\n\n' +
      'Nu kost 1 Bitcoin ' + eurTekst_(koers) + '.\n\n' +
      'Dit is alleen een melding, geen advies om te kopen of te verkopen. Op het dashboard ziet u hoe het er nu voor staat.');
    props.setProperty('BEWEGING_LAATST', JSON.stringify({ richting: nacht.richting, tijd: nu.getTime() }));
    return;
  }

  if (!b) return;
  let laatst = null;
  try { laatst = JSON.parse(props.getProperty('BEWEGING_LAATST') || 'null'); } catch (e) { laatst = null; }
  if (laatst && laatst.richting === b.richting && nu.getTime() - laatst.tijd < BEWEGING_PAUZE_UUR * 3600000) return;

  const omhoog = b.richting === 'omhoog';
  stuurMail_('Bitcoin is snel ' + (omhoog ? 'gestegen' : 'gedaald') + ' (' + (omhoog ? '+' : '-') + pctTekst_(b.pct) + ' in een uur)',
    'De prijs van 1 Bitcoin is het afgelopen uur flink ' + (omhoog ? 'gestegen' : 'gedaald') + ':\n' +
    'van ' + eurTekst_(b.van) + ' naar ' + eurTekst_(b.naar) + ' (' + (omhoog ? '+' : '-') + pctTekst_(b.pct) + ').\n\n' +
    'Dit is alleen een melding, geen advies om te kopen of te verkopen. Op het dashboard ziet u hoe het er nu voor staat.\n' +
    'U krijgt de komende ' + BEWEGING_PAUZE_UUR + ' uur geen nieuwe melding over een ' + (omhoog ? 'stijging' : 'daling') + '.');
  props.setProperty('BEWEGING_LAATST', JSON.stringify({ richting: b.richting, tijd: nu.getTime() }));
}

// Totaal betaalde kosten aan Bitvavo (uit tabblad Transacties)
function kostenTotaal_(ss) {
  const sh = ss.getSheetByName('Transacties');
  if (!sh || sh.getLastRow() < 2) return { totaal: 0, aantal: 0 };
  let totaal = 0, aantal = 0;
  sh.getRange(2, 6, sh.getLastRow() - 1, 1).getValues().forEach(r => {
    const n = Number(r[0]);
    if (typeof r[0] === 'number' && n > 0) { totaal += n; aantal++; }
  });
  return { totaal: Math.round(totaal * 100) / 100, aantal: aantal };
}

function pctTekst_(f) {
  return (Math.round(Number(f) * 1000) / 10).toFixed(1).replace('.', ',') + '%';
}

// ===========================================================================
// Weekoverzicht: elke zondag (na 10:00) één mail met de stand van zaken.
// ===========================================================================
function stuurWeekmail_(props, ss, sheet, nu) {
  const tz = 'Europe/Amsterdam';
  if (Utilities.formatDate(nu, tz, 'u') !== '7') return;          // alleen op zondag
  if (Number(Utilities.formatDate(nu, tz, 'H')) < 10) return;     // niet vóór 10:00
  const vandaag = Utilities.formatDate(nu, tz, 'dd-MM-yyyy');
  if (props.getProperty('WEEKMAIL_DATUM') === vandaag) return;    // al verstuurd

  const tekst = maakWeekmailTekst_(ss, sheet, nu);
  // Reservekopie van de hele sheet als bijlage (Excel), zodat er elke week een kopie in de mailbox staat
  const kopie = reservekopieBlob_(ss, nu);
  stuurMail_(tekst.onderwerp, tekst.body + (kopie ? '\n\nIn de bijlage: een reservekopie van de sheet (Excel-bestand). Bewaren is genoeg; u hoeft er niets mee te doen.' : ''), kopie ? [kopie] : null);
  props.setProperty('WEEKMAIL_DATUM', vandaag);
}

// ===========================================================================
// Reservekopie: de hele sheet als Excel-bestand (alleen gegevens, geen script en geen sleutels).
// Gaat elke zondag mee met het weekoverzicht; ook via menu Bitvavo → Nu een reservekopie mailen.
// ===========================================================================
function reservekopieBlob_(ss, nu) {
  try {
    const url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { Logger.log('Reservekopie mislukt: HTTP ' + res.getResponseCode()); return null; }
    const naam = 'BitCheck reservekopie ' + Utilities.formatDate(nu || new Date(), 'Europe/Amsterdam', 'yyyy-MM-dd') + '.xlsx';
    PropertiesService.getScriptProperties().setProperty('RESERVEKOPIE_LAATST', new Date().toISOString());
    return res.getBlob().setName(naam);
  } catch (e) {
    Logger.log('Reservekopie mislukt: ' + e);
    return null;
  }
}

function mailReservekopie() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const kopie = reservekopieBlob_(ss, new Date());
  let ui = null;
  try { ui = SpreadsheetApp.getUi(); } catch (e) { /* vanuit de editor */ }
  if (!kopie) { if (ui) ui.alert('Het maken van de reservekopie lukte niet. Probeer het later nog eens.'); return; }
  stuurMail_('Reservekopie BitCheck', 'In de bijlage: een reservekopie van de sheet (Excel-bestand), gemaakt op ' + datumNL_(new Date()) + '.', [kopie]);
  if (ui) ui.alert('De reservekopie is naar uw eigen e-mailadres gestuurd.');
}

// ===========================================================================
// Trezor-herinnering: op 2 januari vragen of het vaste Trezor-saldo (TREZOR_BTC) nog klopt.
// ===========================================================================
function stuurTrezorHerinnering_(props, nu) {
  const tz = 'Europe/Amsterdam';
  if (Utilities.formatDate(nu, tz, 'dd-MM') !== '02-01') return;
  if (isStilUur_(nu)) return;
  const jaar = Utilities.formatDate(nu, tz, 'yyyy');
  if (props.getProperty('TREZOR_MAIL_JAAR') === jaar) return;
  stuurMail_('Klopt het Trezor-saldo nog?', [
    'Het dashboard rekent met ' + btcTekst_(TREZOR_BTC) + ' op de Trezor.',
    'Dat getal wordt niet vanzelf bijgewerkt.',
    '',
    'Kijk in Trezor Suite hoeveel Bitcoin er op de Trezor staat.',
    'Klopt het niet (bijvoorbeeld na een overboeking van of naar Bitvavo)? Pas dan de Scripteigenschap TREZOR_BTC aan.',
    '',
    'Deel nooit de herstelzin (de woorden van de Trezor) met iemand, ook niet met hulp of familie via mail of telefoon.',
  ].join('\n'));
  props.setProperty('TREZOR_MAIL_JAAR', jaar);
}

// ===========================================================================
// Nieuwe toegangscode (DASHBOARD_TOKEN): bijvoorbeeld als een telefoon kwijt is.
// Alle apparaten moeten daarna opnieuw gekoppeld worden; het venster toont een link voor het eerste
// apparaat (deze computer), de rest kan daarna met de koppelcode. Geen QR-code (bewuste keuze 14-12-2026).
// ===========================================================================
function nieuweToegangscode() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('Nieuwe toegangscode maken?',
    'Alle telefoons, tablets en computers die nu het dashboard tonen, krijgen dan geen gegevens meer. ' +
    'U koppelt daarna eerst deze computer met de link die hierna verschijnt, en de andere apparaten met de koppelcode.\n\n' +
    'Doe dit bijvoorbeeld als een telefoon kwijt of gestolen is.', ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;

  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('DASHBOARD_TOKEN', token);
  PropertiesService.getScriptProperties().deleteProperty('APPARATEN'); // oude apparaten kunnen niet meer verbinden

  const api = ScriptApp.getService().getUrl() || '';
  const site = String(instelling_('DASHBOARD_URL', '')).replace(/\/+$/, ''); // adres van uw eigen website, bijv. https://jouw-project.pages.dev
  const goed = /^https:\/\/script\.google\.com\/.+\/exec$/.test(api) && /^https:\/\/[^/]+/.test(site);
  const link = site + '/?api=' + encodeURIComponent(api) + '&token=' + encodeURIComponent(token);
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = HtmlService.createHtmlOutput(
    '<div style="font:16px/1.5 Arial,sans-serif;color:#111">' +
    '<p><b>De nieuwe toegangscode is bewaard.</b> Koppel nu eerst deze computer:</p>' +
    (goed
      ? '<p style="text-align:center;margin:18px 0"><a href="' + esc(link) + '" target="_blank" rel="noopener" style="display:inline-block;background:#111;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:bold">Dashboard op deze computer koppelen</a></p>'
      : '<p style="color:#be123c">Het adres van de web-app of van de website (Scripteigenschap DASHBOARD_URL) is onbekend. Tik op de website bij ⚙️ op "Gegevens wissen" en vul daarna het adres en de nieuwe toegangscode zelf in (Projectinstellingen → Scripteigenschappen → DASHBOARD_TOKEN).</p>') +
    '<p>Was deze computer al gekoppeld? Tik dan eerst in het dashboard bij ⚙️ op "Gegevens wissen" en klik daarna nog een keer op de knop hierboven (een link overschrijft nooit een gekoppeld apparaat).</p>' +
    '<p>Telefoon of tablet: tik daar op ⚙️ (was hij al gekoppeld, tik dan eerst onderaan op "Gegevens wissen") en houd het venster open. Kies op deze computer in het dashboard ⚙️ → "Nieuw apparaat koppelen (code)" en typ de 6 cijfers over op de telefoon of tablet.</p>' +
    '<p style="color:#555;font-size:14px">Stuur de link aan niemand door. Sluit dit venster als u klaar bent.</p></div>'
  ).setWidth(460).setHeight(goed ? 400 : 320);
  ui.showModalDialog(html, 'Nieuwe toegangscode');
}

// ===========================================================================
// Home Assistant: vaste meekijk-sleutel en een klein antwoord (actie=ha)
// ===========================================================================
const HA_APPARAAT = 'homeassistant001'; // 16 tekens a-z0-9, zoals elk apparaatnummer

/** Nieuwe meekijk-sleutel voor Home Assistant (vervangt de vorige; verloopt niet). Geeft { apparaat, sleutel } of { error }. */
function maakHomeAssistantSleutel_() {
  const sleutel = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  const ok = wijzigApparaten_(function (lijst) {
    lijst[HA_APPARAAT] = { n: 'Home Assistant', t: Date.now(), h: sleutelHash_(sleutel) };
  });
  return ok ? { apparaat: HA_APPARAAT, sleutel: sleutel } : { error: 'Het lukte even niet. Probeer het opnieuw.' };
}

/** Kerncijfers voor Home Assistant: zelfde getallen als de website, zonder lijsten. */
function homeAssistantData_(rol) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ov = ss.getSheetByName('Overzicht') || ss.getSheets()[0];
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

/** Menu Bitvavo → Sleutel voor Home Assistant: toont eenmalig de regel voor secrets.yaml. */
function sleutelVoorHomeAssistant() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('Sleutel voor Home Assistant maken?',
    'Home Assistant krijgt een eigen sleutel om mee te kijken (niets veranderen). ' +
    'Een eerdere sleutel voor Home Assistant werkt daarna niet meer. Afsluiten kan altijd op het hoofdapparaat bij ⚙️.',
    ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  const api = ScriptApp.getService().getUrl() || '';
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(api)) { ui.alert('Het adres van de web-app kon niet bepaald worden.'); return; }
  const k = maakHomeAssistantSleutel_();
  if (k.error) { ui.alert(k.error); return; }
  const regel = 'bitcheck_url: "' + api + '?actie=ha&apparaat=' + k.apparaat + '&naam=Home%20Assistant&token=' + k.sleutel + '"';
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = HtmlService.createHtmlOutput(
    '<div style="font:15px/1.5 Arial,sans-serif;color:#111">' +
    '<p><b>Zet deze regel in Home Assistant in het bestand <code>secrets.yaml</code></b> (map config, bijvoorbeeld met de app File editor). Staat er al een regel <code>bitcheck_url:</code>, vervang die dan.</p>' +
    '<textarea readonly onclick="this.select()" style="width:100%;height:110px;font:12px monospace">' + esc(regel) + '</textarea>' +
    '<p>Daarna in Home Assistant: Instellingen → Systeem → Herstarten (of laat het mij doen).</p>' +
    '<p style="color:#555;font-size:13px">Deel deze regel met niemand. Hij wordt nergens bewaard: sluit u dit venster, dan maakt u later gewoon een nieuwe.</p></div>'
  ).setWidth(520).setHeight(340);
  ui.showModalDialog(html, 'Sleutel voor Home Assistant');
}

function maakWeekmailTekst_(ss, sheet, nu) {
  const tz = 'Europe/Amsterdam';
  const vandaag = Utilities.formatDate(nu, tz, 'dd-MM-yyyy');
  const inleg = Number(sheet.getRange('B3').getValue());
  const koers = Number(sheet.getRange('B4').getValue());
  const aantal = Number(sheet.getRange('B5').getValue());
  const winst = Number(sheet.getRange('B9').getValue());
  const winstPct = Number(sheet.getRange('B10').getValue());

  // Stand van een week geleden (tabblad Historie: Datum | Koers | Totale waarde | Winst EUR | Winst %)
  let vorige = null;
  const hist = ss.getSheetByName('Historie');
  if (hist && hist.getLastRow() >= 2) {
    const n = hist.getLastRow() - 1;
    const disp = hist.getRange(2, 1, n, 1).getDisplayValues().flat();
    const vals = hist.getRange(2, 1, n, 5).getValues();
    const weekTerug = Utilities.formatDate(new Date(nu.getTime() - 7 * 86400000), tz, 'dd-MM-yyyy');
    const i = disp.indexOf(weekTerug);
    if (i >= 0 && typeof vals[i][3] === 'number') vorige = { datum: weekTerug, koers: Number(vals[i][1]), winst: Number(vals[i][3]) };
  }

  const regels = [];
  regels.push('Zo staat het ervoor op zondag ' + vandaag + ':');
  regels.push('');
  regels.push(winst >= 0
    ? 'We staan ' + eurTekst_(winst) + ' in de plus (' + pctTekst_(winstPct) + ' meer dan we erin hebben gestopt).'
    : 'We staan ' + eurTekst_(-winst) + ' in de min (' + pctTekst_(-winstPct) + ' minder dan we erin hebben gestopt).');
  if (vorige) {
    const verschil = winst - vorige.winst;
    regels.push('Vergeleken met vorige week (' + vorige.datum + '): ' +
      (Math.abs(verschil) < 1 ? 'ongeveer gelijk.' : eurTekst_(Math.abs(verschil)) + (verschil > 0 ? ' beter.' : ' minder.')));
  }
  regels.push('');
  regels.push('1 Bitcoin kost nu ' + eurTekst_(koers) + (vorige && vorige.koers ? ' (vorige week ' + eurTekst_(vorige.koers) + ').' : '.'));

  // Zakgeld-seintje (gekozen bedrag + marge)
  if (inleg && aantal) {
    const ins = uithaalInstelling_();
    const over = aantal * koers - inleg;
    const grensKoers = (inleg + ins.grens) / aantal;
    regels.push(over >= ins.grens
      ? 'Uw Bitcoin is ' + eurTekst_(over) + ' meer waard dan de inleg: u kunt ' + eurTekst_(ins.bedrag) + ' zakgeld uithalen.'
      : 'Tot het seintje voor ' + eurTekst_(ins.bedrag) + ': nog ' + eurTekst_(ins.grens - over) + ' te gaan (bij een prijs van ongeveer ' + eurTekst_(grensKoers) + ').');
  }

  // Zakgeld dit jaar
  const jaar = Utilities.formatDate(nu, tz, 'yyyy');
  const zakgeld = zakgeldLijst_(ss, sheet.getRange('B2').getDisplayValue())
    .filter(z => String(z.datum).slice(6, 10) === jaar)
    .reduce((t, z) => t + z.eur, 0);
  regels.push('Zakgeld naar de bank in ' + jaar + ': ' + eurTekst_(zakgeld) + '.');

  const a = koersAlarm_();
  if (a.boven || a.onder) {
    regels.push('');
    regels.push('Koersalarm staat aan: ' + [a.boven ? 'boven ' + eurTekst_(a.boven) : '', a.onder ? 'onder ' + eurTekst_(a.onder) : ''].filter(String).join(' en ') + '.');
  }
  regels.push('');
  regels.push('Open het dashboard voor de details.');

  return {
    onderwerp: 'Weekoverzicht Bitcoin: ' + (winst >= 0 ? eurTekst_(winst) + ' in de plus' : eurTekst_(-winst) + ' in de min'),
    body: regels.join('\n'),
  };
}

// ===========================================================================
// Box 3-herinnering: op 1 januari één mail met de waarde op de peildatum.
// De waarde zelf wordt al automatisch vastgelegd in 'Jaaroverzicht / Box 3'.
// ===========================================================================
function stuurBox3Herinnering_(props, ss, nu) {
  const tz = 'Europe/Amsterdam';
  if (Utilities.formatDate(nu, tz, 'dd-MM') !== '01-01') return;
  if (isStilUur_(nu)) return; // niet midden in de nieuwjaarsnacht
  const jaar = Utilities.formatDate(nu, tz, 'yyyy');
  if (props.getProperty('BOX3_MAIL_JAAR') === jaar) return;
  const tekst = maakBox3Tekst_(ss, nu);
  if (!tekst) return;
  stuurMail_(tekst.onderwerp, tekst.body);
  props.setProperty('BOX3_MAIL_JAAR', jaar);
}

function maakBox3Tekst_(ss, nu) {
  const tz = 'Europe/Amsterdam';
  const sh = ss.getSheetByName('Jaaroverzicht / Box 3');
  if (!sh || sh.getLastRow() < 2) return null;
  const peil = Utilities.formatDate(nu, tz, 'dd-MM-yyyy');
  const n = sh.getLastRow() - 1;
  const disp = sh.getRange(2, 1, n, 1).getDisplayValues().flat();
  const i = disp.lastIndexOf(peil);
  if (i < 0) return null;
  const r = sh.getRange(i + 2, 1, 1, 9).getValues()[0];
  // Peildatum | BTC-koers | Trezor | Bitvavo | Totaal | Waarde BTC | Opgenomen | Totale waarde | Toelichting
  const btc = (x) => Number(x).toFixed(8).replace('.', ',');
  const eurSaldo = Number(PropertiesService.getScriptProperties().getProperty('EUR_SALDO_BITVAVO')) || 0;
  const jaarAangifte = Number(Utilities.formatDate(nu, tz, 'yyyy')) - 1;
  const body = [
    'Vandaag is de peildatum voor de belasting (Box 3). De waarde van uw Bitcoin is automatisch vastgelegd:',
    '',
    'Peildatum: 1 januari ' + Utilities.formatDate(nu, tz, 'yyyy'),
    'Prijs van 1 Bitcoin: ' + eurTekst_(r[1]),
    'Aantal Bitcoin: ' + btc(r[4]) + ' (Trezor ' + btc(r[2]) + ', Bitvavo ' + btc(r[3]) + ')',
    'Waarde van de Bitcoin: ' + eurTekst_(r[5]),
    eurSaldo > 0 ? "Daarnaast staan er " + eurTekst_(eurSaldo) + " aan euro's op Bitvavo." : '',
    '',
    'Deze waarde is nodig voor de belastingaangifte over ' + (jaarAangifte + 1) + ' (die u in ' + (jaarAangifte + 2) + ' invult).',
    'U vindt de bedragen ook in de sheet, tabblad "Jaaroverzicht / Box 3".',
  ].filter(x => x !== null).join('\n').replace(/\n\n\n/g, '\n\n');
  return { onderwerp: 'Box 3: waarde van uw Bitcoin op 1 januari ' + Utilities.formatDate(nu, tz, 'yyyy'), body: body };
}

// ===========================================================================
// Tabblad "Dashboard": de sheet als reserve voor de website.
// Toont dezelfde onderdelen als de website (zelfde gegevens via
// bouwDashboardData_), plus een koersgrafiek sinds de start met de aankopen.
// Wordt bij elke ophaalronde opnieuw geschreven; niet met de hand bewerken.
// Live (elke paar seconden) kan een sheet niet: de prijs is die van de laatste ophaalronde.
// ===========================================================================
const DASH_TAB = 'Dashboard';
const DASH_KLEUR = { kop: '#7c4a1e', kopTekst: '#ffffff', vak: '#fbf3ea', plus: '#15803d', min: '#be123c', grijs: '#6b7280', lijn: '#e5e7eb', plusVlak: '#f0fdf4', minVlak: '#fff1f2' };

/** Menu Bitvavo → Tabblad Dashboard bijwerken */
function werkDashboardBij() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const res = UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/price?market=BTC-EUR', { muteHttpExceptions: true });
  const koers = res.getResponseCode() === 200 ? parseFloat(JSON.parse(res.getContentText()).price) : null;
  schrijfDashboardTab_(ss, koers, true);
}

/** Menu Bitvavo → Koersalarm instellen… (staat niet meer op de website) */
function koersAlarmInstellen() {
  const ui = SpreadsheetApp.getUi();
  const a = koersAlarm_();
  const lees = (x) => { const n = Math.round(parseFloat(String(x || '').replace(/[€\s.]/g, '').replace(',', '.'))); return n > 0 && n < 100000000 ? n : null; };
  const vraag = (kant, huidig) => {
    const r = ui.prompt('Koersalarm: ' + kant,
      'U krijgt een e-mail als 1 Bitcoin ' + kant + ' dit bedrag komt (in euro, bijvoorbeeld 50000).\n' +
      'Nu: ' + (huidig ? eurTekst_(huidig) : 'uit') + '. Laat leeg om het alarm uit te zetten.', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) return undefined;
    return lees(r.getResponseText());
  };
  const boven = vraag('boven', a.boven);
  if (boven === undefined) return;
  const onder = vraag('onder', a.onder);
  if (onder === undefined) return;
  const nieuw = {};
  if (boven) nieuw.boven = boven;
  if (onder) nieuw.onder = onder;
  PropertiesService.getScriptProperties().setProperty('KOERS_ALARM', JSON.stringify(nieuw));
  ui.alert('Koersalarm', 'Opgeslagen. Boven: ' + (boven ? eurTekst_(boven) : 'uit') + ' · Onder: ' + (onder ? eurTekst_(onder) : 'uit') +
    '.\nHet alarm gaat één keer af.', ui.ButtonSet.OK);
  werkDashboardBij();
}

function centTekst_(n) {
  const x = Number(n);
  const d = (Math.round(Math.abs(x) * 100) / 100).toFixed(2).split('.');
  return (x < 0 ? '-' : '') + '€ ' + d[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + d[1];
}
function btcTekst_(n) { return (Math.round(Number(n) * 1e8) / 1e8).toFixed(8).replace('.', ',') + ' BTC'; }
function datumNL_(t) { return Utilities.formatDate(t instanceof Date ? t : new Date(t), 'Europe/Amsterdam', 'd-M-yyyy'); }

/** Zelfde berekening als uithaalStand() op de website. */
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

  // 24 uur geleden (zoals de website)
  let open24 = null;
  try {
    const t = UrlFetchApp.fetch('https://api.bitvavo.com/v2/ticker/24h?market=BTC-EUR', { muteHttpExceptions: true });
    if (t.getResponseCode() === 200) open24 = parseFloat(JSON.parse(t.getContentText()).open) || null;
  } catch (e) { /* niet erg */ }

  const rijen = [];   // [A, B, C]
  const stijl = [];   // per rij: 'titel' | 'sub' | 'kop' | 'zin+' | 'zin-' | 'rij' | 'leeg' | 'tip'
  const add = (st, a, b, c) => { rijen.push([a == null ? '' : a, b == null ? '' : b, c == null ? '' : c]); stijl.push(st); };

  const winst = o.aantalBtc > 0 && koers > 0 && o.totaleWinstEur != null && o.liveKoers ? o.totaleWinstEur + o.aantalBtc * (koers - o.liveKoers) : o.totaleWinstEur;
  const waarde = o.inleg != null && winst != null ? o.inleg + winst : o.totaleWaarde;

  add('titel', 'BitCheck');
  add('sub', 'Bijgewerkt ' + Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'd-M-yyyy HH:mm') + ' · wordt elke 5 à 10 minuten vanzelf ververst · zelfde cijfers als de website');
  if (o.syncFout) add('tip', '⚠️ Het ophalen bij Bitvavo lukte de laatste keer niet: ' + o.syncFout);
  add('leeg');

  add('kop', 'Hoe staat het ervoor?');
  if (winst != null && Math.round(winst) !== 0) add(winst > 0 ? 'zin+' : 'zin-', winst > 0 ? 'We staan ' + eurTekst_(winst) + ' in de plus' : 'We staan ' + eurTekst_(-winst) + ' in de min');
  else add('zin+', winst != null ? 'We staan precies quitte' : 'Nog geen gegevens');
  add('rij', 'Wat we erin hebben gestopt', centTekst_(o.inleg || 0));
  add('rij', 'Wat het nu waard is', centTekst_(waarde || 0), 'Bitcoin + wat al is opgenomen');
  if (winst != null && o.inleg) add(winst >= 0 ? 'rij+' : 'rij-', 'Verschil', (winst >= 0 ? '+' : '') + centTekst_(winst), pctTekst_(winst / o.inleg) + (winst >= 0 ? ' meer' : ' minder') + ' dan de inleg');
  add('leeg');

  add('kop', 'Waar bestaat dit uit?');
  if (o.trezorBtc != null && o.aantalBtc != null) {
    const bv = Math.max(0, o.aantalBtc - o.trezorBtc);
    add('rij', 'Bitcoin op de Trezor (veilig)', centTekst_(o.trezorBtc * koers), btcTekst_(o.trezorBtc));
    add('rij', 'Bitcoin op Bitvavo', centTekst_(bv * koers), btcTekst_(bv));
  }
  add('rij', 'Al opgenomen (bank + euro\'s op Bitvavo)', centTekst_(o.opgenomenBank || 0));
  if (o.kosten && o.kosten.totaal) add('rij', 'Betaalde kosten aan Bitvavo', centTekst_(o.kosten.totaal), o.kosten.aantal + ' keer');
  add('leeg');

  add('kop', 'De prijs van Bitcoin');
  add('rij', '1 Bitcoin kost nu', centTekst_(koers), 'prijs van de laatste ophaalronde');
  if (open24) {
    const d = koers - open24;
    add(d >= 0 ? 'rij+' : 'rij-', 'Afgelopen 24 uur', (d >= 0 ? '▲ ' : '▼ ') + pctTekst_(Math.abs(d / open24)), (d >= 0 ? 'gestegen' : 'gedaald') + ' met ' + eurTekst_(Math.abs(d)));
  }
  if (o.marktsignaal) add('lang', 'Marktsignaal (hulpmiddel, geen advies)', o.marktsignaal);
  add('leeg');

  const st = uithaalStandServer_(o, koers);
  const quitte = o.aantalBtc > 0 && o.inleg != null ? (o.inleg - (o.opgenomenBank || 0)) / o.aantalBtc : null;
  if (st && quitte) {
    add('kop', 'Bij welke prijs…?');
    const grensRij = (titel, g) => {
      const ok = koers >= g;
      add(ok ? 'rij+' : 'rij', titel, eurTekst_(g), ok ? '✓ Nu al bereikt' : 'Nog ' + eurTekst_(g - koers) + ' hoger (' + pctTekst_(g / koers - 1) + ')');
    };
    grensRij('In de plus vanaf', quitte);
    grensRij(eurTekst_(st.bedrag) + ' uithalen vanaf', st.grensKoers);
    add('leeg');

    add('kop', 'Seintje bij ' + eurTekst_(st.bedrag) + ' winst (+ ' + eurTekst_(st.grens - st.bedrag) + ' marge)');
    if (st.fase === 'verkoop') {
      const bedrag = st.over >= st.bedrag ? st.bedrag : Math.max(0, Math.floor(st.over / 10) * 10);
      add('zin+', '💶 Nu verkopen: haal ' + eurTekst_(bedrag) + ' uit');
      add('tip', 'De prijs is van de hoogste stand (' + eurTekst_(st.piek) + ') aan het zakken. Verkoop in de Bitvavo-app voor ' + eurTekst_(bedrag) + ' aan Bitcoin en maak de euro\'s over naar de bank.');
    } else if (st.fase === 'klaar') {
      add('zin+', '✅ U kunt ' + eurTekst_(st.bedrag) + ' uithalen');
      add('rij', 'Hoogste prijs', eurTekst_(st.piek));
      add('rij', 'Seintje "nu verkopen" bij', eurTekst_(st.verkoopKoers), pctTekst_(st.daling) + ' onder de hoogste prijs');
      add('tip', 'Tip: wacht nog even. Zolang de prijs stijgt, wordt het alleen maar meer. U mag ook nu al ' + eurTekst_(st.bedrag) + ' uithalen.');
    } else {
      add('rij', 'Nu meer waard dan de inleg', st.over > 0 ? eurTekst_(st.over) : '€ 0', 'van ' + eurTekst_(st.grens));
      add('rij', 'Nog te gaan', eurTekst_(Math.max(0, st.grens - st.over)), 'bij ± ' + eurTekst_(st.grensKoers) + ' per Bitcoin (dan mail)');
    }
    add('leeg');
  }

  add('kop', 'Zakgeld');
  const zak = (o.zakgeld || []).map(function (z) { return { d: z.datum, eur: Number(z.eur) || 0 }; });
  const jaar = Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'yyyy');
  const ditJaar = zak.filter(function (z) { return String(z.d).split(' ')[0].split('-')[2] === jaar; }).reduce(function (t, z) { return t + z.eur; }, 0);
  add('rij', 'Dit jaar naar de bank (' + jaar + ')', centTekst_(ditJaar));
  add('rij', 'Totaal naar de bank', centTekst_(zak.reduce(function (t, z) { return t + z.eur; }, 0)), 'sinds de start');
  if (o.eurSaldoBitvavo > 0.005) add('tip', '💡 Er staat nog ' + centTekst_(o.eurSaldoBitvavo) + ' op de Bitvavo-rekening (verkocht, nog niet naar de bank).');
  zak.slice().reverse().slice(0, 5).forEach(function (z) { add('rij', '   ' + String(z.d).split(' ')[0], '+' + centTekst_(z.eur)); });
  if (o.jaardoel > 0) {
    add(ditJaar >= o.jaardoel ? 'rij+' : 'rij', 'Jaardoel ' + jaar, centTekst_(o.jaardoel),
      ditJaar >= o.jaardoel ? '🎉 Doel gehaald!' : 'nog ' + centTekst_(o.jaardoel - ditJaar) + ' te gaan');
  }
  add('leeg');

  add('kop', 'Verkochte Bitcoin');
  const vk = (o.verkopen || []).slice().sort(function (a, b) { return String(b.datum).split(' ')[0].split('-').reverse().join('') < String(a.datum).split(' ')[0].split('-').reverse().join('') ? -1 : 1; });
  if (!vk.length) add('rij', 'Nog niets verkocht.');
  else {
    const totNetto = vk.reduce(function (t, v) { return t + (v.netto || 0); }, 0);
    add('rij', vk.length === 1 ? 'Eén keer verkocht' : vk.length + ' keer verkocht', '+' + centTekst_(totNetto), 'ontvangen na kosten');
    vk.slice(0, 5).forEach(function (v) {
      add('rij', '   ' + v.datum, '+' + centTekst_(v.netto), btcTekst_(v.btc) + (v.koers ? ' à ' + eurTekst_(v.koers) : ''));
    });
  }
  add('leeg');

  add('kop', 'Koersalarm');
  const a = o.koersAlarm || {};
  add('rij', 'Mail als de prijs boven', a.boven ? eurTekst_(a.boven) : 'uit', a.boven ? 'nog ' + pctTekst_(Math.abs(a.boven / koers - 1)) + ' ' + (a.boven >= koers ? 'omhoog' : 'omlaag') : '');
  add('rij', 'Mail als de prijs onder', a.onder ? eurTekst_(a.onder) : 'uit', a.onder ? 'nog ' + pctTekst_(Math.abs(a.onder / koers - 1)) + ' ' + (a.onder >= koers ? 'omhoog' : 'omlaag') : '');
  add('tip', 'Instellen: menu Bitvavo → Koersalarm instellen…. Het alarm gaat één keer af.');
  add('leeg');

  add('kop', '🛡️ Veilig blijven');
  add('tip', 'Bitvavo, de bank of "de politie" belt, mailt of appt nooit om uw wachtwoord, codes of de woorden van de Trezor (de herstelzin) te vragen. Ook nooit om Bitcoin "veilig" over te zetten.');
  add('tip', 'Krijgt u zo’n vraag: ophangen of niet reageren, en eerst iemand bellen die u vertrouwt.');
  add('leeg');
  add('kop', 'Verbonden apparaten');
  const app = data.apparaten || [];
  if (!app.length) add('rij', 'Nog geen apparaat gezien', '', 'telt vanaf het moment dat een apparaat het dashboard opent');
  app.forEach(x => add('rij', (x.naam || 'Onbekend apparaat') + (x.hoofd ? ' (hoofdapparaat)' : ''),
    x.wacht ? 'wacht op koppelen' : 'laatst open', x.wacht ? '' : Utilities.formatDate(new Date(x.laatst), 'Europe/Amsterdam', 'dd-MM-yyyy HH:mm')));
  add('tip', 'Een apparaat afsluiten: op het hoofdapparaat bij ⚙️ → Afsluiten. Alles in één keer afsluiten: menu Bitvavo → Nieuwe toegangscode (daarna alle apparaten opnieuw koppelen).');
  add('leeg');
  add('kop', 'E-mails die vanzelf komen');
  const overdag = STIL_TOT + ':00–' + STIL_VAN + ':00', nacht = '’s nachts bewaard tot ' + STIL_TOT + ':00';
  add('rij', 'Seintje ' + eurTekst_(uithaalInstelling_().bedrag) + ' / "nu verkopen"', 'direct', 'ook ’s nachts');
  add('rij', 'Grote koersbeweging (' + Math.round(BEWEGING_PCT * 100) + '% in een uur)', overdag, nacht);
  add('rij', 'Koersalarm, verkoop, storing', overdag, nacht);
  add('rij', 'Weekoverzicht', 'zondag', 'na 10:00');
  add('rij', 'Box 3 (belasting)', '1 januari', 'na ' + STIL_TOT + ':00');
  add('rij', 'Klopt het Trezor-saldo nog?', '2 januari', 'na ' + STIL_TOT + ':00');
  add('rij', 'Reservekopie van deze sheet', 'zondag', 'bijlage bij het weekoverzicht');
  if (data.box3 && data.box3.length) {
    const b = data.box3[data.box3.length - 1];
    add('leeg');
    add('kop', 'Voor de belastingaangifte (Box 3)');
    add('rij', 'Waarde op ' + b.peildatum, centTekst_(b.totaleWaarde || b.waardeBtc || 0), 'zie tabblad Jaaroverzicht / Box 3');
  }

  // ---- schrijven ----
  const n = rijen.length;
  const oud = Math.max(sh.getMaxRows(), n);
  sh.getRange(1, 1, oud, 3).clear();
  sh.getRange(1, 1, oud, 3).breakApart();
  sh.getRange(1, 1, oud, 3).setNumberFormat('@'); // als tekst laten staan (Sheets maakt anders van '€ 0' een getal)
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

  try { schrijfDashboardGrafiek_(sh, data, koers, forceerGrafiek); } catch (e) { Logger.log('Dashboard-grafiek mislukt: ' + e); }
}

/**
 * Koersgrafiek sinds de start, rechts naast het overzicht. Gegevens in de verborgen kolommen H:K
 * (Datum | Prijs | Gekocht | Verkocht). De dagprijzen worden hooguit eens per uur opgehaald;
 * het laatste punt krijgt bij elke ronde de prijs van nu.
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

    // Aankopen en verkopen uit tabblad Transacties (ook via de eenvoudige koop/verkoopknop)
    const dag = function (t) { return Utilities.formatDate(new Date(t), 'Europe/Amsterdam', 'yyyy-MM-dd'); };
    const gekocht = {}, verkocht = {};
    const tr = sh.getParent().getSheetByName('Transacties');
    if (tr && tr.getLastRow() > 1) {
      tr.getRange(2, 1, tr.getLastRow() - 1, 4).getValues().forEach(function (r) {
        if (!(r[0] instanceof Date) || !(Number(r[3]) > 0)) return;
        if (String(r[1]) === 'Aankoop') gekocht[dag(r[0])] = Number(r[3]);
        if (String(r[1]) === 'Verkoop') verkocht[dag(r[0])] = Number(r[3]);
      });
    }
    // De start zelf (eerste aankoop staat vaak niet in Transacties): prijs van die dag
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

  const kopRij = [['Datum', 'Prijs', 'Gekocht', 'Verkocht']];
  if (rijen) {
    sh.getRange('H:K').clearContent();
    sh.getRange(1, 8, 1, 4).setValues(kopRij);
    sh.getRange(2, 8, rijen.length, 4).setValues(rijen);
    sh.getRange(2, 8, rijen.length, 1).setNumberFormat('d mmm yyyy');
    sh.getRange(2, 9, rijen.length, 3).setNumberFormat('€ #,##0');
  }
  const laatste = sh.getRange('H:H').getValues().filter(function (r) { return r[0] !== ''; }).length;
  if (laatste < 2) return;
  if (koers > 0) sh.getRange(laatste, 9).setValue(koers); // laatste punt = prijs van nu

  const bereik = sh.getRange(1, 8, laatste, 4);
  const grafieken = sh.getCharts();
  const titel = 'De prijs sinds de start (' + datumNL_(start) + ') · blauwe stip = gekocht, oranje = verkocht';
  if (grafieken.length && !rijen) return; // alleen het laatste punt is veranderd
  grafieken.forEach(function (g) { sh.removeChart(g); });
  const prijzen = sh.getRange(2, 9, laatste - 1, 3).getValues().reduce(function (t, r) { return t.concat(r); }, []).filter(function (x) { return typeof x === 'number' && x > 0; });
  const lo = Math.min.apply(null, prijzen), hi = Math.max.apply(null, prijzen);
  const stap = Math.pow(10, Math.floor(Math.log10(Math.max(hi - lo, 1000)))); // ronde grenzen, niet vanaf € 0
  const eerste = Number(sh.getRange(2, 9).getValue());
  const lijnKleur = koers > 0 && eerste > 0 && koers < eerste ? '#be123c' : '#15803d'; // rood als de prijs lager is dan bij de start
  const grafiek = sh.newChart()
    .asLineChart()
    .addRange(bereik)
    .setHiddenDimensionStrategy(Charts.ChartHiddenDimensionStrategy.SHOW_BOTH) // gegevens staan in verborgen kolommen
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
