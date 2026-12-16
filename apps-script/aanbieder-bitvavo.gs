/**
 * Aanbieder: Bitvavo (https://docs.bitvavo.com). AANBIEDER = bitvavo (standaard).
 * Scripteigenschappen: BITVAVO_API_KEY en BITVAVO_API_SECRET (sleutel met alleen "Bekijken").
 * Contract: zie aanbieders.gs.
 */
function aanbieder_bitvavo_() {
  const lijst = (x) => (Array.isArray(x) ? x : []);
  const getal = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
  const get = (pad) => {
    const props = PropertiesService.getScriptProperties();
    const key = props.getProperty('BITVAVO_API_KEY');
    const secret = props.getProperty('BITVAVO_API_SECRET');
    if (!key || !secret) throw new Error('Stel eerst BITVAVO_API_KEY en BITVAVO_API_SECRET in bij Projectinstellingen -> Scripteigenschappen.');
    return bitvavoPrivateGet_(pad, key, secret);
  };
  const status = (s) => ({
    completed: 'afgerond', awaiting_processing: 'bezig', awaiting_email_confirmation: 'Wacht op bevestiging',
    awaiting_bank_transfer_processing: 'bezig', processing: 'bezig', pending: 'bezig',
    canceled: 'geannuleerd', cancelled: 'geannuleerd', failed: 'mislukt',
  }[s] || s || '');

  return {
    naam: 'Bitvavo',
    website: 'https://account.bitvavo.com/',

    saldo: function () {
      const b = lijst(get('/v2/balance?symbol=BTC'));
      const btc = b.length ? getal(b[0].available) + getal(b[0].inOrder) : 0;
      let eur = null;
      try {
        const e = lijst(get('/v2/balance?symbol=EUR'));
        eur = e.length ? getal(e[0].available) + getal(e[0].inOrder) : 0;
      } catch (err) { Logger.log('Euro-saldo ophalen mislukt: ' + err); }
      return { btc: btc, eur: eur };
    },

    afgerondeVerkopen: function (vanafMs) {
      return lijst(get('/v2/orders?market=BTC-EUR&start=' + Math.max(0, Math.floor(vanafMs))))
        .filter(o => o.side === 'sell' && o.status === 'filled')
        .map(o => ({
          id: o.orderId,
          tijd: new Date(o.updated || o.created),
          btc: getal(o.filledAmount),
          brutoEur: getal(o.filledAmountQuote),
          kostenEur: getal(o.feePaid),
          prijs: getal(o.price),
        }));
    },

    openOrders: function () {
      return lijst(get('/v2/ordersOpen?market=BTC-EUR')).map(o => ({
        kant: o.side === 'sell' ? 'verkoop' : 'koop',
        prijs: getal(o.price),
        btc: getal(o.amountRemaining || o.amount),
        deels: o.status === 'partiallyFilled',
      }));
    },

    // Nieuwe bron: volledige rekeninggeschiedenis (ook verkopen via de eenvoudige knop in de app),
    // aangevuld met oudere regels uit de oude bronnen (die gaan verder terug in de tijd).
    transacties: function () {
      const historie = bitvavoRekeninghistorie_(get);
      const rijen = [];
      lijst(get('/v2/trades?market=BTC-EUR&limit=1000')).forEach(t => {
        const btc = getal(t.amount), koers = getal(t.price);
        let kosten = getal(t.fee);
        if (t.feeCurrency && t.feeCurrency !== 'EUR') kosten = kosten * koers;
        rijen.push({ tijd: new Date(Number(t.timestamp)), soort: t.side === 'sell' ? 'verkoop' : 'aankoop', btc: btc, koers: koers,
          eur: btc * koers, kosten: kosten, status: t.settled === false ? 'bezig' : 'afgerond', ref: t.orderId || t.id || '' });
      });
      lijst(get('/v2/depositHistory?limit=500')).forEach(d => {
        const tijd = new Date(Number(d.timestamp));
        if (d.symbol === 'EUR') rijen.push({ tijd: tijd, soort: 'euro-storting', eur: getal(d.amount), kosten: getal(d.fee), status: status(d.status), ref: d.paymentId || d.txId || '' });
        else if (d.symbol === 'BTC') rijen.push({ tijd: tijd, soort: 'btc-ontvangen', btc: getal(d.amount), status: status(d.status), ref: d.txId || '' });
      });
      lijst(get('/v2/withdrawalHistory?limit=500')).forEach(w => {
        const tijd = new Date(Number(w.timestamp));
        if (w.symbol === 'EUR') rijen.push({ tijd: tijd, soort: 'euro-opname', eur: getal(w.amount), kosten: getal(w.fee), status: status(w.status), ref: w.txId || '' });
        else if (w.symbol === 'BTC') rijen.push({ tijd: tijd, soort: 'btc-verzonden', btc: getal(w.amount), status: status(w.status), ref: w.txId || '' });
      });
      if (historie && historie.length) {
        const oudste = Math.min.apply(null, historie.map(x => x.tijd.getTime()));
        return { rijen: historie.concat(rijen.filter(x => x.tijd.getTime() < oudste - 60000)), compleet: true };
      }
      return { rijen: rijen, compleet: !!historie };
    },

    euroOpnames: function (vanafMs) {
      return lijst(get('/v2/withdrawalHistory?symbol=EUR&limit=500'))
        .filter(w => Number(w.timestamp) > vanafMs && !/cancel|fail/i.test(String(w.status || '')))
        .reduce((t, w) => t + getal(w.amount), 0);
    },
  };
}

// Volledige rekeninggeschiedenis van Bitvavo (/v2/account/history). Bevat ook aankopen en verkopen via
// de eenvoudige koop/verkoop-knop in de app, die niet in de lijst met handelsopdrachten staan. null = mislukt.
function bitvavoRekeninghistorie_(get) {
  try {
    const items = [];
    for (let pagina = 1; pagina <= 20; pagina++) {
      const r = get('/v2/account/history?maxItems=100&page=' + pagina);
      if (!r || !Array.isArray(r.items)) return null;
      items.push.apply(items, r.items);
      if (!r.totalPages || pagina >= r.totalPages) break;
    }
    const getal = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
    const rijen = [];
    items.forEach(t => {
      const tijd = new Date(t.executedAt);
      if (isNaN(tijd)) return;
      const kosten = t.feesCurrency === 'EUR' ? getal(t.feesAmount) : 0;
      const ref = t.transactionId || '';
      if (t.type === 'sell' && t.sentCurrency === 'BTC') {
        rijen.push({ tijd: tijd, soort: 'verkoop', btc: getal(t.sentAmount), koers: getal(t.priceAmount), eur: getal(t.receivedAmount), kosten: kosten, ref: ref });
      } else if (t.type === 'buy' && t.receivedCurrency === 'BTC') {
        rijen.push({ tijd: tijd, soort: 'aankoop', btc: getal(t.receivedAmount), koers: getal(t.priceAmount), eur: getal(t.sentAmount), kosten: kosten, ref: ref });
      } else if (t.type === 'deposit' && t.receivedCurrency === 'EUR') {
        rijen.push({ tijd: tijd, soort: 'euro-storting', eur: getal(t.receivedAmount), kosten: kosten, ref: ref });
      } else if (t.type === 'deposit' && t.receivedCurrency === 'BTC') {
        rijen.push({ tijd: tijd, soort: 'btc-ontvangen', btc: getal(t.receivedAmount), ref: ref });
      } else if (t.type === 'withdrawal' && t.sentCurrency === 'EUR') {
        rijen.push({ tijd: tijd, soort: 'euro-opname', eur: getal(t.sentAmount), kosten: kosten, ref: ref });
      } else if (t.type === 'withdrawal' && t.sentCurrency === 'BTC') {
        rijen.push({ tijd: tijd, soort: 'btc-verzonden', btc: getal(t.sentAmount), ref: ref });
      }
      // overige soorten (zoals staking-beloningen in andere munten) worden overgeslagen
    });
    return rijen;
  } catch (e) {
    Logger.log('Rekeninggeschiedenis lezen mislukt: ' + e);
    return null;
  }
}

/** Ondertekend GET-verzoek aan de Bitvavo-API (v2: HMAC-SHA256 over timestamp + methode + pad). */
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
    throw new Error('Bitvavo API fout (' + code + '): ' + body);
  }
  return JSON.parse(body);
}
