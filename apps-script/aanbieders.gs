/**
 * ===========================================================================
 * Tussenlaag voor de handelsbeurs ("aanbieder")
 * ===========================================================================
 * BitCheck praat nooit rechtstreeks met een beurs. Het vraagt alles via een aanbieder-object.
 * Welke aanbieder: Scripteigenschap AANBIEDER (standaard "bitvavo").
 *
 * Een eigen aanbieder toevoegen (zie docs/aanbieder-toevoegen.md):
 *   1. Kopieer apps-script/sjabloon/aanbieder-sjabloon.gs naar apps-script/aanbieder-<naam>.gs.
 *   2. Hernoem de functie naar aanbieder_<naam>_ (kleine letters/cijfers) en vul de methodes in.
 *   3. Zet AANBIEDER = <naam> en kies menu BitCheck → "Aanbieder testen".
 *
 * Het contract (wat elke aanbieder teruggeeft). Alleen naam en saldo() zijn verplicht.
 *
 *   naam                    tekst, bijv. "Kraken" (komt in mails en op de website)
 *   website                 adres voor de knop "Naar <naam>" op de website ('' = geen knop)
 *   saldo()                 { btc: getal, eur: getal of null }
 *                           btc = alle BTC op de beurs (beschikbaar + in open orders). Gooi een fout als dat niet lukt.
 *                           eur = euro-saldo op de beurs, null als het niet lukt.
 *   afgerondeVerkopen(vanafMs)
 *                           [{ id, tijd: Date, btc, brutoEur, kostenEur, prijs? }] uitgevoerde verkooporders
 *   openOrders()            [{ kant: 'koop' | 'verkoop', prijs, btc, deels: true/false }] (BTC-EUR)
 *   transacties()           null (= tabblad Transacties niet aanraken, bijv. zelf bijhouden)
 *                           of { rijen: [Transactie], compleet: true/false }
 *                           compleet = alle verkopen staan erin (dan gaan de verkoopmails hierover).
 *   euroOpnames(vanafMs)    totaal in euro naar de bank opgenomen na vanafMs (zonder geannuleerde)
 *
 *   Transactie = { tijd: Date, soort, btc?, koers?, eur?, kosten?, status?, ref? }
 *     soort:  'aankoop' | 'verkoop' | 'euro-storting' | 'euro-opname' | 'btc-ontvangen' | 'btc-verzonden'
 *     btc, eur, kosten: altijd positief (BitCheck zet zelf het teken). Bedragen in euro.
 *     status: 'afgerond' | 'bezig' | 'geannuleerd' | 'mislukt' (of een eigen korte tekst)
 *     ref:    uniek kenmerk (order- of transactie-ID); nodig om verkopen maar één keer te mailen.
 *
 * De koers en de grafieken komen niet van de aanbieder maar van de openbare marktdata van Bitvavo
 * (geen account of sleutel nodig), op de website en in het script.
 */

/** Geeft de gekozen aanbieder, met standaardwaarden voor wat ontbreekt. */
function aanbieder_() {
  const naam = String(instelling_('AANBIEDER', 'bitvavo')).trim().toLowerCase();
  if (!/^[a-z0-9]+$/.test(naam)) throw new Error('Scripteigenschap AANBIEDER is ongeldig: alleen kleine letters en cijfers, bijv. bitvavo.');
  const maak = globalThis['aanbieder_' + naam + '_'];
  if (typeof maak !== 'function') {
    throw new Error('Aanbieder "' + naam + '" bestaat niet. Maak een functie aanbieder_' + naam + '_() (zie docs/aanbieder-toevoegen.md).');
  }
  return vulAanbiederAan_(maak(), naam);
}

/** Vult ontbrekende onderdelen aan, zodat de rest van BitCheck er altijd op kan rekenen. */
function vulAanbiederAan_(a, code) {
  if (!a || typeof a.saldo !== 'function') throw new Error('Aanbieder "' + code + '" heeft geen saldo()-functie.');
  return {
    code: code,
    naam: String(a.naam || code),
    website: /^https:\/\//.test(String(a.website || '')) ? String(a.website) : '',
    saldo: function () { return a.saldo(); },
    afgerondeVerkopen: function (vanafMs) { return typeof a.afgerondeVerkopen === 'function' ? (a.afgerondeVerkopen(vanafMs) || []) : []; },
    openOrders: function () { return typeof a.openOrders === 'function' ? (a.openOrders() || []) : []; },
    transacties: function () { return typeof a.transacties === 'function' ? a.transacties() : null; },
    euroOpnames: function (vanafMs) { return typeof a.euroOpnames === 'function' ? (Number(a.euroOpnames(vanafMs)) || 0) : 0; },
  };
}

/** Naam van de beurs voor teksten; lukt dat niet, dan een algemene naam. */
function beursNaam_() {
  try { return aanbieder_().naam; } catch (e) { return 'de beurs'; }
}

const TRANSACTIE_SOORTEN_ = ['aankoop', 'verkoop', 'euro-storting', 'euro-opname', 'btc-ontvangen', 'btc-verzonden'];

/** Eén transactie van de aanbieder → één rij voor tabblad Transacties (9 kolommen). */
function transactieRij_(t, naam) {
  const g = (x) => { const n = parseFloat(x); return isFinite(n) ? Math.abs(n) : 0; };
  const leeg = (x) => (x === undefined || x === null || x === '' ? '' : g(x));
  const statusTekst = { afgerond: 'Afgerond', bezig: 'In behandeling', geannuleerd: 'Geannuleerd', mislukt: 'Mislukt' };
  const status = statusTekst[t.status] || (t.status ? String(t.status) : 'Afgerond');
  const ref = t.ref === undefined || t.ref === null ? '' : String(t.ref);
  const btc = g(t.btc), eur = g(t.eur), kosten = g(t.kosten), koers = leeg(t.koers);
  switch (t.soort) {
    case 'aankoop': return [t.tijd, 'Aankoop', btc, koers, eur, kosten, -(eur + kosten), status, ref];
    case 'verkoop': return [t.tijd, 'Verkoop', -btc, koers, eur, kosten, eur - kosten, status, ref];
    case 'euro-storting': return [t.tijd, 'Euro gestort (bank → ' + naam + ')', '', '', eur, kosten, '', status, ref];
    case 'euro-opname': return [t.tijd, 'Euro opgenomen (' + naam + ' → bank)', '', '', eur, kosten, '', status, ref];
    case 'btc-ontvangen': return [t.tijd, 'Bitcoin ontvangen op ' + naam, btc, '', '', '', '', status, ref];
    case 'btc-verzonden': return [t.tijd, 'Bitcoin verzonden (bijv. naar Trezor)', -btc, '', '', '', '', status, ref];
    default: return null;
  }
}

/**
 * Controleert wat een aanbieder teruggeeft. Geeft een lijst met problemen (leeg = in orde) en een samenvatting.
 * Alleen lezen: plaatst en annuleert niets.
 */
function controleerAanbiederUitvoer_(a) {
  const fouten = [];
  const regels = [];
  const isGetal = (x) => typeof x === 'number' && isFinite(x);
  const isDatum = (x) => x instanceof Date && !isNaN(x.getTime());
  const probeer = (wat, f) => { try { return f(); } catch (e) { fouten.push(wat + ' gaf een fout: ' + (e && e.message || e)); return undefined; } };

  if (!a.naam) fouten.push('naam ontbreekt');
  const s = probeer('saldo()', () => a.saldo());
  if (s !== undefined) {
    if (!s || !isGetal(s.btc) || s.btc < 0) fouten.push('saldo().btc moet een getal ≥ 0 zijn');
    if (s && s.eur !== null && !(isGetal(s.eur) && s.eur >= 0)) fouten.push('saldo().eur moet een getal ≥ 0 of null zijn');
    if (s) regels.push('Saldo: ' + s.btc + ' BTC, ' + (s.eur === null ? 'euro onbekend' : '€ ' + s.eur));
  }
  const vanaf = Date.now() - 365 * 86400000;
  const vk = probeer('afgerondeVerkopen()', () => a.afgerondeVerkopen(vanaf));
  if (vk !== undefined) {
    if (!Array.isArray(vk)) fouten.push('afgerondeVerkopen() moet een lijst geven');
    else {
      vk.forEach((v, i) => {
        if (!v || !v.id || !isDatum(v.tijd) || !isGetal(v.btc) || !isGetal(v.brutoEur) || !isGetal(v.kostenEur)) {
          fouten.push('afgerondeVerkopen()[' + i + '] mist id, tijd (Date), btc, brutoEur of kostenEur');
        }
      });
      regels.push('Uitgevoerde verkooporders (laatste jaar): ' + vk.length);
    }
  }
  const oo = probeer('openOrders()', () => a.openOrders());
  if (oo !== undefined) {
    if (!Array.isArray(oo)) fouten.push('openOrders() moet een lijst geven');
    else {
      oo.forEach((o, i) => {
        if (!o || ['koop', 'verkoop'].indexOf(o.kant) < 0 || !isGetal(o.prijs) || !isGetal(o.btc)) {
          fouten.push('openOrders()[' + i + '] mist kant (koop/verkoop), prijs of btc');
        }
      });
      regels.push('Open orders: ' + oo.length);
    }
  }
  const tx = probeer('transacties()', () => a.transacties());
  if (tx === null) regels.push('Transacties: niet gekoppeld (tabblad Transacties blijft zoals het is)');
  else if (tx !== undefined) {
    if (!tx || !Array.isArray(tx.rijen)) fouten.push('transacties() moet null of { rijen: [...], compleet } geven');
    else {
      tx.rijen.forEach((t, i) => {
        if (!t || !isDatum(t.tijd)) fouten.push('transacties().rijen[' + i + '].tijd moet een Date zijn');
        else if (TRANSACTIE_SOORTEN_.indexOf(t.soort) < 0) fouten.push('transacties().rijen[' + i + '].soort onbekend: ' + t.soort);
        else if (t.soort === 'verkoop' && !t.ref) fouten.push('transacties().rijen[' + i + '] (verkoop) mist ref');
      });
      regels.push('Transacties: ' + tx.rijen.length + (tx.compleet ? ' (compleet)' : ''));
    }
  }
  const op = probeer('euroOpnames()', () => a.euroOpnames(0));
  if (op !== undefined) {
    if (!isGetal(op) || op < 0) fouten.push('euroOpnames() moet een getal ≥ 0 geven');
    else regels.push('Euro-opnames naar de bank (totaal): € ' + op);
  }
  return { fouten: fouten.slice(0, 30), regels: regels };
}

/** Menu BitCheck → Aanbieder testen: haalt alles één keer op en meldt of het klopt. Verandert niets. */
function testAanbieder() {
  let tekst;
  try {
    const a = aanbieder_();
    const r = controleerAanbiederUitvoer_(a);
    tekst = 'Aanbieder: ' + a.naam + ' (' + a.code + ')\n\n' + r.regels.join('\n') + '\n\n' +
      (r.fouten.length ? '⚠️ Problemen:\n- ' + r.fouten.join('\n- ') : '✅ Alles in orde.');
  } catch (e) {
    tekst = '⚠️ ' + (e && e.message || e);
  }
  Logger.log(tekst);
  try { SpreadsheetApp.getUi().alert(tekst); } catch (e) { /* vanuit de editor gestart */ }
}
