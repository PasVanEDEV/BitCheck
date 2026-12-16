/**
 * TEMPLATE for your own exchange adapter. See docs/adding-an-exchange.md.
 *
 * 1. Copy this file to apps-script/aanbieder-myexchange.gs (your own name: lowercase letters/digits).
 * 2. Rename the function below to aanbieder_myexchange_ and implement the methods.
 * 3. In Script Properties set AANBIEDER = myexchange plus your own keys (e.g. MYEXCHANGE_API_KEY).
 * 4. Menu BitCheck → "Aanbieder testen" (test provider) shows whether everything is right. It changes nothing.
 *
 * Rules:
 * - Use a key with READ-ONLY rights. BitCheck never needs to trade or withdraw.
 * - Never put keys in code: read them from Script Properties.
 * - Only naam (name) and saldo() (balance) are required. Leave out what your exchange cannot do.
 * - Amounts in euros, quantities in BTC, as numbers (not strings). Times as Date.
 * - Throw an Error with a clear message if something fails; BitCheck only reports an outage after 30 minutes.
 */
function aanbieder_sjabloon_() {
  const props = PropertiesService.getScriptProperties();
  const sleutel = () => {
    const key = props.getProperty('SJABLOON_API_KEY');
    const secret = props.getProperty('SJABLOON_API_SECRET');
    if (!key || !secret) throw new Error('Set SJABLOON_API_KEY and SJABLOON_API_SECRET in Script Properties first.');
    return { key: key, secret: secret };
  };

  // Example of a signed request. Every exchange signs differently: read its API documentation.
  const get = (pad) => {
    const s = sleutel();
    const tijd = String(Date.now());
    const handtekening = Utilities.computeHmacSha256Signature(tijd + 'GET' + pad, s.secret)
      .map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
    const res = UrlFetchApp.fetch('https://api.voorbeeld-beurs.test' + pad, {
      method: 'get',
      headers: { 'API-Key': s.key, 'API-Sign': handtekening, 'API-Timestamp': tijd },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('Voorbeeldbeurs: fout ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
    return JSON.parse(res.getContentText());
  };

  return {
    naam: 'Voorbeeldbeurs',                  // shown in e-mails and on the website
    website: 'https://www.voorbeeld-beurs.test', // "Naar Voorbeeldbeurs" button ('' = no button)

    // REQUIRED. All BTC on the exchange (available + in open orders) and the euro balance (null = unknown).
    saldo: function () {
      const r = get('/balance');                 // TODO: real path and fields of your exchange
      return { btc: Number(r.BTC) || 0, eur: r.EUR === undefined ? null : Number(r.EUR) || 0 };
    },

    // Filled SELL orders (BTC-EUR) since vanafMs.
    afgerondeVerkopen: function (vanafMs) {
      return []; // TODO, e.g.: get('/orders?status=closed&since=' + vanafMs).map(o => ({
      //   id: o.id, tijd: new Date(o.closedAt), btc: Number(o.volume), brutoEur: Number(o.cost), kostenEur: Number(o.fee), prijs: Number(o.price) }))
    },

    // Open orders (BTC-EUR). kant: 'koop' = buy, 'verkoop' = sell; deels = partly filled.
    openOrders: function () {
      return []; // TODO: [{ kant: 'koop' | 'verkoop', prijs: 50000, btc: 0.01, deels: false }]
    },

    // All transactions, or null to leave the Transacties tab alone.
    // soort: aankoop | verkoop | euro-storting | euro-opname | btc-ontvangen | btc-verzonden (amounts positive)
    transacties: function () {
      return null; // TODO: { rijen: [{ tijd: new Date(...), soort: 'verkoop', btc: 0.01, koers: 60000, eur: 600, kosten: 1.5, status: 'afgerond', ref: 'abc123' }], compleet: true }
    },

    // Total euros withdrawn to the bank after vanafMs (excluding cancelled or failed).
    euroOpnames: function (vanafMs) {
      return 0; // TODO
    },
  };
}
