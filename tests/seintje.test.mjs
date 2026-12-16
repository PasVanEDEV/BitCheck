// Controleert wanneer het script de zakgeld-mails stuurt (controleerUithaalSeintje_ in Code.gs):
// mail 1 "u kunt nu uithalen", mail 2 "nu verkopen", en geen mail na een eigen verkoop.
// Draai met: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const codeGs = fs.readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');

function pakFunctie(bron, naam) {
  const start = bron.indexOf('function ' + naam + '(');
  assert.ok(start >= 0, 'functie ' + naam + ' niet gevonden');
  let diepte = 0;
  for (let i = bron.indexOf('{', start); i < bron.length; i++) {
    if (bron[i] === '{') diepte++;
    else if (bron[i] === '}' && --diepte === 0) return bron.slice(start, i + 1);
  }
  throw new Error('einde van ' + naam + ' niet gevonden');
}
const constante = (naam) => {
  const m = codeGs.match(new RegExp('const ' + naam + ' = ([0-9.]+);'));
  assert.ok(m, 'constante ' + naam + ' niet gevonden');
  return m[1];
};

const ctx = vm.createContext({ Math, Number, String, JSON, Date, mails: [], BEDRAG: 200 });
vm.runInContext(
  ['UITHAAL_DALING_PCT', 'UITHAAL_RESET_PCT', 'UITHAAL_MARGE_PCT', 'UITHAAL_MARGE_MIN'].map((n) => `const ${n} = ${constante(n)};`).join('\n') + `
  function eurTekst_(v) { return '€ ' + Math.round(v); }
  function stuurMail_(onderwerp) { mails.push(onderwerp); }
  function beursNaam_() { return 'Bitvavo'; }
  function uithaalInstelling_() {
    const m = uithaalMarge_(BEDRAG);
    return { bedrag: BEDRAG, marge: m, grens: BEDRAG + m, reset: BEDRAG * UITHAAL_RESET_PCT };
  }
  ` + ['uithaalMarge_', 'controleerUithaalSeintje_', 'stuurNuVerkopenMail_'].map((n) => pakFunctie(codeGs, n)).join('\n'),
  ctx,
);

const INLEG = 15000, BTC = 0.33;
const sheet = { getRange: () => ({ getValue: () => INLEG }) };
/** Prijs waarbij de winst (BTC-waarde min inleg) precies `winst` is. */
const koersBij = (winst, btc = BTC) => (INLEG + winst) / btc;

/** Loopt een reeks [koers, aantalBtc?] door en geeft de mails + de eindfase terug. */
function loop(bedrag, stappen) {
  ctx.BEDRAG = bedrag;
  ctx.mails.length = 0;
  const mem = {};
  const props = {
    getProperty: (k) => (k in mem ? mem[k] : null),
    setProperty: (k, v) => { mem[k] = String(v); },
    deleteProperty: (k) => { delete mem[k]; },
  };
  for (const [koers, btc] of stappen) ctx.controleerUithaalSeintje_(props, sheet, koers, btc ?? BTC);
  return { mails: [...ctx.mails], fase: mem.UITHAAL_FASE };
}
const soort = (onderwerp) => (/uithalen/.test(onderwerp) ? 'mail1' : /VERKOOP NU/.test(onderwerp) ? 'mail2' : /geen zakgeld/.test(onderwerp) ? 'geen' : onderwerp);

test('normaal: mail 1 bij bedrag + marge, mail 2 bij 3% onder de top', () => {
  const g = koersBij(550); // bedrag 500 + marge 50
  const top = g + 1200;
  const r = loop(500, [[g - 50], [g + 10], [top], [top * 0.985], [top * 0.969], [top * 0.96]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
});

test('elk bedrag: eerst geen mail onder de grens, daarna beide mails', () => {
  for (const bedrag of [100, 200, 300, 500, 1000]) {
    const marge = Math.max(20, Math.round(bedrag * 0.1));
    const g = koersBij(bedrag + marge);
    const top = g + 1500;
    const r = loop(bedrag, [[koersBij(bedrag + marge - 1)], [g + 1], [top], [Math.max(top * 0.969, g - 1)]]);
    assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2'], 'bedrag ' + bedrag);
  }
});

test('snelle daling: mail 2 komt toch, ook als de winst in één minuut onder de resetgrens zakt', () => {
  const g = koersBij(220);
  const r = loop(200, [[g + 10], [g + 1200], [koersBij(110)]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
  assert.equal(r.fase, 'wacht');
});

test('crash onder de inleg: korte mail "nu geen zakgeld"', () => {
  const g = koersBij(220);
  const r = loop(200, [[g + 10], [g + 1200], [koersBij(-500)]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'geen']);
});

test('zelf verkocht na mail 1: geen mail 2, seintje begint opnieuw', () => {
  const g = koersBij(220);
  const naVerkoop = BTC - 200 / (g + 10);
  const r = loop(200, [[g + 10], [g + 10, naVerkoop], [g - 400, naVerkoop], [g + 300, naVerkoop]]);
  assert.deepEqual(r.mails.map(soort), ['mail1']);
  assert.equal(r.fase, 'wacht');
});

test('zelf verkocht na mail 2 met nog veel winst over: niet blijven hangen op "nu verkopen"', () => {
  const g = koersBij(220);
  const top = koersBij(2000); // 3% onder de top is nog ruim € 1.300 winst
  const naVerkoop = BTC - 200 / (top * 0.969);
  const r = loop(200, [[g + 10], [top], [top * 0.969], [top * 0.969, naVerkoop]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
  assert.equal(r.fase, 'wacht'); // nieuwe ronde: bij de volgende minuut kan mail 1 opnieuw komen
});

test('zelf verkocht na mail 2, weinig winst over: terug naar wacht zonder nieuwe mail', () => {
  const g = koersBij(220);
  const top = koersBij(700);
  const naVerkoop = BTC - 200 / (top * 0.969);
  const r = loop(200, [[g + 10], [top], [top * 0.969], [top * 0.969, naVerkoop], [top * 0.969, naVerkoop]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
  assert.equal(r.fase, 'wacht');
});

test('geen stroom mails als de prijs rond de grens schommelt', () => {
  const g = koersBij(220);
  const r = loop(200, [[g + 10], [g - 5], [g + 20], [g - 5], [g + 3], [g - 5]]);
  assert.ok(r.mails.length <= 2, 'te veel mails: ' + r.mails.length);
});
