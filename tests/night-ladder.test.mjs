// Night Ladder (apps-script/night-ladder.gs): calculation, signature, DRY_RUN and cancelling.
// Runs the real functions in a vm with simulated Google and Bitvavo services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const bron = fs.readFileSync(new URL('../apps-script/night-ladder.gs', import.meta.url), 'utf8');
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
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => (n === 'Overview' ? { getRange: (a) => ({ getValue: () => (a === 'B3' ? inleg : '') }) } : null) }) },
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

test('exact ladder: the investment stays after every step, prices rising', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.03, 15000, STAPPEN);
  assert.equal(orders.length, 4);
  assert.equal(overgeslagen.length, 0);
  assert.deepEqual(Array.from(orders, (o) => o.limietPrijs), [46061, 46982, 48548, 49519]);
  let rest = 0.33;
  for (const o of orders) {
    assert.ok(o.limietPrijs > (orders[o.stap - 2]?.limietPrijs ?? 0), 'rising');
    rest -= o.aantalBtc;
    assert.ok(Math.abs(rest * o.limietPrijs - 15000) <= 0.5, `step ${o.stap}: ${rest * o.limietPrijs}`);
    assert.equal(o.aantalBtc, Number(o.aantalBtc.toFixed(8)), '8 decimals');
    assert.ok(Math.abs(o.eurBruto - o.winstStap) < 0.5);
  }
});

test('Bitvavo pot too small: only what fits, then stop (no crash)', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.008, 15000, STAPPEN);
  assert.equal(orders.length, 1, JSON.stringify(orders)); // 0.00434207 fits, then 0.0064 no longer does
  assert.equal(overgeslagen[0].stap, 2);
  assert.match(overgeslagen[0].reden, /not enough/);
  assert.equal(api.berekenNachtladder(0.33, 0, 15000, STAPPEN).orders.length, 0);
});

test('live price already above a limit price: that step is skipped, higher steps stay', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.03, 15000, STAPPEN, 46500);
  assert.ok(orders.every((o) => o.limietPrijs > 46500));
  assert.deepEqual(Array.from(overgeslagen, (x) => x.stap), [1, 2]);
  assert.equal(orders.length, 2);
  // equal to the price also counts as not above it
  assert.equal(api.berekenNachtladder(0.33, 0.03, 15000, [200], 46061).orders.length, 0);
});

test('step below the Bitvavo minimum: the ladder stops there', () => {
  const { orders, overgeslagen } = api.berekenNachtladder(0.33, 0.03, 15000, [200, 4, 300]);
  assert.equal(orders.length, 1);
  assert.equal(overgeslagen[0].stap, 2);
});

test('signature for POST and DELETE per Bitvavo v2 (timestamp + METHOD + path + body)', () => {
  const geheim = 'testgeheim';
  const body = JSON.stringify({ market: 'BTC-EUR', side: 'sell' });
  const verwacht = (t) => crypto.createHmac('sha256', geheim).update(t).digest('hex');
  assert.equal(api.bitvavoHandtekening_('1700000000000', 'POST', '/v2/order', body, geheim), verwacht('1700000000000POST/v2/order' + body));
  const del = '/v2/order?market=BTC-EUR&orderId=abc&operatorId=1';
  assert.equal(api.bitvavoHandtekening_('1700000000000', 'DELETE', del, '', geheim), verwacht('1700000000000DELETE' + del));

  // and this is also what really goes out
  const o = omgeving();
  o.api.bitvavoPrivateRequest_('POST', '/v2/order', { a: 1 }, 'sleutel', geheim);
  const r = o.aanroepen[0];
  assert.equal(r.payload, '{"a":1}');
  assert.equal(r.headers['Bitvavo-Access-Signature'], verwacht(r.headers['Bitvavo-Access-Timestamp'] + 'POST/v2/order{"a":1}'));
  assert.equal(r.headers['Bitvavo-Access-Key'], 'sleutel');
  assert.throws(() => o.api.bitvavoPrivateRequest_('PUT', '/v2/order', null, 'k', 's'), /not supported/);
});

test('DRY_RUN (on by default): zero real POST/DELETE, but the orders are in the log', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' } });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.ok(o.log.some((t) => /Step 1: sell .* at € \d+/.test(t)), o.log.join('\n'));
  assert.equal(o.syncs(), 0);
  const a = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'true', NACHTLADDER_ORDERS: '["n1"]' },
    open: [{ orderId: 'n1', side: 'sell' }] });
  a.api.annuleerNachtladder();
  // Real ladder orders (from before DRY_RUN went back to true) are still cancelled: stopping must leave nothing open.
  const del = mutaties(a.aanroepen);
  assert.equal(del.length, 1);
  assert.equal(del[0].method, 'DELETE');
  assert.equal(a.props.NACHTLADDER_ORDERS, undefined);
  const leeg = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' }, open: [{ orderId: 'eigen', side: 'sell' }] });
  leeg.api.annuleerNachtladder();
  assert.equal(mutaties(leeg.aanroepen).length, 0);
  assert.equal(leeg.syncs(), 0);
});

test('for real (DRY_RUN=false): 4 limit orders postOnly/GTC with operatorId, ids stored, then sync', () => {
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

test('already an open sell order: place nothing', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' }, open: [{ orderId: 'eigen', side: 'sell' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.ok(o.log.some((t) => /already 1 open/.test(t)));
});

test('cancel (DRY_RUN=false): only the ladder orders, your own sell order stays', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', NACHTLADDER_ORDERS: '["n1","n2"]' },
    open: [{ orderId: 'n1', side: 'sell' }, { orderId: 'eigen', side: 'sell' }, { orderId: 'koop', side: 'buy' }] });
  o.api.annuleerNachtladder();
  const del = mutaties(o.aanroepen);
  assert.equal(del.length, 1);
  assert.match(del[0].url, /\/v2\/order\?market=BTC-EUR&orderId=n1&operatorId=1$/);
  assert.equal(o.props.NACHTLADDER_ORDERS, undefined);
  assert.equal(o.syncs(), 1);
});

test('Bitvavo error halfway: orders already placed are remembered, e-mail, error reported', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' }, faalBijPost: 3 });
  assert.throws(() => o.api.plaatsNachtladder(), /Bitvavo API error \(400\)/);
  assert.equal(JSON.parse(o.props.NACHTLADDER_ORDERS).length, 2);
  assert.equal(o.mails.length, 1);
  assert.equal(o.syncs(), 1);
});

test('DRY_RUN with an open sell order already: still calculate and log, send nothing', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' }, open: [{ orderId: 'eigen', side: 'sell' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.ok(o.log.some((t) => /DRY_RUN: there are already 1 open/.test(t)), o.log.join('\n'));
  assert.ok(o.log.some((t) => /Step 1: sell .* at € \d+/.test(t)), o.log.join('\n'));
});

test('triggers: old ones removed, place ±21:00 and cancel ±07:30 (Amsterdam)', () => {
  const gemaakt = [], weg = [];
  const bouwer = (f) => { const t = { f }; const b = {
    timeBased: () => b, everyDays: (n) => { t.dagen = n; return b; }, atHour: (u) => { t.uur = u; return b; },
    nearMinute: (m) => { t.min = m; return b; }, inTimezone: (z) => { t.tz = z; return b; }, create: () => { gemaakt.push(t); return t; } }; return b; };
  const ctx = vm.createContext({ console: { log() {} }, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    SpreadsheetApp: { getUi: () => { throw new Error('no ui'); } },
    ScriptApp: { getProjectTriggers: () => ['plaatsNachtladder', 'annuleerNachtladder', 'syncBitvavo'].map((f) => ({ getHandlerFunction: () => f })),
      deleteTrigger: (t) => weg.push(t.getHandlerFunction()), newTrigger: bouwer } });
  vm.runInContext(bron + '\ninstalleerNachtladderTriggers();', ctx);
  assert.deepEqual([...weg], ['plaatsNachtladder', 'annuleerNachtladder']);
  assert.deepEqual(gemaakt.map((t) => [t.f, t.dagen, t.uur, t.min, t.tz]),
    [['plaatsNachtladder', 1, 21, 0, 'Europe/Amsterdam'], ['annuleerNachtladder', 1, 7, 30, 'Europe/Amsterdam']]);
});

test('cancel: one order just filled → the others are still cancelled, no error', () => {
  const props = { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', NACHTLADDER_ORDERS: '["n1","n2","n3"]' };
  const open = [{ orderId: 'n1', side: 'sell' }, { orderId: 'n2', side: 'sell' }, { orderId: 'n3', side: 'sell' }];
  const o = omgeving({ props, open, faalDelete: ['n1'], naDelete: [{ orderId: 'n2', side: 'sell' }, { orderId: 'n3', side: 'sell' }] });
  o.api.annuleerNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 3);
  assert.equal(o.props.NACHTLADDER_ORDERS, undefined);
  assert.equal(o.mails.length, 0);
});

test('cancel: an order really stays open → the others go anyway, remembered, e-mail and error', () => {
  const props = { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false', NACHTLADDER_ORDERS: '["n1","n2"]' };
  const open = [{ orderId: 'n1', side: 'sell' }, { orderId: 'n2', side: 'sell' }];
  const o = omgeving({ props, open, faalDelete: ['n1'] });
  assert.throws(() => o.api.annuleerNachtladder(), /are still open: n1/);
  assert.equal(mutaties(o.aanroepen).length, 2);
  assert.deepEqual(JSON.parse(o.props.NACHTLADDER_ORDERS), ['n1']);
  assert.equal(o.mails.length, 1);
});

test('outage in the sync after the ladder: the ladder itself ends fine', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' }, syncFaalt: true });
  assert.doesNotThrow(() => o.api.plaatsNachtladder());
  assert.equal(mutaties(o.aanroepen).length, 4);
  assert.equal(o.syncs(), 1);
});

const ECHT = { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', DRY_RUN: 'false' };
const prijzen = (o) => o.aanroepen.filter((a) => a.method === 'POST').map((a) => Number(JSON.parse(a.payload).price));

test('investment from the sheet: bought more (higher investment) → higher sell prices', () => {
  const basis = omgeving({ props: { ...ECHT } });
  basis.api.plaatsNachtladder();
  assert.deepEqual(prijzen(basis), [46061, 46982, 48548, 49519]);
  const meer = omgeving({ props: { ...ECHT }, inleg: 15500 });
  meer.api.plaatsNachtladder();
  const p = prijzen(meer);
  assert.equal(p[0], Math.round((15500 + 200) / 0.33));
  assert.ok(p.every((x, i) => x > [46061, 46982, 48548, 49519][i]));
  assert.ok(meer.log.some((t) => /investment € 15500/.test(t)));
});

test('investment in the sheet empty or nonsense: place nothing, e-mail, error', () => {
  for (const waarde of ['', 'abc', 0]) {
    const o = omgeving({ props: { ...ECHT }, inleg: waarde });
    assert.throws(() => o.api.plaatsNachtladder(), /not a valid amount/);
    assert.equal(mutaties(o.aanroepen).length, 0);
    assert.equal(o.mails.length, 1);
  }
});

test('investment in the sheet lower than the safety net: the ladder uses the safety net (never sells earlier)', () => {
  const o = omgeving({ props: { ...ECHT, NIGHT_LADDER_MIN_INVESTMENT_EUR: '15000' }, inleg: 1500 });
  o.api.plaatsNachtladder();
  assert.deepEqual(prijzen(o), [46061, 46982, 48548, 49519]);
  assert.ok(o.log.some((t) => /lower than the safety net/.test(t)));
});

const OK = 1_700_000_000_000;
test('protection: first time without a marker → count from now, place as usual', () => {
  const o = omgeving({ props: { ...ECHT }, stortingen: [{ timestamp: OK, symbol: 'BTC', amount: '0.1' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 4);
  assert.ok(Number(o.props.NACHTLADDER_STORTING_OK) > 0);
});

test('protection: BTC deposit after the marker → place nothing, one e-mail (not again every evening)', () => {
  const props = { ...ECHT, NACHTLADDER_STORTING_OK: String(OK) };
  const st = [{ timestamp: OK + 5000, symbol: 'BTC', amount: '0.05' }];
  const o = omgeving({ props, stortingen: st });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.equal(o.mails.length, 1);
  assert.match(o.mails[0], /paused/);
  const o2 = omgeving({ props, stortingen: st });
  o2.api.plaatsNachtladder();
  assert.equal(mutaties(o2.aanroepen).length, 0);
  assert.equal(o2.mails.length, 0);
  assert.ok(o2.log.some((t) => /0\.05000000 BTC/.test(t)));
});

test('protection: after "deposit processed" the ladder places again', () => {
  const props = { ...ECHT, NACHTLADDER_STORTING_OK: String(OK), NACHTLADDER_STORTING_GEMELD: String(OK + 5000) };
  const o = omgeving({ props });
  o.api.nachtladderStortingVerwerkt();
  assert.ok(Number(props.NACHTLADDER_STORTING_OK) > OK);
  assert.equal(props.NACHTLADDER_STORTING_GEMELD, undefined);
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 4);
  assert.match(o.aanroepen.find((a) => a.url.includes('depositHistory')).url, new RegExp('start=' + (Number(props.NACHTLADDER_STORTING_OK) + 1)));
});

test('protection: deposits cannot be fetched → place nothing, e-mail', () => {
  const o = omgeving({ props: { ...ECHT, NACHTLADDER_STORTING_OK: String(OK) }, stortingen: 'fout' });
  assert.throws(() => o.api.plaatsNachtladder(), /Bitvavo API error \(500\)/);
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.equal(o.mails.length, 1);
});

test('protection with DRY_RUN: warning in the log, calculation still visible, no e-mail', () => {
  const o = omgeving({ props: { BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's', NACHTLADDER_STORTING_OK: String(OK) },
    stortingen: [{ timestamp: OK + 1, symbol: 'BTC', amount: '0.2' }] });
  o.api.plaatsNachtladder();
  assert.equal(mutaties(o.aanroepen).length, 0);
  assert.equal(o.mails.length, 0);
  assert.ok(o.log.some((t) => /DRY_RUN: BTC was sent to Bitvavo/.test(t)));
  assert.ok(o.log.some((t) => /Step 1: sell/.test(t)));
});

test('other exchange (EXCHANGE ≠ bitvavo): the ladder places nothing and makes no request at all, even with DRY_RUN off', () => {
  const o = omgeving({ props: { EXCHANGE: 'manual', DRY_RUN: 'false', BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' } });
  o.api.plaatsNachtladder();
  assert.equal(o.aanroepen.length, 0);
  assert.ok(o.log.some((t) => /only works with Bitvavo/.test(t)), o.log.join('\n'));
  const b = omgeving({ props: { EXCHANGE: 'Bitvavo', BITVAVO_TRADE_API_KEY: 'k', BITVAVO_TRADE_API_SECRET: 's' } });
  b.api.plaatsNachtladder();
  assert.ok(b.aanroepen.length > 0, 'capitals in EXCHANGE: still Bitvavo');
});
