// Controleert dat een mislukte sync via de trigger niet als fout eindigt (geen foutmail van Google per storing),
// handmatig wel, en dat de eigen storingsbewaking (SYNC_FOUT_SINDS, mail na een half uur) blijft werken.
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

function omgeving(fout) {
  const ctx = vm.createContext({ store: {}, mails: [], NU: 1_800_000_000_000, fout, vrijgegeven: 0, EchteDate: Date });
  vm.runInContext(`
    const Date = class extends EchteDate { constructor(...a) { super(...(a.length ? a : [NU])); } static now() { return NU; } };
    const console = { warn() {}, log() {} };
    const Logger = { log() {} };
    const props = { getProperty: (k) => (k in store ? store[k] : null), setProperty: (k, v) => { store[k] = String(v); }, deleteProperty: (k) => { delete store[k]; } };
    const PropertiesService = { getScriptProperties: () => props };
    const LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => { vrijgegeven++; } }) };
    const Utilities = { formatDate: () => '15-12-2026 09:03' };
    const verstuurWachtrij_ = () => {};
    const stuurMailStil_ = (onderwerp) => { mails.push(onderwerp); };
    const beursNaam_ = () => 'Bitvavo';
    const syncBitvavoIntern_ = () => { if (fout) throw new Error(fout); };
    ${pakFunctie(codeGs, 'syncBitvavo')}
    ${pakFunctie(codeGs, 'syncBitvavoMetBewaking_')}
    globalThis.sync = syncBitvavo;
  `, ctx);
  return ctx;
}

const FOUT = 'Address unavailable: https://api.bitvavo.com/v2/balance?symbol=BTC';

test('trigger: storing eindigt niet als fout, wel onthouden en slot vrij', () => {
  const ctx = omgeving(FOUT);
  assert.doesNotThrow(() => ctx.sync({ triggerUid: 't1' }));
  assert.match(ctx.store.SYNC_FOUT, /Address unavailable/);
  assert.ok(ctx.store.SYNC_FOUT_SINDS);
  assert.equal(ctx.vrijgegeven, 1);
  assert.equal(ctx.mails.length, 0);
});

test('handmatig (menu/editor): de fout wordt wel getoond', () => {
  const ctx = omgeving(FOUT);
  assert.throws(() => ctx.sync(), /Address unavailable/);
  assert.equal(ctx.vrijgegeven, 1);
});

test('storing langer dan een half uur: eigen mail blijft komen, daarna "werkt weer"', () => {
  const ctx = omgeving(FOUT);
  ctx.sync({ triggerUid: 't1' });
  ctx.NU += 31 * 60 * 1000;
  ctx.sync({ triggerUid: 't1' });
  assert.deepEqual([...ctx.mails], ['Let op: Bitcoin-dashboard wordt niet bijgewerkt']);
  ctx.fout = null;
  ctx.sync({ triggerUid: 't1' });
  assert.equal(ctx.mails.at(-1), 'Bitcoin-dashboard werkt weer');
  assert.equal(ctx.store.SYNC_FOUT_SINDS, undefined);
});
