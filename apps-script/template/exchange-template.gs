/**
 * TEMPLATE for your own exchange adapter. See docs/adding-an-exchange.md.
 *
 * 1. Copy this file to apps-script/exchange-myexchange.gs (your own name: lowercase letters/digits).
 * 2. Rename the function below to exchange_myexchange_ and implement the methods.
 * 3. In Script Properties set EXCHANGE = myexchange plus your own keys (e.g. MYEXCHANGE_API_KEY).
 * 4. Menu BitCheck → "Test exchange" shows whether everything is right. It changes nothing.
 *
 * Rules:
 * - Use a key with READ-ONLY rights. BitCheck never needs to trade or withdraw.
 * - Never put keys in code: read them from Script Properties.
 * - Only name and balance() are required. Leave out what your exchange cannot do.
 * - Amounts in euros, quantities in BTC, as numbers (not strings). Times as Date.
 * - Throw an Error with a clear message if something fails; BitCheck only reports an outage after 30 minutes.
 */
function exchange_template_() {
  const props = PropertiesService.getScriptProperties();
  const keys = () => {
    const key = props.getProperty('TEMPLATE_API_KEY');
    const secret = props.getProperty('TEMPLATE_API_SECRET');
    if (!key || !secret) throw new Error('Set TEMPLATE_API_KEY and TEMPLATE_API_SECRET in Script Properties first.');
    return { key: key, secret: secret };
  };

  // Example of a signed request. Every exchange signs differently: read its API documentation.
  const get = (path) => {
    const k = keys();
    const time = String(Date.now());
    const signature = Utilities.computeHmacSha256Signature(time + 'GET' + path, k.secret)
      .map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
    const res = UrlFetchApp.fetch('https://api.example-exchange.test' + path, {
      method: 'get',
      headers: { 'API-Key': k.key, 'API-Sign': signature, 'API-Timestamp': time },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('Example exchange: error ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
    return JSON.parse(res.getContentText());
  };

  return {
    name: 'Example Exchange',                     // shown in e-mails and on the website
    website: 'https://www.example-exchange.test', // "Go to Example Exchange" button ('' = no button)

    // REQUIRED. All BTC on the exchange (available + in open orders) and the euro balance (null = unknown).
    balance: function () {
      const r = get('/balance');                  // TODO: real path and fields of your exchange
      return { btc: Number(r.BTC) || 0, eur: r.EUR === undefined ? null : Number(r.EUR) || 0 };
    },

    // Filled SELL orders (BTC-EUR) since sinceMs.
    filledSells: function (sinceMs) {
      return []; // TODO, e.g.: get('/orders?status=closed&since=' + sinceMs).map(o => ({
      //   id: o.id, time: new Date(o.closedAt), btc: Number(o.volume), grossEur: Number(o.cost), feeEur: Number(o.fee), price: Number(o.price) }))
    },

    // Open orders (BTC-EUR).
    openOrders: function () {
      return []; // TODO: [{ side: 'buy' | 'sell', price: 50000, btc: 0.01, partial: false }]
    },

    // All transactions, or null to leave the Transactions tab alone.
    // type: buy | sell | eur-deposit | eur-withdrawal | btc-received | btc-sent (amounts positive)
    transactions: function () {
      return null; // TODO: { rows: [{ time: new Date(...), type: 'sell', btc: 0.01, price: 60000, eur: 600, fee: 1.5, status: 'done', ref: 'abc123' }], complete: true }
    },

    // Total euros withdrawn to the bank after sinceMs (excluding cancelled or failed).
    euroWithdrawals: function (sinceMs) {
      return 0; // TODO
    },
  };
}
