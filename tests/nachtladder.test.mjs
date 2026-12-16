// Nachtladder (apps-script/nachtladder.gs): berekening, handtekening, DRY_RUN en annuleren.
// Draait de echte functies in een vm met nagebootste Google- en Bitvavo-diensten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const bron = fs.readFileSync(new URL('../apps-script/nachtladder.gs', import.meta.url), 'utf8');
const STAPPEN = [200, 300, 500, 300];

/** Omgeving met nep-UrlFetchApp: noteert elke aanroep. */
function omgeving({ props = {}, open = [], saldo = { available: '0.03000000', inOrder: '0' }, koers = '43800', faalBijPost = 0, faalDelete = [], naDelete = null, syncFaalt = false, inleg = 15000, stortingen = [] } = {}) {
  const aanroepen = [], log = [], mails = [];
  let syncs = 0, posts = 0;
  const antwoord = (code, body) => ({ getResponseCode: () => code, getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const ctx = vm.createContext({
    console: { log: (t) => log.push(t) },
    Logger: { log() {} },
    TREZOR_BTC: 0.3,
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => (n === 'Overzicht' ? { getRange: (a) => ({ getValue: () => (a === 'B3' ? inleg : '') }) } : null) }) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = String(v); },
      deleteProperty: (k) => { delete props[k]; },
    }) },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: { computeHmacSha256Signature: (t, k) => Array.from(crypto.createHmac('sha256', k).update(t, 'utf8').digest(), (b) => (b > 127 ? b - 256 : b)) },
    UrlFetchApp: { fetch: (url, o = {}) => {
      const method = (o.method || 'get').toUpperCase();
      aanroepen.push({ url, method, headers: o.headers, payload: o.payload });
      const pad = url.replace('https://api.bitvavo.com', '');
      if (pad.startsWith('/v2/ticker/price')) return antwoord(200, { market: 'BTC-EUR', price: koers });
      if (pad.startsWith('/v2/markets')) return antwoord(200, { minOrderInBaseAsset: '0.00011272' });
      if (pad.startsWith('/v2/balance')) return antwoord(200, [{ symbol: 'BTC', ...saldo }]);
      if (pad.startsWith('/v2/ordersOpen')) return antwoord(200, open);
      if (pad.startsWith('/v2/depositHistory')) return stortingen === 'fout' ? antwoord(500, { error: 'storing' }) : antwoord(200, stortingen);
      if (method === 'POST' && pad === '/v2/order') return ++posts === faalBijPost ? antwoord(400, { error: 'nee' }) : antwoord(200, { orderId: 'id-' + aanroepen.length });
      if (method === 'DELETE' && pad.startsWith('/v2/order?')) {
        const id = decodeURIComponent((pad.match(/orderId=([^&]+)/) || [])[1] || '');
        if (faalDelete.includes(id)) { if (naDelete) open = naDelete; return antwoord(400, { errorCode: 240, error: 'No order found.' }); }
        return antwoord(200, { orderId: id });
      }
      return antwoord(404, { error: 'onbekend ' + pad });
    } },
    stuurMail_: (o) => mails.push(o),
    syncBitvavo: () => { syncs++; if (syncFaalt) throw new Error('Address unavailable'); },
  });
  vm.runInContext(bron + '\nglobalThis.api = { berekenNachtladder, bitvavoHandtekening_, bitvavoPrivateRequest_, plaatsNachtladder, annuleerNachtladder, nachtladderStortingVerwerkt };', ctx);
  return { api: ctx.api, aanroepen, log, mails, props, syncs: () => syncs };
}
const mutaties = (aanroepen) => aanroepen.filter((a) => a.method === 'POST' || a.method === 'DELETE');
const { api } = omgeving();

test('exacte ladder: inleg blijft na elke stap staan, prijzen oplopend', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.03, 15000, STAPPEN);
  assert.equal(orders.length, 4);
  assert.equal(overgeslagen.length, 0);
  assert.deepEqual(Array.from(orders, (o) => o.limietPrijs), [46061, 46982, 48548, 49519]);
  let rest = 0.33;
  for (const o of orders) {
    assert.ok(o.limietPrijs > (orders[o.stap - 2]?.limietPrijs ?? 0), 'oplopend');
    rest -= o.aantalBtc;
    assert.ok(Math.abs(rest * o.limietPrijs - 15000) <= 0.5, `stap ${o.stap}: ${rest * o.limietPrijs}`);
    assert.equal(o.aantalBtc, Number(o.aantalBtc.toFixed(8)), '8 decimalen');
    assert.ok(Math.abs(o.eurBruto - o.winstStap) < 0.5);
  }
});

test('te kleine Bitvavo-pot: alleen wat past, dan stoppen (geen crash)', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.008, 15000, STAPPEN);
  assert.equal(orders.length, 1, JSON.stringify(orders)); // 0,00434207 past, daarna 0,0064 niet meer
  assert.equal(overgeslagen[0].stap, 2);
  assert.match(overgeslagen[0].reden, /te weinig/);
  assert.equal(api.berekenNachtladder(0.33, 0, 15000, STAPPEN).orders.length, 0);
});

test('live koers al boven een limietprijs: die stap wordt overgeslagen, hogere stappen blijven', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.03, 15000, STAPPEN, 46500);
  assert.ok(orders.every((o) => o.limietPrijs > 46500));
  assert.deepEqual(Array.from(overgeslagen, (x) => x.stap), [1, 2]);
  assert.equal(orders.length, 2);
  // gelijk aan de koers telt ook als niet erboven
  assert.equal(api.berekenNachtladder(0.33, 0.03, 15000, [200], 46061).orders.length, 0);
});

test('stap onder het Bitvavo-minimum: ladder stopt daar', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.03, 15000, [200, 4, 300]);
  assert.equal(orders.length, 1);
  assert.equal(overgeslagen[0].stap, 2);
});

test('handtekening POST en DELETE volgens Bitvavo v2 (timestamp + METHOD + pad + body)', () => {
  const geheim = 'testgeheim';
  const body = JSON.stringify({ market: 'BTC-EUR', side: 'sell' });
  const verwacht = (t) => crypto.createHmac('sha256', geheim).update(t).digest('hex');
  assert.equal(api.bitvavoHandtekening_('1700000000000', 'POST', '/v2/order', body, geheim), verwacht('1700000000000POST/v2/order' + body));
  const del = '/v2/order?market=BTC-EUR&orderId=abc&operatorId=1';
  assert.equal(api.bitvavoHandtekening_('1700000000000', 'DELETE', del, '', geheim), verwacht('1700000000000DELETE' + del));

  // en zo gaat het ook echt de deur uit
  const o = omgeving();
  o.api.bitvavoPrivateRequest_('POST', '/v2/order', { a: 1 }, 'sleutel', geheim);
  const r = o.aanroepen[0];
  assert.equal(r.payload, '{"a":1}');
  assert.equal(r.headers['Bitvavo-Access-Signature'], verwacht(r.headers['Bitvavo-Access-Timestamp'] + 'POST/v2/order{"a":1}'));
  assert.equal(r.headers['Bitvavo-Access-Key'], 'sleutel');
  assert.throws(() => o.api.bitvavoPrivateRequest_('PUT', '/v2/order', null, 'k', 's'), /niet ondersteund/);
});

test('DRY_RUN (standaard aan): nul echte POST/DELETE, wel de orders in het log', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' } });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.ok(o.log.some((t) => /Stap 1: verkoop .* à € \d+/.test(t)), o.log.join('\n'));
  assert.equal(o.syncs(), 0);
  const a = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'true', NACHTLADDER_ORDERS: '["n1"]' },
    open: [{ orderId: 'n1', side: 'sell' }] });
  a.api.annuleerNachtladder();
  // Echte ladderorders (van vóór DRY_RUN terug op true) worden toch geannuleerd: stoppen mag niets laten openstaan.
  const del = mutaties(a.aanroepen);
  assert.equal(del.length, 1);
  assert.equal(del[0].method, 'DELETE');
  assert.equal(a.props.NACHTLADDER_ORDERS, undefined);
  const leeg = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' }, open: [{ orderId: 'eigen', side: 'sell' }] });
  leeg.api.annuleerNachtladder();
  assert.equal(mutaties(leeg.aanroepen).length, 0);
  assert.equal(leeg.syncs(), 0);
});

test('echt (DRY_RUN=false): 4 limietorders postOnly/GTC met operatorId, ids bewaard, daarna sync', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', BITVAVO_OPERATOR_ID: '1001' } });
  o.api.plaatsNachtladder();
  const posts = mutaties(o.aanroepen);
  assert.equal(posts.length, 4);
  for (const p of posts) {
    const b = JSON.parse(p.payload);
    assert.equal(b.market, 'BTC-EUR'); assert.equal(b.side, 'sell'); assert.equal(b.orderType, 'limit');
    assert.equal(b.timeInForce, 'GTC'); assert.equal(b.postOnly, true); assert.equal(b.operatorId, 1001);
    assert.match(b.amount, /^0\.\d{8}$/); assert.match(b.price, /^\d+$/);
    assert.ok(Number(b.price) > 43800);
  }
  assert.equal(JSON.parse(o.props.NACHTLADDER_ORDERS).length, 4);
  assert.equal(o.syncs(), 1);
});

test('al een openstaande verkooporder: niets plaatsen', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' }, open: [{ orderId: 'eigen', side: 'sell' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.ok(o.log.some((t) => /al 1 openstaande/.test(t)));
});

test('annuleren (DRY_RUN=false): alleen de orders van de ladder, een eigen verkooporder blijft staan', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', NACHTLADDER_ORDERS: '["n1","n2"]' },
    open: [{ orderId: 'n1', side: 'sell' }, { orderId: 'eigen', side: 'sell' }, { orderId: 'koop', side: 'buy' }] });
  o.api.annuleerNachtladder();
  const del = mutaties(o.aanroepen);
  assert.equal(del.length, 1);
  assert.match(del[0].url, /\/v2\/order\?market=BTC-EUR&orderId=n1&operatorId=1$/);
  assert.equal(o.props.NACHTLADDER_ORDERS, undefined);
  assert.equal(o.syncs(), 1);
});

test('fout van Bitvavo halverwege: al geplaatste orders onthouden, mail, fout gemeld', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' }, faalBijPost: 3 });
  assert.throws(() => o.api.plaatsNachtladder(), /Bitvavo API fout \(400\)/);
  assert.equal(JSON.parse(o.props.NACHTLADDER_ORDERS).length, 2);
  assert.equal(o.mails.length, 1);
  assert.equal(o.syncs(), 1);
});

test('DRY_RUN met al een open verkooporder: toch berekenen en loggen, niets versturen', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' }, open: [{ orderId: 'eigen', side: 'sell' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.ok(o.log.some((t) => /DRY_RUN: er staan al 1 openstaande/.test(t)), o.log.join('\n'));
  assert.ok(o.log.some((t) => /Stap 1: verkoop .* à € \d+/.test(t)), o.log.join('\n'));
});

test('triggers: oude weg, plaatsen ±21:00 en annuleren ±07:30 (Amsterdam)', () => {
  const gemaakt = [], weg = [];
  const bouwer = (f) => { const t = { f }; const b = {
    timeBased: () => b, everyDays: (n) => { t.dagen = n; return b; }, atHour: (u) => { t.uur = u; return b; },
    nearMinute: (m) => { t.min = m; return b; }, inTimezone: (z) => { t.tz = z; return b; }, create: () => { gemaakt.push(t); return t; } }; return b; };
  const ctx = vm.createContext({ console: { log() {} }, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    SpreadsheetApp: { getUi: () => { throw new Error('geen ui'); } },
    ScriptApp: { getProjectTriggers: () => ['plaatsNachtladder', 'annuleerNachtladder', 'syncBitvavo'].map((f) => ({ getHandlerFunction: () => f })),
      deleteTrigger: (t) => weg.push(t.getHandlerFunction()), newTrigger: bouwer } });
  vm.runInContext(bron + '\ninstalleerNachtladderTriggers();', ctx);
  assert.deepEqual([...weg], ['plaatsNachtladder', 'annuleerNachtladder']);
  assert.deepEqual(gemaakt.map((t) => [t.f, t.dagen, t.uur, t.min, t.tz]),
    [['plaatsNachtladder', 1, 21, 0, 'Europe/Amsterdam'], ['annuleerNachtladder', 1, 7, 30, 'Europe/Amsterdam']]);
});

test('annuleren: één order net uitgevoerd → de andere worden toch geannuleerd, geen fout', () => {
  const props = { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', NACHTLADDER_ORDERS: '["n1","n2","n3"]' };
  const open = [{ orderId: 'n1', side: 'sell' }, { orderId: 'n2', side: 'sell' }, { orderId: 'n3', side: 'sell' }];
  const o = omgeving({ props, open, faalDelete: ['n1'], naDelete: [{ orderId: 'n2', side: 'sell' }, { orderId: 'n3', side: 'sell' }] });
  o.api.annuleerNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 3);
  assert.equal(o.props.NACHTLADDER_ORDERS, undefined);
  assert.equal(o.mails.length, 0);
});

test('annuleren: order blijft echt openstaan → andere toch weg, onthouden, mail en fout', () => {
  const props = { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', NACHTLADDER_ORDERS: '["n1","n2"]' };
  const open = [{ orderId: 'n1', side: 'sell' }, { orderId: 'n2', side: 'sell' }];
  const o = omgeving({ props, open, faalDelete: ['n1'] });
  assert.throws(() => o.api.annuleerNachtladder(), /staan nog open: n1/);
  assert.equal(mutaties(o.aanroepen).length, 2);
  assert.deepEqual(JSON.parse(o.props.NACHTLADDER_ORDERS), ['n1']);
  assert.equal(o.mails.length, 1);
});

test('storing bij de sync na de ladder: ladder zelf eindigt goed', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' }, syncFaalt: true });
  assert.doesNotThrow(() => o.api.plaatsNachtladder());
  assert.equal(mutaties(o.aanroepen).length, 4);
  assert.equal(o.syncs(), 1);
});

const ECHT = { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' };
const prijzen = (o) => o.aanroepen.filter((a) => a.method === 'POST').map((a) => Number(JSON.parse(a.payload).price));

test('inleg uit de sheet: bijgekocht (hogere inleg) → hogere verkoopprijzen', () => {
  const basis = omgeving({ props: { ...ECHT } });
  basis.api.plaatsNachtladder();
  assert.deepEqual(prijzen(basis), [46061, 46982, 48548, 49519]);
  const meer = omgeving({ props: { ...ECHT }, inleg: 15500 });
  meer.api.plaatsNachtladder();
  const p = prijzen(meer);
  assert.equal(p[0], Math.round((15500 + 200) / 0.33));
  assert.ok(p.every((x, i) => x > [46061, 46982, 48548, 49519][i]));
  assert.ok(meer.log.some((t) => /inleg € 15500/.test(t)));
});

test('inleg in de sheet leeg of onzin: niets plaatsen, mail, fout', () => {
  for (const waarde of ['', 'abc', 0]) {
    const o = omgeving({ props: { ...ECHT }, inleg: waarde });
    assert.throws(() => o.api.plaatsNachtladder(), /geen geldig bedrag/);
    assert.equal(mutaties(o.aanroepen).length, 0);
    assert.equal(o.mails.length, 1);
  }
});

test('inleg in de sheet lager dan het vangnet: ladder rekent met het vangnet (verkoopt nooit eerder)', () => {
  const o = omgeving({ props: { ...ECHT, NACHTLADDER_INLEG_MIN_EUR: '15000' }, inleg: 1500 });
  o.api.plaatsNachtladder();
  assert.deepEqual(prijzen(o), [46061, 46982, 48548, 49519]);
  assert.ok(o.log.some((t) => /lager dan het vangnet/.test(t)));
});

const OK = 1_700_000_000_000;
test('beveiliging: eerste keer zonder marker → vanaf nu tellen, gewoon plaatsen', () => {
  const o = omgeving({ props: { ...ECHT }, stortingen: [{ timestamp: OK, symbol: 'BTC', amount: '0.1' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 4);
  assert.ok(Number(o.props.NACHTLADDER_STORTING_OK) > 0);
});

test('beveiliging: BTC-storting na de marker → niets plaatsen, één mail (niet elke avond opnieuw)', () => {
  const props = { ...ECHT, NACHTLADDER_STORTING_OK: String(OK) };
  const st = [{ timestamp: OK + 5000, symbol: 'BTC', amount: '0.05' }];
  const o = omgeving({ props, stortingen: st });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.equal(o.mails.length, 1);
  assert.match(o.mails[0], /gepauzeerd/);
  const o2 = omgeving({ props, stortingen: st });
  o2.api.plaatsNachtladder();
  assert.equal(mutaties(o2.aanroepen).length, 0);
  assert.equal(o2.mails.length, 0);
  assert.ok(o2.log.some((t) => /0\.05000000 BTC/.test(t)));
});

test('beveiliging: na "storting verwerkt" plaatst de ladder weer', () => {
  const props = { ...ECHT, NACHTLADDER_STORTING_OK: String(OK), NACHTLADDER_STORTING_GEMELD: String(OK + 5000) };
  const o = omgeving({ props });
  o.api.nachtladderStortingVerwerkt();
  assert.ok(Number(props.NACHTLADDER_STORTING_OK) > OK);
  assert.equal(props.NACHTLADDER_STORTING_GEMELD, undefined);
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 4);
  assert.match(o.aanroepen.find((a) => a.url.includes('depositHistory')).url, new RegExp('start=' + (Number(props.NACHTLADDER_STORTING_OK) + 1)));
});

test('beveiliging: stortingen niet op te halen → niets plaatsen, mail', () => {
  const o = omgeving({ props: { ...ECHT, NACHTLADDER_STORTING_OK: String(OK) }, stortingen: 'fout' });
  assert.throws(() => o.api.plaatsNachtladder(), /Bitvavo API fout \(500\)/);
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.equal(o.mails.length, 1);
});

test('beveiliging met DRY_RUN: waarschuwing in het log, berekening toch zichtbaar, geen mail', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', NACHTLADDER_STORTING_OK: String(OK) },
    stortingen: [{ timestamp: OK + 1, symbol: 'BTC', amount: '0.2' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.equal(o.mails.length, 0);
  assert.ok(o.log.some((t) => /DRY_RUN: Er is BTC naar Bitvavo gestuurd/.test(t)));
  assert.ok(o.log.some((t) => /Stap 1: verkoop/.test(t)));
});

test('andere beurs (AANBIEDER ≠ bitvavo): ladder plaatst niets en doet geen enkel verzoek, ook met DRY_RUN uit', () => {
  const o = omgeving({ props: { AANBIEDER: 'handmatig', DRY_RUN: 'false', BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' } });
  o.api.plaatsNachtladder();
  assert.equal(o.aanroepen.length, 0);
  assert.ok(o.log.some((t) => /alleen met Bitvavo/.test(t)), o.log.join('\n'));
  const b = omgeving({ props: { AANBIEDER: 'Bitvavo', BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' } });
  b.api.plaatsNachtladder();
  assert.ok(b.aanroepen.length > 0, 'hoofdletters in AANBIEDER: gewoon Bitvavo');
});
