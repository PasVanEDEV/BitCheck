// Exchange layer: Bitvavo and Manual follow the contract in apps-script/exchanges.gs,
// and every file apps-script/exchange-*.gs has the right function name.
// Run with: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const dir = new URL('../apps-script/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, dir), 'utf8');
const codeGs = read('Code.gs');
const setting = codeGs.slice(codeGs.indexOf('function instelling_('), codeGs.indexOf('\n}\n', codeGs.indexOf('function instelling_(')) + 2);

// Simulated Bitvavo answers (invented amounts)
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const BITVAVO = {
  orders: [
    { orderId: 'o1', side: 'sell', status: 'filled', filledAmount: '0.01', filledAmountQuote: '600', feePaid: '1.5', price: '60000', updated: NOW - 86400000 },
    { orderId: 'o2', side: 'sell', status: 'canceled', filledAmount: '0', filledAmountQuote: '0', feePaid: '0', price: '90000', updated: NOW },
    { orderId: 'o3', side: 'buy', status: 'filled', filledAmount: '0.02', filledAmountQuote: '1000', feePaid: '2', price: '50000', updated: NOW },
  ],
  '/v2/balance?symbol=BTC': [{ symbol: 'BTC', available: '0.1', inOrder: '0.02' }],
  '/v2/balance?symbol=EUR': [{ symbol: 'EUR', available: '12.5', inOrder: '0' }],
  '/v2/ordersOpen?market=BTC-EUR': [{ side: 'sell', price: '70000', amount: '0.01', amountRemaining: '0.005', status: 'partiallyFilled' }],
  '/v2/trades?market=BTC-EUR&limit=1000': [
    { timestamp: NOW - 400 * 86400000, side: 'buy', amount: '0.1', price: '30000', fee: '7.5', feeCurrency: 'EUR', orderId: 'old-buy' },
  ],
  '/v2/depositHistory?limit=500': [{ timestamp: NOW - 500 * 86400000, symbol: 'EUR', amount: '3000', fee: '0', status: 'completed', paymentId: 'd1' }],
  '/v2/withdrawalHistory?limit=500': [],
  '/v2/withdrawalHistory?symbol=EUR&limit=500': [
    { timestamp: NOW - 10 * 86400000, symbol: 'EUR', amount: '200', status: 'completed' },
    { timestamp: NOW - 5 * 86400000, symbol: 'EUR', amount: '999', status: 'canceled' },
  ],
  '/v2/account/history?maxItems=100&page=1': { totalPages: 1, items: [
    { executedAt: new Date(NOW - 86400000).toISOString(), type: 'sell', sentCurrency: 'BTC', sentAmount: '0.01', receivedCurrency: 'EUR', receivedAmount: '600', priceAmount: '60000', feesCurrency: 'EUR', feesAmount: '1.5', transactionId: 'tx-sell' },
    { executedAt: new Date(NOW - 10 * 86400000).toISOString(), type: 'withdrawal', sentCurrency: 'EUR', sentAmount: '200', feesCurrency: 'EUR', feesAmount: '0', transactionId: 'tx-withdrawal' },
    { executedAt: new Date(NOW - 300 * 86400000).toISOString(), type: 'staking', receivedCurrency: 'ETH', receivedAmount: '1' },
  ] },
};

function environment(props = {}, options = {}) {
  const requests = [];
  const ctx = vm.createContext({ props, requests, BITVAVO, options, NOW, crypto, RealDate: Date, Buffer });
  vm.runInContext(`
    const Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
    const Logger = { log() {} };
    const PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null) }) };
    const Utilities = { computeHmacSha256Signature: (t, s) => Array.from(crypto.createHmac('sha256', s).update(t).digest()).map(b => b > 127 ? b - 256 : b) };
    const UrlFetchApp = { fetch: (url, o) => {
      const path = url.replace('https://api.bitvavo.com', '');
      requests.push({ path, o });
      if (options.fail && options.fail.test(path)) return { getResponseCode: () => 500, getContentText: () => 'outage' };
      if (path.startsWith('/v2/orders?market=BTC-EUR&start=')) return { getResponseCode: () => 200, getContentText: () => JSON.stringify(BITVAVO.orders) };
      if (!(path in BITVAVO)) return { getResponseCode: () => 404, getContentText: () => 'unknown: ' + path };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(BITVAVO[path]) };
    } };
    const SpreadsheetApp = { getActiveSpreadsheet: () => ({ getSheetByName: () => options.tab || null }) };
    ${setting}
  `, ctx);
  for (const f of fs.readdirSync(dir).filter(f => /^exchange.*\.gs$/.test(f))) vm.runInContext(read(f), ctx);
  vm.runInContext(read('template/exchange-template.gs'), ctx);
  return ctx;
}
const run = (ctx, code) => vm.runInContext(code, ctx);

test('every file exchange-<name>.gs has a function exchange_<name>_()', () => {
  const files = fs.readdirSync(dir).filter(f => /^exchange-.*\.gs$/.test(f));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const name = f.slice('exchange-'.length, -3);
    assert.match(name, /^[a-z0-9]+$/, f + ': lowercase letters and digits only');
    assert.ok(read(f).includes('function exchange_' + name + '_('), f + ' is missing function exchange_' + name + '_()');
  }
});

test('default is Bitvavo; an unknown or invalid EXCHANGE gives a clear error', () => {
  assert.equal(run(environment({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' }), 'exchange_().name'), 'Bitvavo');
  assert.throws(() => run(environment({ EXCHANGE: 'doesnotexist' }), 'exchange_()'), /does not exist/);
  assert.throws(() => run(environment({ EXCHANGE: 'Bit vavo!' }), 'exchange_()'), /invalid/);
  assert.equal(run(environment({ EXCHANGE: 'doesnotexist' }), 'exchangeName_()'), 'the exchange');
});

test('Bitvavo: balance, orders, transactions and withdrawals follow the contract', () => {
  const ctx = environment({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' });
  const r = run(ctx, 'checkExchangeOutput_(exchange_())');
  assert.deepEqual(Array.from(r.errors), []);
  const b = run(ctx, 'exchange_().balance()');
  assert.ok(Math.abs(b.btc - 0.12) < 1e-12);
  assert.equal(b.eur, 12.5);
  const oo = run(ctx, 'exchange_().openOrders()');
  assert.deepEqual(JSON.parse(JSON.stringify(oo)), [{ side: 'sell', price: 70000, btc: 0.005, partial: true }]);
  assert.equal(run(ctx, 'exchange_().euroWithdrawals(0)'), 200, 'a cancelled withdrawal does not count');
  const sells = run(ctx, 'exchange_().filledSells(0)');
  assert.equal(sells.length, 1, 'only filled sell orders');
  assert.equal(sells[0].id, 'o1');
  assert.equal(sells[0].grossEur, 600);
  const tx = run(ctx, 'exchange_().transactions()');
  assert.equal(tx.complete, true);
  // account history + older rows from trades/deposits; staking in ETH skipped
  assert.deepEqual(Array.from(tx.rows, t => t.type), ['sell', 'eur-withdrawal', 'buy', 'eur-deposit']);
});

test('Bitvavo: signature and key only go to api.bitvavo.com', () => {
  const ctx = environment({ BITVAVO_API_KEY: 'key', BITVAVO_API_SECRET: 'secret' });
  run(ctx, 'exchange_().balance()');
  const v = ctx.requests[0];
  const h = v.o.headers;
  const expected = crypto.createHmac('sha256', 'secret').update(h['Bitvavo-Access-Timestamp'] + 'GET' + v.path).digest('hex');
  assert.equal(h['Bitvavo-Access-Signature'], expected);
  assert.equal(h['Bitvavo-Access-Key'], 'key');
});

test('Bitvavo: a clear error without keys; broken account history → not complete', () => {
  assert.throws(() => run(environment({}), 'exchange_().balance()'), /BITVAVO_API_KEY/);
  const ctx = environment({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' }, { fail: /account\/history/ });
  const tx = run(ctx, 'exchange_().transactions()');
  assert.equal(tx.complete, false);
  assert.deepEqual(Array.from(tx.rows, t => t.type), ['buy', 'eur-deposit']);
  const ctx2 = environment({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' }, { fail: /symbol=EUR$/ });
  assert.equal(run(ctx2, 'exchange_().balance()').eur, null, 'euro balance failed → null, no error');
});

test('Manual: balance from Script Properties, a comma is allowed, nonsense gives an error, no key needed', () => {
  const ctx = environment({ EXCHANGE: 'manual', MANUAL_BTC: '0,25', MANUAL_NAME: 'Kraken', MANUAL_WEBSITE: 'https://www.kraken.com' });
  const x = run(ctx, 'exchange_()');
  assert.equal(x.name, 'Kraken');
  assert.equal(x.website, 'https://www.kraken.com');
  assert.deepEqual(JSON.parse(JSON.stringify(x.balance())), { btc: 0.25, eur: 0 });
  assert.equal(x.transactions(), null, 'do not overwrite the Transactions tab');
  assert.deepEqual(Array.from(run(ctx, 'checkExchangeOutput_(exchange_())').errors), []);
  assert.throws(() => run(environment({ EXCHANGE: 'manual', MANUAL_BTC: 'lots' }), 'exchange_().balance()'), /MANUAL_BTC/);
  assert.equal(ctx.requests.length, 0, 'not a single request to an exchange');
});

test('Manual: euro withdrawals from the Transactions tab (excluding cancelled)', () => {
  const D = (d) => new Date(Date.UTC(2026, 0, d));
  const rows = [
    [D(5), 'EUR withdrawn (Kraken → bank)', '', '', 150, 0, '', 'Done'],
    [D(6), 'EUR withdrawn (Kraken → bank)', '', '', 80, 0, '', 'Cancelled'],
    [D(7), 'Buy', 0.01, 50000, 500, 1, -501, 'Done'],
  ];
  const tab = { getLastRow: () => rows.length + 1, getRange: () => ({ getValues: () => rows }) };
  const ctx = environment({ EXCHANGE: 'manual' }, { tab });
  // Create the dates inside the vm, otherwise instanceof Date fails there
  rows.forEach(r => { r[0] = vm.runInContext('new Date(' + r[0].getTime() + ')', ctx); });
  assert.equal(run(ctx, 'exchange_().euroWithdrawals(0)'), 150);
});

test('transactionRow_: sign and text per type', () => {
  const ctx = environment();
  const row = (t) => Array.from(run(ctx, 'transactionRow_(' + t + ", 'Kraken')"));
  const time = 'new Date(0)';
  assert.deepEqual(row(`{ time: ${time}, type: 'sell', btc: 0.01, price: 60000, eur: 600, fee: 1.5, ref: 'x' }`).slice(1),
    ['Sell', -0.01, 60000, 600, 1.5, 598.5, 'Done', 'x']);
  assert.deepEqual(row(`{ time: ${time}, type: 'buy', btc: 0.01, price: 50000, eur: 500, fee: 1 }`).slice(1, 7),
    ['Buy', 0.01, 50000, 500, 1, -501]);
  assert.equal(row(`{ time: ${time}, type: 'eur-withdrawal', eur: 200, status: 'pending' }`)[1], 'EUR withdrawn (Kraken → bank)');
  assert.equal(row(`{ time: ${time}, type: 'eur-withdrawal', eur: 200, status: 'pending' }`)[7], 'Pending');
  assert.equal(row(`{ time: ${time}, type: 'btc-sent', btc: 0.5 }`)[2], -0.5);
  assert.equal(run(ctx, "transactionRow_({ time: new Date(0), type: 'staking' }, 'X')"), null);
});

test('the check catches a broken exchange without crashing; missing methods get a default', () => {
  const ctx = environment();
  const r = run(ctx, `checkExchangeOutput_(completeExchange_({
    name: 'Broken',
    balance: () => ({ btc: '0.1', eur: -5 }),
    openOrders: () => [{ side: 'verkoop', price: 1, btc: 1 }],
    transactions: () => ({ rows: [{ time: 'yesterday', type: 'sell' }] }),
    filledSells: () => { throw new Error('time-out'); },
  }, 'broken'))`);
  const e = Array.from(r.errors).join('\n');
  assert.match(e, /balance\(\)\.btc/);
  assert.match(e, /balance\(\)\.eur/);
  assert.match(e, /filledSells\(\) threw an error: time-out/);
  assert.match(e, /openOrders\(\)\[0\]/);
  assert.match(e, /rows\[0\]\.time/);
  const min = run(ctx, "completeExchange_({ name: 'Min', website: 'http://insecure', balance: () => ({ btc: 1, eur: null }) }, 'min')");
  assert.deepEqual(Array.from(min.openOrders()), []);
  assert.equal(min.transactions(), null);
  assert.equal(min.euroWithdrawals(0), 0);
  assert.equal(min.website, '', 'https addresses only');
  assert.throws(() => run(ctx, "completeExchange_({ name: 'Empty' }, 'empty')"), /balance/);
});

test('template: without keys it gives a clear error, without crashing the check', () => {
  const ctx = environment({ EXCHANGE: 'template' });
  const r = run(ctx, 'checkExchangeOutput_(exchange_())');
  assert.match(Array.from(r.errors).join('\n'), /TEMPLATE_API_KEY/);
});
