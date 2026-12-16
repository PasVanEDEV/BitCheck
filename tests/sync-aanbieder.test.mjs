// Rooktest: de hele ophaalronde (syncBitvavoIntern_) met alle .gs-bestanden, nagebootste Google-diensten
// en elke aanbieder. Vangt vergeten verwijzingen (bijv. naar een oude functie) en controleert wat er in
// Overzicht!B5 (aantal BTC) en B7 (al opgenomen) komt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const map = new URL('../apps-script/', import.meta.url);
const bestanden = fs.readdirSync(map).filter(f => f.endsWith('.gs')).sort();
const NU = Date.UTC(2026, 11, 15, 12, 0, 0);

const ANTWOORD = {
  '/v2/ticker/price?market=BTC-EUR': { price: '60000' },
  '/v2/ticker/24h?market=BTC-EUR': { open: '59000', high: '61000', low: '58000', last: '60000', volume: '100' },
  '/v2/balance?symbol=BTC': [{ available: '0.1', inOrder: '0' }],
  '/v2/balance?symbol=EUR': [{ available: '50', inOrder: '0' }],
  '/v2/ordersOpen?market=BTC-EUR': [],
  '/v2/trades?market=BTC-EUR&limit=1000': [],
  '/v2/depositHistory?limit=500': [],
  '/v2/withdrawalHistory?limit=500': [],
  '/v2/withdrawalHistory?symbol=EUR&limit=500': [{ timestamp: NU - 86400000, symbol: 'EUR', amount: '300', status: 'completed' }],
  '/v2/account/history?maxItems=100&page=1': { totalPages: 1, items: [] },
};

function sheetStub(cellen) {
  const bereik = (a1) => new Proxy(function () {}, {
    get(_, k) {
      if (k === 'setValue') return (v) => { cellen[a1] = v; return bereik(a1); };
      if (k === 'getValue') return () => (a1 in cellen ? cellen[a1] : '');
      if (k === 'getDisplayValue') return () => String(a1 in cellen ? cellen[a1] : '');
      if (k === 'getValues' || k === 'getDisplayValues') return () => [];
      return () => bereik(a1);
    },
  });
  const blad = new Proxy(function () {}, {
    get(_, k) {
      if (k === 'getRange') return (a, ...rest) => bereik(typeof a === 'string' ? a : [a, ...rest].join(','));
      if (k === 'getLastRow' || k === 'getLastColumn') return () => 1;
      if (k === 'getName') return () => 'Overzicht';
      return () => blad;
    },
  });
  return { getSheetByName: () => blad, getSheets: () => [blad], insertSheet: () => blad, getId: () => 'x', getUrl: () => '' };
}

function draai(props) {
  const cellen = { B3: 5000 };
  const store = { ...props };
  const ctx = vm.createContext({ store, cellen, ANTWOORD, NU, crypto, EchteDate: Date, sheetStub, mails: [] });
  vm.runInContext(`
    const Date = class extends EchteDate { constructor(...a) { super(...(a.length ? a : [NU])); } static now() { return NU; } };
    const console = { log() {}, warn() {} };
    const Logger = { log() {} };
    const props = { getProperty: (k) => (k in store ? store[k] : null), setProperty: (k, v) => { store[k] = String(v); },
      deleteProperty: (k) => { delete store[k]; }, getProperties: () => ({ ...store }) };
    const PropertiesService = { getScriptProperties: () => props };
    const LockService = { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }), getUserLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) };
    const Utilities = {
      formatDate: (d, tz, f) => new EchteDate(d).toISOString(),
      computeHmacSha256Signature: (t, s) => Array.from(crypto.createHmac('sha256', s).update(t).digest()).map(b => b > 127 ? b - 256 : b),
      computeDigest: () => [], DigestAlgorithm: {}, getUuid: () => 'u', sleep() {},
    };
    const UrlFetchApp = { fetch: (url) => {
      const pad = url.replace('https://api.bitvavo.com', '');
      let body = ANTWOORD[pad];
      if (pad.indexOf('/v2/orders?market=BTC-EUR&start=') === 0) body = [];
      if (pad.indexOf('/candles') >= 0) body = Array.from({ length: 200 }, (_, i) => [NU - i * 86400000, 60000, 61000, 59000, 60000 - i, 1]);
      if (body === undefined) return { getResponseCode: () => 404, getContentText: () => 'onbekend ' + pad };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
    } };
    const ss = sheetStub(cellen);
    const SpreadsheetApp = { getActiveSpreadsheet: () => ss, flush() {}, getUi: () => { throw new Error('geen UI'); }, WrapStrategy: {} };
    const MailApp = { sendEmail: (o) => mails.push(o.subject || o) };
    const GmailApp = MailApp;
    const Session = { getEffectiveUser: () => ({ getEmail: () => 'test@example.com' }), getActiveUser: () => ({ getEmail: () => 'test@example.com' }) };
    const ScriptApp = { getOAuthToken: () => 't', getService: () => ({ getUrl: () => '' }) };
    const CacheService = { getScriptCache: () => ({ get: () => null, put() {} }) };
  `, ctx);
  for (const f of bestanden) vm.runInContext(fs.readFileSync(new URL(f, map), 'utf8'), ctx, { filename: f });
  vm.runInContext('syncBitvavoIntern_(true)', ctx);
  return { cellen, store, mails: ctx.mails };
}

test('volledige ophaalronde met Bitvavo', () => {
  const { cellen, store } = draai({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's', TREZOR_BTC: '0.2' });
  assert.equal(cellen.B4, 60000);
  assert.ok(Math.abs(cellen.B5 - 0.3) < 1e-12, 'Trezor + beurs');
  assert.equal(cellen.B7, 350, 'opname 300 + euro-saldo 50');
  assert.equal(store.EUR_SALDO_BITVAVO, '50');
});

test('volledige ophaalronde met Handmatig: geen enkel verzoek met sleutel nodig', () => {
  const { cellen } = draai({ AANBIEDER: 'handmatig', HANDMATIG_BTC: '0.15', START_OPGENOMEN_EUR: '100' });
  assert.equal(cellen.B4, 60000);
  assert.equal(cellen.B5, 0.15);
  assert.equal(cellen.B7, 100);
});

test('onbekende aanbieder: ophaalronde stopt met een duidelijke fout', () => {
  assert.throws(() => draai({ AANBIEDER: 'kraken' }), /Aanbieder "kraken" bestaat niet/);
});
