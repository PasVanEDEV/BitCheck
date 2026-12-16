// Checks when the script sends the pocket-money e-mails (controleerUithaalSeintje_ in Code.gs):
// mail 1 "you can take out now", mail 2 "sell now", and no e-mail after a sale of your own.
// Run with: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const codeGs = fs.readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8');

function pakFunctie(bron, naam) {
  const start = bron.indexOf('function ' + naam + '(');
  assert.ok(start >= 0, 'function ' + naam + ' not found');
  let diepte = 0;
  for (let i = bron.indexOf('{', start); i < bron.length; i++) {
    if (bron[i] === '{') diepte++;
    else if (bron[i] === '}' && --diepte === 0) return bron.slice(start, i + 1);
  }
  throw new Error('end of ' + naam + ' not found');
}
const constante = (naam) => {
  const m = codeGs.match(new RegExp('const ' + naam + ' = ([0-9.]+);'));
  assert.ok(m, 'constant ' + naam + ' not found');
  return m[1];
};

const ctx = vm.createContext({ Math, Number, String, JSON, Date, mails: [], BEDRAG: 200 });
vm.runInContext(
  ['UITHAAL_DALING_PCT', 'UITHAAL_RESET_PCT', 'UITHAAL_MARGE_PCT', 'UITHAAL_MARGE_MIN'].map((n) => `const ${n} = ${constante(n)};`).join('\n') + `
  function eurTekst_(v) { return '€ ' + Math.round(v); }
  function stuurMail_(onderwerp) { mails.push(onderwerp); }
  function exchangeName_() { return 'Bitvavo'; }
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
const soort = (onderwerp) => (/take out/.test(onderwerp) ? 'mail1' : /SELL NOW/.test(onderwerp) ? 'mail2' : /no pocket money/.test(onderwerp) ? 'none' : onderwerp);

test('normal: mail 1 at amount + margin, mail 2 at 3% below the peak', () => {
  const g = koersBij(550); // amount 500 + margin 50
  const top = g + 1200;
  const r = loop(500, [[g - 50], [g + 10], [top], [top * 0.985], [top * 0.969], [top * 0.96]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
});

test('every amount: first no e-mail below the threshold, then both e-mails', () => {
  for (const bedrag of [100, 200, 300, 500, 1000]) {
    const marge = Math.max(20, Math.round(bedrag * 0.1));
    const g = koersBij(bedrag + marge);
    const top = g + 1500;
    const r = loop(bedrag, [[koersBij(bedrag + marge - 1)], [g + 1], [top], [Math.max(top * 0.969, g - 1)]]);
    assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2'], 'bedrag ' + bedrag);
  }
});

test('fast drop: mail 2 still comes, even if the profit falls below the reset threshold within one minute', () => {
  const g = koersBij(220);
  const r = loop(200, [[g + 10], [g + 1200], [koersBij(110)]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
  assert.equal(r.fase, 'wacht');
});

test('crash below the investment: short e-mail "no pocket money right now"', () => {
  const g = koersBij(220);
  const r = loop(200, [[g + 10], [g + 1200], [koersBij(-500)]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'none']);
});

test('sold yourself after mail 1: no mail 2, the alert starts again', () => {
  const g = koersBij(220);
  const naVerkoop = BTC - 200 / (g + 10);
  const r = loop(200, [[g + 10], [g + 10, naVerkoop], [g - 400, naVerkoop], [g + 300, naVerkoop]]);
  assert.deepEqual(r.mails.map(soort), ['mail1']);
  assert.equal(r.fase, 'wacht');
});

test('sold yourself after mail 2 with lots of profit left: do not get stuck on "sell now"', () => {
  const g = koersBij(220);
  const top = koersBij(2000); // 3% below the peak is still well over € 1,300 profit
  const naVerkoop = BTC - 200 / (top * 0.969);
  const r = loop(200, [[g + 10], [top], [top * 0.969], [top * 0.969, naVerkoop]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
  assert.equal(r.fase, 'wacht'); // new round: mail 1 can come again in the next minute
});

test('sold yourself after mail 2, little profit left: back to waiting without a new e-mail', () => {
  const g = koersBij(220);
  const top = koersBij(700);
  const naVerkoop = BTC - 200 / (top * 0.969);
  const r = loop(200, [[g + 10], [top], [top * 0.969], [top * 0.969, naVerkoop], [top * 0.969, naVerkoop]]);
  assert.deepEqual(r.mails.map(soort), ['mail1', 'mail2']);
  assert.equal(r.fase, 'wacht');
});

test('no stream of e-mails when the price hovers around the threshold', () => {
  const g = koersBij(220);
  const r = loop(200, [[g + 10], [g - 5], [g + 20], [g - 5], [g + 3], [g - 5]]);
  assert.ok(r.mails.length <= 2, 'te veel mails: ' + r.mails.length);
});
