// Checks that the pocket-money alert (chosen amount + margin) is calculated exactly the same on the website
// (app.js: uithaalStand) and in Apps Script (Code.gs: uithaalStandServer_).
// Run: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('..', import.meta.url);
const appJs = readFileSync(new URL('app.js', root), 'utf8');
const codeGs = readFileSync(new URL('apps-script/Code.gs', root), 'utf8');

/** Haalt één functie uit de broncode (van "function naam(" tot de sluitende accolade). */
function pakFunctie(bron, naam) {
  const start = bron.indexOf(`function ${naam}(`);
  assert.ok(start >= 0, `${naam} niet gevonden`);
  let diepte = 0;
  for (let i = bron.indexOf('{', start); i < bron.length; i++) {
    if (bron[i] === '{') diepte++;
    else if (bron[i] === '}' && --diepte === 0) return bron.slice(start, i + 1);
  }
  throw new Error(`${naam} niet afgesloten`);
}

function constante(bron, naam) {
  const m = new RegExp(`const ${naam} = ([0-9.]+);`).exec(bron);
  assert.ok(m, `${naam} niet gevonden`);
  return Number(m[1]);
}

// Website: uithaalStand reads state.data.overzicht and live.price
const web = vm.createContext({
  state: { data: null }, live: { price: null },
  isNum: (v) => typeof v === 'number' && Number.isFinite(v),
});
vm.runInContext(['UITHAAL_BEDRAG', 'UITHAAL_DALING', 'UITHAAL_RESET_PCT', 'UITHAAL_MARGE_PCT', 'UITHAAL_MARGE_MIN']
  .map((n) => `const ${n} = ${constante(appJs, n)};`).join('\n') + '\n'
  + pakFunctie(appJs, 'margeVoor') + '\n' + pakFunctie(appJs, 'uithaalStand'), web);

// Script: constants at the top + uithaalStandServer_
const gs = vm.createContext({});
vm.runInContext(['UITHAAL_BEDRAG_EUR', 'UITHAAL_DALING_PCT', 'UITHAAL_RESET_PCT', 'UITHAAL_MARGE_PCT', 'UITHAAL_MARGE_MIN']
  .map((n) => `const ${n} = ${constante(codeGs, n)};`).join('\n') + '\n'
  + pakFunctie(codeGs, 'uithaalMarge_') + '\n' + pakFunctie(codeGs, 'uithaalStandServer_'), gs);

function beide(o, koers) {
  web.state.data = { overzicht: o };
  web.live.price = koers;
  const a = vm.runInContext('uithaalStand()', web);
  const b = gs.uithaalStandServer_(o, koers);
  return { a, b };
}

const velden = ['bedrag', 'grens', 'daling', 'over', 'grensKoers', 'fase', 'piek', 'verkoopKoers'];

test('constants are equal', () => {
  assert.equal(constante(appJs, 'UITHAAL_BEDRAG'), constante(codeGs, 'UITHAAL_BEDRAG_EUR'));
  assert.equal(constante(appJs, 'UITHAAL_DALING'), constante(codeGs, 'UITHAAL_DALING_PCT'));
  for (const n of ['UITHAAL_RESET_PCT', 'UITHAAL_MARGE_PCT', 'UITHAAL_MARGE_MIN', 'UITHAAL_BEDRAG_MIN', 'UITHAAL_BEDRAG_MAX', 'UITHAAL_BEDRAG_STAP']) {
    assert.equal(constante(appJs, n), constante(codeGs, n), n);
  }
});

test('margin: 10% of the amount, at least € 20', () => {
  for (const [bedrag, marge] of [[100, 20], [200, 20], [250, 25], [500, 50], [1000, 100]]) {
    assert.equal(web.margeVoor(bedrag), marge, 'website ' + bedrag);
    assert.equal(gs.uithaalMarge_(bedrag), marge, 'script ' + bedrag);
  }
});

test('the alert only comes at amount + margin', () => {
  // investment 20000, 0.5 BTC: surplus = 0.5 * price - 20000
  const o = { inleg: 20000, aantalBtc: 0.5, uithaal: { bedrag: 200, marge: 20, grens: 220, reset: 150, dalingPct: 0.03, fase: 'wacht' } };
  assert.equal(beide(o, 40420).a.fase, 'wacht'); // surplus 210: above 200, below 220
  assert.equal(beide(o, 40440).a.fase, 'klaar'); // surplus 220
  const zonder = { inleg: 20000, aantalBtc: 0.5 }; // no setting sent: default 200 + 20
  const { a, b } = beide(zonder, 40430);
  assert.equal(a.bedrag, 200); assert.equal(a.grens, 220); assert.equal(a.fase, 'wacht');
  assert.equal(b.grens, 220);
});

test('known cases', () => {
  const basis = { inleg: 15000, aantalBtc: 0.3375, uithaal: { grens: 200, reset: 150, dalingPct: 0.03 } };
  const gevallen = [
    [{ ...basis, uithaal: { ...basis.uithaal, fase: 'wacht' } }, 44000, 'wacht'],
    [{ ...basis, uithaal: { ...basis.uithaal, fase: 'wacht' } }, 45200, 'klaar'],
    [{ ...basis, uithaal: { ...basis.uithaal, fase: 'klaar', piek: 48000 } }, 46000, 'verkoop'],
    [{ ...basis, uithaal: { ...basis.uithaal, fase: 'verkoop', piek: 48000 } }, 44000, 'wacht'],
  ];
  for (const [o, koers, fase] of gevallen) {
    const { a, b } = beide(o, koers);
    assert.equal(a.fase, fase, 'website');
    assert.equal(b.fase, fase, 'script');
  }
});

test('website and script calculate the same (1000 random states)', () => {
  let zaad = 42;
  const rnd = () => ((zaad = (zaad * 1103515245 + 12345) % 2147483648) / 2147483648);
  const fases = ['wacht', 'klaar', 'verkoop', undefined];
  for (let i = 0; i < 1000; i++) {
    const inleg = 1000 + Math.round(rnd() * 50000);
    const aantalBtc = +(0.01 + rnd()).toFixed(8);
    const koers = Math.round((inleg / aantalBtc) * (0.9 + rnd() * 0.25));
    const metUithaal = rnd() < 0.85; // the script always sends this; an older saved state does not
    const o = { inleg, aantalBtc };
    if (metUithaal) {
      const keuze = rnd();
      if (keuze < 0.3) o.uithaal = { grens: 200, reset: 150, dalingPct: 0.03 }; // older script: threshold without amount
      else {
        const bedrag = 100 + 25 * Math.floor(rnd() * 37);
        o.uithaal = keuze < 0.65
          ? { bedrag, marge: gs.uithaalMarge_(bedrag), grens: bedrag + gs.uithaalMarge_(bedrag), reset: bedrag * 0.75, dalingPct: 0.03 }
          : {}; // empty object: all defaults
      }
      o.uithaal.fase = fases[Math.floor(rnd() * 4)];
      if (rnd() < 0.7) o.uithaal.piek = Math.round(koers * (1 + rnd() * 0.1));
    }
    const { a, b } = beide(o, koers);
    for (const v of velden) {
      if (typeof a[v] === 'number') assert.ok(Math.abs(a[v] - b[v]) < 1e-6, `${v} verschilt bij ${JSON.stringify({ o, koers })}: ${a[v]} / ${b[v]}`);
      else assert.equal(a[v], b[v], `${v} verschilt bij ${JSON.stringify({ o, koers })}`);
    }
  }
});

test('no state without data', () => {
  const { a, b } = beide({ inleg: 0, aantalBtc: 0 }, 45000);
  assert.equal(a, null);
  assert.equal(b, null);
});
