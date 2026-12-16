// Checks devices and keys in Code.gs: master key (DASHBOARD_TOKEN) versus a device's own key,
// linking, disconnecting, signing out, "only this main device" and keeping the list.
// Run with: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
const geldigNummer = codeGs.match(/const geldigNummer_ = [^\n]+/)[0];

const HOOFD = 'hoofdsleutel-1234567890';
const START = 1_800_000_000_000, MIN = 60000, DAG = 86400000;

function omgeving() {
  const ctx = vm.createContext({
    Math, Number, String, JSON, Object, Array, Logger: { log() {} },
    store: { DASHBOARD_TOKEN: HOOFD }, schrijf: 0, storing: false, mails: [], EchteDate: Date, slotVrij: true, NU: START,
    sha: (s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest(), (b) => (b > 127 ? b - 256 : b)),
    uuid: () => crypto.randomUUID(),
  });
  vm.runInContext(
    ['APPARAAT_ACTIEF_DAGEN', 'APPARAAT_BIJWERKEN_MIN', 'APPARAAT_KOPPEL_MIN', 'MAX_APPARATEN', 'UITHAAL_BEDRAG_MIN', 'UITHAAL_BEDRAG_MAX', 'UITHAAL_BEDRAG_STAP']
      .map((n) => `const ${n} = ${constante(n)};`).join('\n') + `
    const Date = class extends EchteDate { constructor(...a) { super(...(a.length ? a : [NU])); } static now() { return NU; } };
    const stuurMail_ = (onderwerp, tekst) => { mails.push({ onderwerp, tekst }); };
    const props = {
      getProperty: (k) => { if (storing && k === 'APPARATEN') throw new Error('server error occurred'); return k in store ? store[k] : null; },
      setProperty: (k, v) => { store[k] = String(v); schrijf++; },
      deleteProperty: (k) => { delete store[k]; schrijf++; },
    };
    const PropertiesService = { getScriptProperties: () => props };
    const LockService = { getUserLock: () => ({ tryLock: () => slotVrij, releaseLock() {} }), getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };
    const Utilities = { DigestAlgorithm: { SHA_256: 'sha' }, Charset: { UTF_8: 'utf8' }, computeDigest: (a, s) => sha(String(s)), getUuid: uuid, formatDate: () => '14-12-2026 20:00' };
    const jsonOutput_ = (o) => o;
    const bouwDashboardData_ = () => ({ overzicht: {}, apparaten: apparatenLijst_() });
    const homeAssistantData_ = (rol) => ({ rol, koers: 43800 });
    ${codeGs.match(/const HA_APPARAAT = '[a-z0-9]{16}';/)[0]}
    ${geldigNummer}
    globalThis.vraag = (parameter) => doGet({ parameter });
    globalThis.lijst = () => apparatenLijst_();
    globalThis.haSleutel = () => maakHomeAssistantSleutel_();
    ` + ['doGet', 'leesApparaten_', 'leesApparatenStreng_', 'sleutelHash_', 'apparaatSleutelKlopt_', 'wijzigApparaten_', 'meldApparaat_', 'nieuwApparaat_', 'sluitApparaatAf_', 'alleenDitHoofdapparaat_', 'apparatenLijst_', 'maakHomeAssistantSleutel_']
      .map((n) => pakFunctie(codeGs, n)).join('\n'),
    ctx,
  );
  return ctx;
}

const MIJN = 'hoofdapparaat001';
/** Hoofdapparaat koppelt een nieuw apparaat; geeft { apparaat, sleutel }. */
function koppel(ctx, naam = 'iPad · Safari') {
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.ok(k.apparaat && k.sleutel, JSON.stringify(k));
  const eerste = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam });
  assert.equal(eerste.rol, 'kijk');
  return k;
}

test('master key: role hoofd (main) and the device list', () => {
  const ctx = omgeving();
  const d = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(d.rol, 'hoofd');
  assert.deepEqual(d.apparaten.map((x) => [x.naam, x.hoofd]), [['Mac · Chrome', true]]);
});

test('unknown key or wrong device ID: no access', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  assert.equal(ctx.vraag({ token: 'fout', apparaat: MIJN }).error, 'Invalid token.');
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: 'anderapparaat001' }).error, 'Invalid token.');
  assert.equal(ctx.vraag({ token: k.sleutel }).error, 'Invalid token.');
  assert.equal(ctx.vraag({ token: '', apparaat: k.apparaat }).error, 'Invalid token.');
  // right shape (64 characters), wrong key for an existing device
  assert.equal(ctx.vraag({ token: 'a'.repeat(64), apparaat: k.apparaat }).error, 'Invalid token.');
  const ander = koppel(ctx, 'iPhone · Safari');
  assert.equal(ctx.vraag({ token: ander.sleutel, apparaat: k.apparaat }).error, 'Invalid token.');
});

test('linked device can view, but does not see the list and may not manage anything', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  const d = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' });
  assert.equal(d.rol, 'kijk');
  assert.equal(d.apparaten, undefined);
  for (const actie of ['nieuwapparaat', 'afsluiten', 'alleenhoofd', 'uithaal', 'alarm', 'doel']) {
    const r = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie, id: MIJN, bedrag: '300' });
    assert.equal(r.error, 'This can only be done on the main device.', actie);
  }
  assert.equal(ctx.store.UITHAAL_BEDRAG, undefined);
  assert.equal(ctx.store.DASHBOARD_TOKEN, HOOFD);
});

test('the script never stores the key itself', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  assert.ok(!Object.values(ctx.store).some((v) => String(v).includes(k.sleutel)));
});

test('a link that is never used expires after the link time', () => {
  const ctx = omgeving();
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.ok(ctx.lijst().some((x) => x.id === k.apparaat && x.wacht));
  ctx.NU += (Number(constante('APPARAAT_KOPPEL_MIN')) + 1) * MIN;
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).error, 'Invalid token.');
  assert.ok(!ctx.lijst().some((x) => x.id === k.apparaat));
});

test('disconnect by the main device: that key stops working at once, the rest keeps working', () => {
  const ctx = omgeving();
  const a = koppel(ctx, 'iPad · Safari'), b = koppel(ctx, 'iPhone · Safari');
  const r = ctx.vraag({ token: HOOFD, apparaat: MIJN, actie: 'afsluiten', id: a.apparaat });
  assert.ok(!r.error, JSON.stringify(r));
  assert.ok(!r.apparaten.some((x) => x.id === a.apparaat));
  assert.equal(ctx.vraag({ token: a.sleutel, apparaat: a.apparaat }).error, 'Invalid token.');
  assert.equal(ctx.vraag({ token: b.sleutel, apparaat: b.apparaat }).rol, 'kijk');
});

test('Clear data (sign out) on a viewing device: its own key becomes invalid', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie: 'afmelden' }).ok, true);
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).error, 'Invalid token.');
});

test('only this main device: new master key, the old one stops working, viewers keep working', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: 'anderhoofd00001', naam: 'Oude laptop' });
  const k = koppel(ctx);
  const r = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'alleenhoofd' });
  assert.match(r.token, /^[a-f0-9]{64}$/);
  assert.equal(ctx.vraag({ token: HOOFD, apparaat: 'anderhoofd00001' }).error, 'Invalid token.');
  const d = ctx.vraag({ token: r.token, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(d.rol, 'hoofd');
  assert.ok(!d.apparaten.some((x) => x.id === 'anderhoofd00001'));
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).rol, 'kijk');
});

test('a rarely used viewing device stays linked; an old main device drops off the list', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: 'anderhoofd00001', naam: 'Oude laptop' });
  const k = koppel(ctx);
  ctx.NU += 60 * DAG;
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).rol, 'kijk');
  assert.ok(!ctx.lijst().some((x) => x.id === 'anderhoofd00001'));
});

test('a call without a name keeps the known name', () => {
  const ctx = omgeving();
  const k = koppel(ctx, 'iPad · Safari');
  ctx.NU += 20 * MIN;
  ctx.vraag({ token: k.sleutel, apparaat: k.apparaat });
  assert.equal(ctx.lijst().find((x) => x.id === k.apparaat).naam, 'iPad · Safari');
});

test('security e-mail: once for a newly linked device', () => {
  const ctx = omgeving();
  koppel(ctx, 'iPad · Safari');
  assert.equal(ctx.mails.length, 1);
  assert.match(ctx.mails[0].onderwerp, /new device linked/);
  assert.match(ctx.mails[0].tekst, /iPad · Safari/);
  ctx.NU += 20 * MIN;
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(ctx.mails.length, 1, 'no extra e-mail on normal use');
});

test('security e-mail: lock briefly busy on first use → e-mail only once the link is really updated, and only once', () => {
  const ctx = omgeving();
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  ctx.slotVrij = false;
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' }).rol, 'kijk');
  assert.equal(ctx.mails.length, 0, 'nothing updated: no e-mail yet');
  ctx.slotVrij = true;
  ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' });
  ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' });
  assert.equal(ctx.mails.length, 1);
});

test('security e-mail on a new master key', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'alleenhoofd' });
  assert.equal(ctx.mails.length, 1);
  assert.match(ctx.mails[0].onderwerp, /main device changed/);
  assert.match(ctx.mails[0].tekst, /Mac · Chrome/);
});

test('opening every minute writes at most once every 10 minutes', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  const voor = ctx.schrijf;
  for (let m = 1; m <= 30; m++) { ctx.NU = START + m * MIN; ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' }); }
  assert.ok(ctx.schrijf - voor <= 3, 'written too often: ' + (ctx.schrijf - voor));
});

test('name is cleaned up, invalid device ID ignored', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: '<script>', naam: 'x' });
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: '<b>"Hack"</b>' + 'x'.repeat(100) });
  const l = ctx.lijst();
  assert.equal(l.length, 1);
  assert.ok(!/[<>"]/.test(l[0].naam) && l[0].naam.length <= 40, l[0].naam);
});

test('limited: no more devices than fit (Script Property max 9 KB)', () => {
  const ctx = omgeving();
  let fout = null;
  for (let i = 0; i < 60 && !fout; i++) {
    ctx.NU += MIN;
    const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
    if (k.error) { fout = k.error; break; }
    ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'Android-telefoon ' + i }); // each its own name (same name = replaced)
  }
  assert.match(fout || '', /Too many devices/);
  assert.ok(ctx.store.APPARATEN.length < 9000, 'too big: ' + ctx.store.APPARATEN.length);
});

test('lock busy while linking: a clear message, nothing broken', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  ctx.slotVrij = false;
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, actie: 'nieuwapparaat' });
  assert.match(k.error, /try again/);
  ctx.slotVrij = true;
  assert.ok(ctx.vraag({ token: HOOFD, apparaat: MIJN, actie: 'nieuwapparaat' }).sleutel);
});

test('Home Assistant: own viewing key, small answer, does not expire, a new key replaces the old one', () => {
  const ctx = omgeving();
  const k = ctx.haSleutel();
  assert.equal(k.apparaat, 'homeassistant001');
  assert.match(k.sleutel, /^[a-f0-9]{64}$/);
  assert.ok(!ctx.store.APPARATEN.includes(k.sleutel), 'key itself never stored');
  ctx.NU += 40 * DAG; // well after the link period and the 30 days
  const d = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'Home Assistant', actie: 'ha' });
  assert.equal(d.rol, 'kijk');
  assert.equal(d.koers, 43800);
  assert.equal(ctx.mails.length, 0, 'no link e-mail: the owner made it in the sheet');
  assert.match(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie: 'uithaal', bedrag: '300' }).error, /main device/);
  const k2 = ctx.haSleutel();
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie: 'ha' }).error, 'Invalid token.');
  assert.equal(ctx.vraag({ token: k2.sleutel, apparaat: k2.apparaat, actie: 'ha' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: 'f'.repeat(64), apparaat: 'homeassistant001', actie: 'ha' }).error, 'Invalid token.');
});

test('Google outage while reading the list: no "Invalid token" and the list stays intact', () => {
  const ctx = omgeving();
  const a = koppel(ctx, 'iPhone · Safari');
  const b = koppel(ctx, 'iPad · Safari');
  const voor = ctx.store.APPARATEN;
  ctx.storing = true;
  const d = ctx.vraag({ token: a.sleutel, apparaat: a.apparaat, naam: 'iPhone · Safari' });
  assert.notEqual(d.error, 'Invalid token.');
  assert.match(d.error, /did not work just now/);
  // Main device during the outage: meldApparaat_ and nieuwapparaat must not write the list back empty
  ctx.NU += 11 * MIN;
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.match(k.error, /did not work just now/);
  assert.equal(ctx.store.APPARATEN, voor);
  ctx.storing = false;
  assert.equal(ctx.vraag({ token: a.sleutel, apparaat: a.apparaat, naam: 'iPhone · Safari' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: b.sleutel, apparaat: b.apparaat, naam: 'iPad · Safari' }).rol, 'kijk');
});

test('a damaged device list is not overwritten', () => {
  const ctx = omgeving();
  ctx.store.APPARATEN = '{kapot';
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.match(k.error, /did not work just now/);
  assert.equal(ctx.store.APPARATEN, '{kapot');
});

test('linked again with the same name: the old link expires, other devices stay', () => {
  const ctx = omgeving();
  const oud = koppel(ctx, 'iPhone · Safari');
  const ipad = koppel(ctx, 'iPad · Safari');
  const app = koppel(ctx, 'iPhone · app');
  ctx.haSleutel();
  ctx.mails.length = 0;
  ctx.NU += 2 * DAG; // the iPhone lost its data and links again
  const nieuw = koppel(ctx, 'iPhone · Safari');
  assert.equal(ctx.vraag({ token: oud.sleutel, apparaat: oud.apparaat, naam: 'iPhone · Safari' }).error, 'Invalid token.');
  assert.equal(ctx.vraag({ token: nieuw.sleutel, apparaat: nieuw.apparaat, naam: 'iPhone · Safari' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: ipad.sleutel, apparaat: ipad.apparaat, naam: 'iPad · Safari' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: app.sleutel, apparaat: app.apparaat, naam: 'iPhone · app' }).rol, 'kijk');
  const namen = ctx.lijst().map((x) => x.naam);
  assert.equal(namen.filter((n) => n === 'iPhone · Safari').length, 1);
  assert.ok(namen.includes('Home Assistant') && namen.includes('Mac · Chrome'));
  assert.equal(ctx.mails.length, 1);
  assert.match(ctx.mails[0].tekst, /old link of iPhone · Safari was disconnected/);
});
