// Tussenlaag voor de beurs: Bitvavo en Handmatig volgens het contract in apps-script/aanbieders.gs,
// en elk bestand apps-script/aanbieder-*.gs heeft de juiste functienaam.
// Draai met: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const map = new URL('../apps-script/', import.meta.url);
const lees = (f) => fs.readFileSync(new URL(f, map), 'utf8');
const codeGs = lees('Code.gs');
const instelling = codeGs.slice(codeGs.indexOf('function instelling_('), codeGs.indexOf('\n}\n', codeGs.indexOf('function instelling_(')) + 2);

// Nagebootste Bitvavo-antwoorden (verzonnen bedragen)
const NU = Date.UTC(2026, 11, 15, 12, 0, 0);
const BITVAVO = {
  orders: [
    { orderId: 'o1', side: 'sell', status: 'filled', filledAmount: '0.01', filledAmountQuote: '600', feePaid: '1.5', price: '60000', updated: NU - 86400000 },
    { orderId: 'o2', side: 'sell', status: 'canceled', filledAmount: '0', filledAmountQuote: '0', feePaid: '0', price: '90000', updated: NU },
    { orderId: 'o3', side: 'buy', status: 'filled', filledAmount: '0.02', filledAmountQuote: '1000', feePaid: '2', price: '50000', updated: NU },
  ],
  '/v2/balance?symbol=BTC': [{ symbol: 'BTC', available: '0.1', inOrder: '0.02' }],
  '/v2/balance?symbol=EUR': [{ symbol: 'EUR', available: '12.5', inOrder: '0' }],
  '/v2/ordersOpen?market=BTC-EUR': [{ side: 'sell', price: '70000', amount: '0.01', amountRemaining: '0.005', status: 'partiallyFilled' }],
  '/v2/trades?market=BTC-EUR&limit=1000': [
    { timestamp: NU - 400 * 86400000, side: 'buy', amount: '0.1', price: '30000', fee: '7.5', feeCurrency: 'EUR', orderId: 'oud-koop' },
  ],
  '/v2/depositHistory?limit=500': [{ timestamp: NU - 500 * 86400000, symbol: 'EUR', amount: '3000', fee: '0', status: 'completed', paymentId: 'st1' }],
  '/v2/withdrawalHistory?limit=500': [],
  '/v2/withdrawalHistory?symbol=EUR&limit=500': [
    { timestamp: NU - 10 * 86400000, symbol: 'EUR', amount: '200', status: 'completed' },
    { timestamp: NU - 5 * 86400000, symbol: 'EUR', amount: '999', status: 'canceled' },
  ],
  '/v2/account/history?maxItems=100&page=1': { totalPages: 1, items: [
    { executedAt: new Date(NU - 86400000).toISOString(), type: 'sell', sentCurrency: 'BTC', sentAmount: '0.01', receivedCurrency: 'EUR', receivedAmount: '600', priceAmount: '60000', feesCurrency: 'EUR', feesAmount: '1.5', transactionId: 'tx-verkoop' },
    { executedAt: new Date(NU - 10 * 86400000).toISOString(), type: 'withdrawal', sentCurrency: 'EUR', sentAmount: '200', feesCurrency: 'EUR', feesAmount: '0', transactionId: 'tx-opname' },
    { executedAt: new Date(NU - 300 * 86400000).toISOString(), type: 'staking', receivedCurrency: 'ETH', receivedAmount: '1' },
  ] },
};

function omgeving(props = {}, opties = {}) {
  const verzoeken = [];
  const ctx = vm.createContext({ props, verzoeken, BITVAVO, opties, NU, crypto, EchteDate: Date, Buffer });
  vm.runInContext(`
    const Date = class extends EchteDate { constructor(...a) { super(...(a.length ? a : [NU])); } static now() { return NU; } };
    const Logger = { log() {} };
    const PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null) }) };
    const Utilities = { computeHmacSha256Signature: (t, s) => Array.from(crypto.createHmac('sha256', s).update(t).digest()).map(b => b > 127 ? b - 256 : b) };
    const UrlFetchApp = { fetch: (url, o) => {
      const pad = url.replace('https://api.bitvavo.com', '');
      verzoeken.push({ pad, o });
      if (opties.faal && opties.faal.test(pad)) return { getResponseCode: () => 500, getContentText: () => 'storing' };
      if (pad.startsWith('/v2/orders?market=BTC-EUR&start=')) return { getResponseCode: () => 200, getContentText: () => JSON.stringify(BITVAVO.orders) };
      if (!(pad in BITVAVO)) return { getResponseCode: () => 404, getContentText: () => 'onbekend: ' + pad };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(BITVAVO[pad]) };
    } };
    const SpreadsheetApp = { getActiveSpreadsheet: () => ({ getSheetByName: () => opties.tab || null }) };
    ${instelling}
  `, ctx);
  for (const f of fs.readdirSync(map).filter(f => /^aanbieder.*\.gs$/.test(f))) vm.runInContext(lees(f), ctx);
  vm.runInContext(lees('sjabloon/aanbieder-sjabloon.gs'), ctx);
  return ctx;
}
const run = (ctx, code) => vm.runInContext(code, ctx);

test('elk bestand aanbieder-<naam>.gs heeft een functie aanbieder_<naam>_()', () => {
  const bestanden = fs.readdirSync(map).filter(f => /^aanbieder-.*\.gs$/.test(f));
  assert.ok(bestanden.length >= 2);
  for (const f of bestanden) {
    const naam = f.slice('aanbieder-'.length, -3);
    assert.match(naam, /^[a-z0-9]+$/, f + ': alleen kleine letters en cijfers');
    assert.ok(lees(f).includes('function aanbieder_' + naam + '_('), f + ' mist function aanbieder_' + naam + '_()');
  }
});

test('standaard is Bitvavo; onbekende of ongeldige AANBIEDER geeft een duidelijke fout', () => {
  assert.equal(run(omgeving({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' }), 'aanbieder_().naam'), 'Bitvavo');
  assert.throws(() => run(omgeving({ AANBIEDER: 'bestaatniet' }), 'aanbieder_()'), /bestaat niet/);
  assert.throws(() => run(omgeving({ AANBIEDER: 'Bit vavo!' }), 'aanbieder_()'), /ongeldig/);
  assert.equal(run(omgeving({ AANBIEDER: 'bestaatniet' }), 'beursNaam_()'), 'de beurs');
});

test('Bitvavo: saldo, orders, transacties en opnames volgens het contract', () => {
  const ctx = omgeving({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' });
  const r = run(ctx, 'controleerAanbiederUitvoer_(aanbieder_())');
  assert.deepEqual(Array.from(r.fouten), []);
  const s = run(ctx, 'aanbieder_().saldo()');
  assert.ok(Math.abs(s.btc - 0.12) < 1e-12);
  assert.equal(s.eur, 12.5);
  const oo = run(ctx, 'aanbieder_().openOrders()');
  assert.deepEqual(JSON.parse(JSON.stringify(oo)), [{ kant: 'verkoop', prijs: 70000, btc: 0.005, deels: true }]);
  assert.equal(run(ctx, 'aanbieder_().euroOpnames(0)'), 200, 'geannuleerde opname telt niet mee');
  const vk = run(ctx, 'aanbieder_().afgerondeVerkopen(0)');
  assert.equal(vk.length, 1, 'alleen uitgevoerde verkooporders');
  assert.equal(vk[0].id, 'o1');
  assert.equal(vk[0].brutoEur, 600);
  const tx = run(ctx, 'aanbieder_().transacties()');
  assert.equal(tx.compleet, true);
  // rekeninggeschiedenis + oudere regels uit trades/stortingen; staking in ETH overgeslagen
  assert.deepEqual(Array.from(tx.rijen, t => t.soort), ['verkoop', 'euro-opname', 'aankoop', 'euro-storting']);
});

test('Bitvavo: handtekening en sleutel gaan alleen naar api.bitvavo.com', () => {
  const ctx = omgeving({ BITVAVO_API_KEY: 'sleutel', BITVAVO_API_SECRET: 'geheim' });
  run(ctx, 'aanbieder_().saldo()');
  const v = ctx.verzoeken[0];
  const h = v.o.headers;
  const verwacht = crypto.createHmac('sha256', 'geheim').update(h['Bitvavo-Access-Timestamp'] + 'GET' + v.pad).digest('hex');
  assert.equal(h['Bitvavo-Access-Signature'], verwacht);
  assert.equal(h['Bitvavo-Access-Key'], 'sleutel');
});

test('Bitvavo: zonder sleutels een duidelijke fout; rekeninggeschiedenis kapot → niet compleet', () => {
  assert.throws(() => run(omgeving({}), 'aanbieder_().saldo()'), /BITVAVO_API_KEY/);
  const ctx = omgeving({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' }, { faal: /account\/history/ });
  const tx = run(ctx, 'aanbieder_().transacties()');
  assert.equal(tx.compleet, false);
  assert.deepEqual(Array.from(tx.rijen, t => t.soort), ['aankoop', 'euro-storting']);
  const ctx2 = omgeving({ BITVAVO_API_KEY: 'k', BITVAVO_API_SECRET: 's' }, { faal: /symbol=EUR$/ });
  assert.equal(run(ctx2, 'aanbieder_().saldo()').eur, null, 'euro-saldo mislukt → null, geen fout');
});

test('Handmatig: saldo uit de Scripteigenschappen, komma mag, onzin geeft een fout, geen sleutel nodig', () => {
  const ctx = omgeving({ AANBIEDER: 'handmatig', HANDMATIG_BTC: '0,25', HANDMATIG_NAAM: 'Kraken', HANDMATIG_WEBSITE: 'https://www.kraken.com' });
  const a = run(ctx, 'aanbieder_()');
  assert.equal(a.naam, 'Kraken');
  assert.equal(a.website, 'https://www.kraken.com');
  assert.deepEqual(JSON.parse(JSON.stringify(a.saldo())), { btc: 0.25, eur: 0 });
  assert.equal(a.transacties(), null, 'tabblad Transacties niet overschrijven');
  assert.deepEqual(Array.from(run(ctx, 'controleerAanbiederUitvoer_(aanbieder_())').fouten), []);
  assert.throws(() => run(omgeving({ AANBIEDER: 'handmatig', HANDMATIG_BTC: 'veel' }), 'aanbieder_().saldo()'), /HANDMATIG_BTC/);
  assert.equal(ctx.verzoeken.length, 0, 'geen enkel verzoek naar een beurs');
});

test('Handmatig: euro-opnames uit tabblad Transacties (zonder geannuleerde)', () => {
  const D = (d) => new Date(Date.UTC(2026, 0, d));
  const rijen = [
    [D(5), 'Euro opgenomen (Kraken → bank)', '', '', 150, 0, '', 'Afgerond'],
    [D(6), 'Euro opgenomen (Kraken → bank)', '', '', 80, 0, '', 'Geannuleerd'],
    [D(7), 'Aankoop', 0.01, 50000, 500, 1, -501, 'Afgerond'],
  ];
  const tab = { getLastRow: () => rijen.length + 1, getRange: () => ({ getValues: () => rijen }) };
  const ctx = omgeving({ AANBIEDER: 'handmatig' }, { tab });
  // Datums in de vm maken, anders klopt instanceof Date daar niet
  rijen.forEach(r => { r[0] = vm.runInContext('new Date(' + r[0].getTime() + ')', ctx); });
  assert.equal(run(ctx, 'aanbieder_().euroOpnames(0)'), 150);
});

test('transactieRij_: teken en tekst per soort', () => {
  const ctx = omgeving();
  const rij = (t) => Array.from(run(ctx, 'transactieRij_(' + t + ", 'Kraken')"));
  const tijd = 'new Date(0)';
  assert.deepEqual(rij(`{ tijd: ${tijd}, soort: 'verkoop', btc: 0.01, koers: 60000, eur: 600, kosten: 1.5, ref: 'x' }`).slice(1),
    ['Verkoop', -0.01, 60000, 600, 1.5, 598.5, 'Afgerond', 'x']);
  assert.deepEqual(rij(`{ tijd: ${tijd}, soort: 'aankoop', btc: 0.01, koers: 50000, eur: 500, kosten: 1 }`).slice(1, 7),
    ['Aankoop', 0.01, 50000, 500, 1, -501]);
  assert.equal(rij(`{ tijd: ${tijd}, soort: 'euro-opname', eur: 200, status: 'bezig' }`)[1], 'Euro opgenomen (Kraken → bank)');
  assert.equal(rij(`{ tijd: ${tijd}, soort: 'euro-opname', eur: 200, status: 'bezig' }`)[7], 'In behandeling');
  assert.equal(rij(`{ tijd: ${tijd}, soort: 'btc-verzonden', btc: 0.5 }`)[2], -0.5);
  assert.equal(run(ctx, "transactieRij_({ tijd: new Date(0), soort: 'staking' }, 'X')"), null);
});

test('controle vangt een kapotte aanbieder af zonder te crashen; ontbrekende methodes krijgen een standaard', () => {
  const ctx = omgeving();
  const r = run(ctx, `controleerAanbiederUitvoer_(vulAanbiederAan_({
    naam: 'Kapot',
    saldo: () => ({ btc: '0.1', eur: -5 }),
    openOrders: () => [{ kant: 'sell', prijs: 1, btc: 1 }],
    transacties: () => ({ rijen: [{ tijd: 'gisteren', soort: 'verkoop' }] }),
    afgerondeVerkopen: () => { throw new Error('time-out'); },
  }, 'kapot'))`);
  const f = Array.from(r.fouten).join('\n');
  assert.match(f, /saldo\(\)\.btc/);
  assert.match(f, /saldo\(\)\.eur/);
  assert.match(f, /afgerondeVerkopen\(\) gaf een fout: time-out/);
  assert.match(f, /openOrders\(\)\[0\]/);
  assert.match(f, /rijen\[0\]\.tijd/);
  const min = run(ctx, "vulAanbiederAan_({ naam: 'Min', website: 'http://onveilig', saldo: () => ({ btc: 1, eur: null }) }, 'min')");
  assert.deepEqual(Array.from(min.openOrders()), []);
  assert.equal(min.transacties(), null);
  assert.equal(min.euroOpnames(0), 0);
  assert.equal(min.website, '', 'alleen https-adressen');
  assert.throws(() => run(ctx, "vulAanbiederAan_({ naam: 'Leeg' }, 'leeg')"), /saldo/);
});

test('sjabloon: ingevuld zonder sleutels geeft een duidelijke fout, zonder crash van de controle', () => {
  const ctx = omgeving({ AANBIEDER: 'sjabloon' });
  const r = run(ctx, 'controleerAanbiederUitvoer_(aanbieder_())');
  assert.match(Array.from(r.fouten).join('\n'), /SJABLOON_API_KEY/);
});
