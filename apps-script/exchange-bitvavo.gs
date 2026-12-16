/**
 * Exchange: Bitvavo (https://docs.bitvavo.com). EXCHANGE = bitvavo (default).
 * Script Properties: BITVAVO_API_KEY and BITVAVO_API_SECRET (key with "View" rights only).
 * Contract: see exchanges.gs.
 */
function exchange_bitvavo_() {
  const list = (x) => (Array.isArray(x) ? x : []);
  const num = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
  const get = (path) => {
    const props = PropertiesService.getScriptProperties();
    const key = props.getProperty('BITVAVO_API_KEY');
    const secret = props.getProperty('BITVAVO_API_SECRET');
    if (!key || !secret) throw new Error('Set BITVAVO_API_KEY and BITVAVO_API_SECRET first in Project Settings -> Script Properties.');
    return bitvavoPrivateGet_(path, key, secret);
  };
  const status = (s) => ({
    completed: 'done', awaiting_processing: 'pending', awaiting_email_confirmation: 'Awaiting confirmation',
    awaiting_bank_transfer_processing: 'pending', processing: 'pending', pending: 'pending',
    canceled: 'cancelled', cancelled: 'cancelled', failed: 'failed',
  }[s] || s || '');

  return {
    name: 'Bitvavo',
    website: 'https://account.bitvavo.com/',

    balance: function () {
      const b = list(get('/v2/balance?symbol=BTC'));
      const btc = b.length ? num(b[0].available) + num(b[0].inOrder) : 0;
      let eur = null;
      try {
        const e = list(get('/v2/balance?symbol=EUR'));
        eur = e.length ? num(e[0].available) + num(e[0].inOrder) : 0;
      } catch (err) { Logger.log('Fetching the euro balance failed: ' + err); }
      return { btc: btc, eur: eur };
    },

    filledSells: function (sinceMs) {
      return list(get('/v2/orders?market=BTC-EUR&start=' + Math.max(0, Math.floor(sinceMs))))
        .filter(o => o.side === 'sell' && o.status === 'filled')
        .map(o => ({
          id: o.orderId,
          time: new Date(o.updated || o.created),
          btc: num(o.filledAmount),
          grossEur: num(o.filledAmountQuote),
          feeEur: num(o.feePaid),
          price: num(o.price),
        }));
    },

    openOrders: function () {
      return list(get('/v2/ordersOpen?market=BTC-EUR')).map(o => ({
        side: o.side === 'sell' ? 'sell' : 'buy',
        price: num(o.price),
        btc: num(o.amountRemaining || o.amount),
        partial: o.status === 'partiallyFilled',
      }));
    },

    // Main source: the full account history (also sales through the simple button in the app),
    // completed with older rows from the older endpoints (they go further back in time).
    transactions: function () {
      const history = bitvavoAccountHistory_(get);
      const rows = [];
      list(get('/v2/trades?market=BTC-EUR&limit=1000')).forEach(t => {
        const btc = num(t.amount), price = num(t.price);
        let fee = num(t.fee);
        if (t.feeCurrency && t.feeCurrency !== 'EUR') fee = fee * price;
        rows.push({ time: new Date(Number(t.timestamp)), type: t.side === 'sell' ? 'sell' : 'buy', btc: btc, price: price,
          eur: btc * price, fee: fee, status: t.settled === false ? 'pending' : 'done', ref: t.orderId || t.id || '' });
      });
      list(get('/v2/depositHistory?limit=500')).forEach(d => {
        const time = new Date(Number(d.timestamp));
        if (d.symbol === 'EUR') rows.push({ time: time, type: 'eur-deposit', eur: num(d.amount), fee: num(d.fee), status: status(d.status), ref: d.paymentId || d.txId || '' });
        else if (d.symbol === 'BTC') rows.push({ time: time, type: 'btc-received', btc: num(d.amount), status: status(d.status), ref: d.txId || '' });
      });
      list(get('/v2/withdrawalHistory?limit=500')).forEach(w => {
        const time = new Date(Number(w.timestamp));
        if (w.symbol === 'EUR') rows.push({ time: time, type: 'eur-withdrawal', eur: num(w.amount), fee: num(w.fee), status: status(w.status), ref: w.txId || '' });
        else if (w.symbol === 'BTC') rows.push({ time: time, type: 'btc-sent', btc: num(w.amount), status: status(w.status), ref: w.txId || '' });
      });
      if (history && history.length) {
        const oldest = Math.min.apply(null, history.map(x => x.time.getTime()));
        return { rows: history.concat(rows.filter(x => x.time.getTime() < oldest - 60000)), complete: true };
      }
      return { rows: rows, complete: !!history };
    },

    euroWithdrawals: function (sinceMs) {
      return list(get('/v2/withdrawalHistory?symbol=EUR&limit=500'))
        .filter(w => Number(w.timestamp) > sinceMs && !/cancel|fail/i.test(String(w.status || '')))
        .reduce((t, w) => t + num(w.amount), 0);
    },
  };
}

// Full Bitvavo account history (/v2/account/history). Also contains buys and sells through the simple
// buy/sell button in the app, which are not in the list of trade orders. null = failed.
function bitvavoAccountHistory_(get) {
  try {
    const items = [];
    for (let page = 1; page <= 20; page++) {
      const r = get('/v2/account/history?maxItems=100&page=' + page);
      if (!r || !Array.isArray(r.items)) return null;
      items.push.apply(items, r.items);
      if (!r.totalPages || page >= r.totalPages) break;
    }
    const num = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
    const rows = [];
    items.forEach(t => {
      const time = new Date(t.executedAt);
      if (isNaN(time)) return;
      const fee = t.feesCurrency === 'EUR' ? num(t.feesAmount) : 0;
      const ref = t.transactionId || '';
      if (t.type === 'sell' && t.sentCurrency === 'BTC') {
        rows.push({ time: time, type: 'sell', btc: num(t.sentAmount), price: num(t.priceAmount), eur: num(t.receivedAmount), fee: fee, ref: ref });
      } else if (t.type === 'buy' && t.receivedCurrency === 'BTC') {
        rows.push({ time: time, type: 'buy', btc: num(t.receivedAmount), price: num(t.priceAmount), eur: num(t.sentAmount), fee: fee, ref: ref });
      } else if (t.type === 'deposit' && t.receivedCurrency === 'EUR') {
        rows.push({ time: time, type: 'eur-deposit', eur: num(t.receivedAmount), fee: fee, ref: ref });
      } else if (t.type === 'deposit' && t.receivedCurrency === 'BTC') {
        rows.push({ time: time, type: 'btc-received', btc: num(t.receivedAmount), ref: ref });
      } else if (t.type === 'withdrawal' && t.sentCurrency === 'EUR') {
        rows.push({ time: time, type: 'eur-withdrawal', eur: num(t.sentAmount), fee: fee, ref: ref });
      } else if (t.type === 'withdrawal' && t.sentCurrency === 'BTC') {
        rows.push({ time: time, type: 'btc-sent', btc: num(t.sentAmount), ref: ref });
      }
      // other types (such as staking rewards in other coins) are skipped
    });
    return rows;
  } catch (e) {
    Logger.log('Reading the account history failed: ' + e);
    return null;
  }
}

/** Signed GET request to the Bitvavo API (v2: HMAC-SHA256 over timestamp + method + path). */
function bitvavoPrivateGet_(path, apiKey, apiSecret) {
  const timestamp = Date.now().toString();
  const payload = timestamp + 'GET' + path;

  const rawSig = Utilities.computeHmacSha256Signature(payload, apiSecret);
  const signature = rawSig.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');

  const options = {
    method: 'get',
    headers: {
      'Bitvavo-Access-Key': apiKey,
      'Bitvavo-Access-Signature': signature,
      'Bitvavo-Access-Timestamp': timestamp,
      'Bitvavo-Access-Window': '10000'
    },
    muteHttpExceptions: true
  };

  const response = UrlFetchApp.fetch('https://api.bitvavo.com' + path, options);
  const code = response.getResponseCode();
  const body = response.getContentText();

  if (code !== 200) {
    throw new Error('Bitvavo API error (' + code + '): ' + body);
  }
  return JSON.parse(body);
}
