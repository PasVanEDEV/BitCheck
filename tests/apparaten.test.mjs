// Controleert apparaten en sleutels in Code.gs: hoofdsleutel (DASHBOARD_TOKEN) tegenover een eigen sleutel
// per apparaat, koppelen, afsluiten, afmelden, "alleen dit hoofdapparaat" en het bijhouden van de lijst.
// Draai met: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

test('hoofdsleutel: rol hoofd en de lijst met apparaten', () => {
  const ctx = omgeving();
  const d = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(d.rol, 'hoofd');
  assert.deepEqual(d.apparaten.map((x) => [x.naam, x.hoofd]), [['Mac · Chrome', true]]);
});

test('onbekende sleutel of verkeerd nummer: geen toegang', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  assert.equal(ctx.vraag({ token: 'fout', apparaat: MIJN }).error, 'Ongeldige token.');
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: 'anderapparaat001' }).error, 'Ongeldige token.');
  assert.equal(ctx.vraag({ token: k.sleutel }).error, 'Ongeldige token.');
  assert.equal(ctx.vraag({ token: '', apparaat: k.apparaat }).error, 'Ongeldige token.');
  // goede vorm (64 tekens), verkeerde sleutel voor een bestaand apparaat
  assert.equal(ctx.vraag({ token: 'a'.repeat(64), apparaat: k.apparaat }).error, 'Ongeldige token.');
  const ander = koppel(ctx, 'iPhone · Safari');
  assert.equal(ctx.vraag({ token: ander.sleutel, apparaat: k.apparaat }).error, 'Ongeldige token.');
});

test('gekoppeld apparaat kijkt mee, maar ziet de lijst niet en mag niets beheren', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  const d = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' });
  assert.equal(d.rol, 'kijk');
  assert.equal(d.apparaten, undefined);
  for (const actie of ['nieuwapparaat', 'afsluiten', 'alleenhoofd', 'uithaal', 'alarm', 'doel']) {
    const r = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie, id: MIJN, bedrag: '300' });
    assert.equal(r.error, 'Dit kan alleen op het hoofdapparaat.', actie);
  }
  assert.equal(ctx.store.UITHAAL_BEDRAG, undefined);
  assert.equal(ctx.store.DASHBOARD_TOKEN, HOOFD);
});

test('het script bewaart nooit de sleutel zelf', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  assert.ok(!Object.values(ctx.store).some((v) => String(v).includes(k.sleutel)));
});

test('nooit gebruikte koppeling vervalt na de koppeltijd', () => {
  const ctx = omgeving();
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.ok(ctx.lijst().some((x) => x.id === k.apparaat && x.wacht));
  ctx.NU += (Number(constante('APPARAAT_KOPPEL_MIN')) + 1) * MIN;
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).error, 'Ongeldige token.');
  assert.ok(!ctx.lijst().some((x) => x.id === k.apparaat));
});

test('afsluiten door het hoofdapparaat: die sleutel werkt meteen niet meer, de rest wel', () => {
  const ctx = omgeving();
  const a = koppel(ctx, 'iPad · Safari'), b = koppel(ctx, 'iPhone · Safari');
  const r = ctx.vraag({ token: HOOFD, apparaat: MIJN, actie: 'afsluiten', id: a.apparaat });
  assert.ok(!r.error, JSON.stringify(r));
  assert.ok(!r.apparaten.some((x) => x.id === a.apparaat));
  assert.equal(ctx.vraag({ token: a.sleutel, apparaat: a.apparaat }).error, 'Ongeldige token.');
  assert.equal(ctx.vraag({ token: b.sleutel, apparaat: b.apparaat }).rol, 'kijk');
});

test('Gegevens wissen (afmelden) op een meekijk-apparaat: eigen sleutel ongeldig', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie: 'afmelden' }).ok, true);
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).error, 'Ongeldige token.');
});

test('alleen dit hoofdapparaat: nieuwe hoofdsleutel, oude werkt niet meer, meekijkers blijven werken', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: 'anderhoofd00001', naam: 'Oude laptop' });
  const k = koppel(ctx);
  const r = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'alleenhoofd' });
  assert.match(r.token, /^[a-f0-9]{64}$/);
  assert.equal(ctx.vraag({ token: HOOFD, apparaat: 'anderhoofd00001' }).error, 'Ongeldige token.');
  const d = ctx.vraag({ token: r.token, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(d.rol, 'hoofd');
  assert.ok(!d.apparaten.some((x) => x.id === 'anderhoofd00001'));
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).rol, 'kijk');
});

test('zelden gebruikt meekijk-apparaat blijft gekoppeld; oud hoofdapparaat valt af uit de lijst', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: 'anderhoofd00001', naam: 'Oude laptop' });
  const k = koppel(ctx);
  ctx.NU += 60 * DAG;
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat }).rol, 'kijk');
  assert.ok(!ctx.lijst().some((x) => x.id === 'anderhoofd00001'));
});

test('aanroep zonder naam laat de bekende naam staan', () => {
  const ctx = omgeving();
  const k = koppel(ctx, 'iPad · Safari');
  ctx.NU += 20 * MIN;
  ctx.vraag({ token: k.sleutel, apparaat: k.apparaat });
  assert.equal(ctx.lijst().find((x) => x.id === k.apparaat).naam, 'iPad · Safari');
});

test('beveiligingsmail: één keer bij een nieuw gekoppeld apparaat', () => {
  const ctx = omgeving();
  koppel(ctx, 'iPad · Safari');
  assert.equal(ctx.mails.length, 1);
  assert.match(ctx.mails[0].onderwerp, /nieuw apparaat gekoppeld/);
  assert.match(ctx.mails[0].tekst, /iPad · Safari/);
  ctx.NU += 20 * MIN;
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  assert.equal(ctx.mails.length, 1, 'geen extra mail bij gewoon gebruik');
});

test('beveiligingsmail: slot even bezet bij het eerste gebruik → pas mail als de koppeling echt is bijgewerkt, en maar één keer', () => {
  const ctx = omgeving();
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  ctx.slotVrij = false;
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' }).rol, 'kijk');
  assert.equal(ctx.mails.length, 0, 'niets bijgewerkt: nog geen mail');
  ctx.slotVrij = true;
  ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' });
  ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' });
  assert.equal(ctx.mails.length, 1);
});

test('beveiligingsmail bij een nieuwe hoofdsleutel', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'alleenhoofd' });
  assert.equal(ctx.mails.length, 1);
  assert.match(ctx.mails[0].onderwerp, /hoofdapparaat veranderd/);
  assert.match(ctx.mails[0].tekst, /Mac · Chrome/);
});

test('elke minuut openen schrijft hooguit eens per 10 minuten', () => {
  const ctx = omgeving();
  const k = koppel(ctx);
  const voor = ctx.schrijf;
  for (let m = 1; m <= 30; m++) { ctx.NU = START + m * MIN; ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'iPad · Safari' }); }
  assert.ok(ctx.schrijf - voor <= 3, 'te vaak geschreven: ' + (ctx.schrijf - voor));
});

test('naam wordt opgeschoond, ongeldig nummer genegeerd', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: '<script>', naam: 'x' });
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: '<b>"Hack"</b>' + 'x'.repeat(100) });
  const l = ctx.lijst();
  assert.equal(l.length, 1);
  assert.ok(!/[<>"]/.test(l[0].naam) && l[0].naam.length <= 40, l[0].naam);
});

test('begrensd: niet meer apparaten dan past (Scripteigenschap max 9 KB)', () => {
  const ctx = omgeving();
  let fout = null;
  for (let i = 0; i < 60 && !fout; i++) {
    ctx.NU += MIN;
    const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
    if (k.error) { fout = k.error; break; }
    ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'Android-telefoon ' + i }); // elk een eigen naam (zelfde naam = vervangen)
  }
  assert.match(fout || '', /te veel apparaten/);
  assert.ok(ctx.store.APPARATEN.length < 9000, 'te groot: ' + ctx.store.APPARATEN.length);
});

test('slot bezet bij koppelen: nette melding, niets kapot', () => {
  const ctx = omgeving();
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  ctx.slotVrij = false;
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, actie: 'nieuwapparaat' });
  assert.match(k.error, /opnieuw/);
  ctx.slotVrij = true;
  assert.ok(ctx.vraag({ token: HOOFD, apparaat: MIJN, actie: 'nieuwapparaat' }).sleutel);
});

test('Home Assistant: eigen meekijk-sleutel, klein antwoord, verloopt niet, nieuwe sleutel vervangt de oude', () => {
  const ctx = omgeving();
  const k = ctx.haSleutel();
  assert.equal(k.apparaat, 'homeassistant001');
  assert.match(k.sleutel, /^[a-f0-9]{64}$/);
  assert.ok(!ctx.store.APPARATEN.includes(k.sleutel), 'sleutel zelf nooit bewaard');
  ctx.NU += 40 * DAG; // ruim na de koppeltermijn en de 30 dagen
  const d = ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, naam: 'Home Assistant', actie: 'ha' });
  assert.equal(d.rol, 'kijk');
  assert.equal(d.koers, 43800);
  assert.equal(ctx.mails.length, 0, 'geen koppelmail: de eigenaar maakte hem zelf in de sheet');
  assert.match(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie: 'uithaal', bedrag: '300' }).error, /hoofdapparaat/);
  const k2 = ctx.haSleutel();
  assert.equal(ctx.vraag({ token: k.sleutel, apparaat: k.apparaat, actie: 'ha' }).error, 'Ongeldige token.');
  assert.equal(ctx.vraag({ token: k2.sleutel, apparaat: k2.apparaat, actie: 'ha' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: 'f'.repeat(64), apparaat: 'homeassistant001', actie: 'ha' }).error, 'Ongeldige token.');
});

test('storing bij Google tijdens het lezen van de lijst: geen "Ongeldige token" en de lijst blijft heel', () => {
  const ctx = omgeving();
  const a = koppel(ctx, 'iPhone · Safari');
  const b = koppel(ctx, 'iPad · Safari');
  const voor = ctx.store.APPARATEN;
  ctx.storing = true;
  const d = ctx.vraag({ token: a.sleutel, apparaat: a.apparaat, naam: 'iPhone · Safari' });
  assert.notEqual(d.error, 'Ongeldige token.');
  assert.match(d.error, /lukte even niet/);
  // Hoofdapparaat tijdens de storing: meldApparaat_ en nieuwapparaat mogen de lijst niet leeg terugschrijven
  ctx.NU += 11 * MIN;
  ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome' });
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.match(k.error, /lukte even niet/);
  assert.equal(ctx.store.APPARATEN, voor);
  ctx.storing = false;
  assert.equal(ctx.vraag({ token: a.sleutel, apparaat: a.apparaat, naam: 'iPhone · Safari' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: b.sleutel, apparaat: b.apparaat, naam: 'iPad · Safari' }).rol, 'kijk');
});

test('beschadigde apparatenlijst wordt niet overschreven', () => {
  const ctx = omgeving();
  ctx.store.APPARATEN = '{kapot';
  const k = ctx.vraag({ token: HOOFD, apparaat: MIJN, naam: 'Mac · Chrome', actie: 'nieuwapparaat' });
  assert.match(k.error, /lukte even niet/);
  assert.equal(ctx.store.APPARATEN, '{kapot');
});

test('opnieuw gekoppeld met dezelfde naam: oude koppeling vervalt, andere apparaten blijven', () => {
  const ctx = omgeving();
  const oud = koppel(ctx, 'iPhone · Safari');
  const ipad = koppel(ctx, 'iPad · Safari');
  const app = koppel(ctx, 'iPhone · app');
  ctx.haSleutel();
  ctx.mails.length = 0;
  ctx.NU += 2 * DAG; // iPhone is zijn gegevens kwijt en koppelt opnieuw
  const nieuw = koppel(ctx, 'iPhone · Safari');
  assert.equal(ctx.vraag({ token: oud.sleutel, apparaat: oud.apparaat, naam: 'iPhone · Safari' }).error, 'Ongeldige token.');
  assert.equal(ctx.vraag({ token: nieuw.sleutel, apparaat: nieuw.apparaat, naam: 'iPhone · Safari' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: ipad.sleutel, apparaat: ipad.apparaat, naam: 'iPad · Safari' }).rol, 'kijk');
  assert.equal(ctx.vraag({ token: app.sleutel, apparaat: app.apparaat, naam: 'iPhone · app' }).rol, 'kijk');
  const namen = ctx.lijst().map((x) => x.naam);
  assert.equal(namen.filter((n) => n === 'iPhone · Safari').length, 1);
  assert.ok(namen.includes('Home Assistant') && namen.includes('Mac · Chrome'));
  assert.equal(ctx.mails.length, 1);
  assert.match(ctx.mails[0].tekst, /oude koppeling van iPhone · Safari is daarbij afgesloten/);
});
