/**
 * ===========================================================================
 * Exchange layer
 * ===========================================================================
 * BitCheck never talks to an exchange directly; it asks everything through an exchange object.
 * Which exchange: Script Property EXCHANGE (default "bitvavo").
 *
 * Adding your own exchange (see docs/adding-an-exchange.md):
 *   1. Copy apps-script/template/exchange-template.gs to apps-script/exchange-<name>.gs.
 *   2. Rename the function to exchange_<name>_ (lowercase letters/digits) and implement the methods.
 *   3. Set EXCHANGE = <name> and choose menu BitCheck → "Test exchange".
 *
 * The contract (what every exchange returns). Only name and balance() are required.
 *
 *   name                    text, e.g. "Kraken" (shown in e-mails and on the website)
 *   website                 link for the "Go to <name>" button on the website ('' = no button, https only)
 *   balance()               { btc: number, eur: number or null }
 *                           btc = all BTC on the exchange (available + in open orders). Throw if this fails.
 *                           eur = euro balance on the exchange, null if unknown.
 *   filledSells(sinceMs)    [{ id, time: Date, btc, grossEur, feeEur, price? }] filled sell orders
 *   openOrders()            [{ side: 'buy' | 'sell', price, btc, partial: true/false }] (BTC-EUR)
 *   transactions()          null (= leave the Transactions tab alone, e.g. maintained by hand)
 *                           or { rows: [Transaction], complete: true/false }
 *                           complete = all sells are included (sale e-mails then use this list).
 *   euroWithdrawals(sinceMs) total euros withdrawn to the bank after sinceMs (excluding cancelled)
 *
 *   Transaction = { time: Date, type, btc?, price?, eur?, fee?, status?, ref? }
 *     type:   'buy' | 'sell' | 'eur-deposit' | 'eur-withdrawal' | 'btc-received' | 'btc-sent'
 *     btc, eur, fee: always positive (BitCheck adds the sign). Amounts in euros.
 *     status: 'done' | 'pending' | 'cancelled' | 'failed' (or a short text of your own)
 *     ref:    unique ID (order or transaction ID); needed so each sale is e-mailed only once.
 *
 * The price and charts do not come from the exchange but from Bitvavo's public market data
 * (no account or key needed), both on the website and in the script.
 */

/** Returns the chosen exchange, with defaults filled in for whatever is missing. */
function exchange_() {
  const code = String(instelling_('EXCHANGE', 'bitvavo')).trim().toLowerCase();
  if (!/^[a-z0-9]+$/.test(code)) throw new Error('Script Property EXCHANGE is invalid: use lowercase letters and digits only, e.g. bitvavo.');
  const make = globalThis['exchange_' + code + '_'];
  if (typeof make !== 'function') {
    throw new Error('Exchange "' + code + '" does not exist. Create a function exchange_' + code + '_() (see docs/adding-an-exchange.md).');
  }
  return completeExchange_(make(), code);
}

/** Fills in missing parts, so the rest of BitCheck can always rely on them. */
function completeExchange_(x, code) {
  if (!x || typeof x.balance !== 'function') throw new Error('Exchange "' + code + '" has no balance() function.');
  return {
    code: code,
    name: String(x.name || code),
    website: /^https:\/\//.test(String(x.website || '')) ? String(x.website) : '',
    balance: function () { return x.balance(); },
    filledSells: function (sinceMs) { return typeof x.filledSells === 'function' ? (x.filledSells(sinceMs) || []) : []; },
    openOrders: function () { return typeof x.openOrders === 'function' ? (x.openOrders() || []) : []; },
    transactions: function () { return typeof x.transactions === 'function' ? x.transactions() : null; },
    euroWithdrawals: function (sinceMs) { return typeof x.euroWithdrawals === 'function' ? (Number(x.euroWithdrawals(sinceMs)) || 0) : 0; },
  };
}

/** Name of the exchange for texts; if that fails, a generic name. */
function exchangeName_() {
  try { return exchange_().name; } catch (e) { return 'the exchange'; }
}

const TRANSACTION_TYPES_ = ['buy', 'sell', 'eur-deposit', 'eur-withdrawal', 'btc-received', 'btc-sent'];

/** One transaction from the exchange → one row for the Transactions tab (9 columns). */
function transactionRow_(t, name) {
  const g = (x) => { const n = parseFloat(x); return isFinite(n) ? Math.abs(n) : 0; };
  const empty = (x) => (x === undefined || x === null || x === '' ? '' : g(x));
  const statusText = { done: 'Done', pending: 'Pending', cancelled: 'Cancelled', failed: 'Failed' };
  const status = statusText[t.status] || (t.status ? String(t.status) : 'Done');
  const ref = t.ref === undefined || t.ref === null ? '' : String(t.ref);
  const btc = g(t.btc), eur = g(t.eur), fee = g(t.fee), price = empty(t.price);
  switch (t.type) {
    case 'buy': return [t.time, 'Buy', btc, price, eur, fee, -(eur + fee), status, ref];
    case 'sell': return [t.time, 'Sell', -btc, price, eur, fee, eur - fee, status, ref];
    case 'eur-deposit': return [t.time, 'EUR deposited (bank → ' + name + ')', '', '', eur, fee, '', status, ref];
    case 'eur-withdrawal': return [t.time, 'EUR withdrawn (' + name + ' → bank)', '', '', eur, fee, '', status, ref];
    case 'btc-received': return [t.time, 'Bitcoin received on ' + name, btc, '', '', '', '', status, ref];
    case 'btc-sent': return [t.time, 'Bitcoin sent (e.g. to hardware wallet)', -btc, '', '', '', '', status, ref];
    default: return null;
  }
}

/**
 * Checks what an exchange returns. Gives a list of problems (empty = fine) and a summary.
 * Read-only: places and cancels nothing.
 */
function checkExchangeOutput_(x) {
  const errors = [];
  const lines = [];
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const isDate = (v) => v instanceof Date && !isNaN(v.getTime());
  const attempt = (what, f) => { try { return f(); } catch (e) { errors.push(what + ' threw an error: ' + (e && e.message || e)); return undefined; } };

  if (!x.name) errors.push('name is missing');
  const b = attempt('balance()', () => x.balance());
  if (b !== undefined) {
    if (!b || !isNum(b.btc) || b.btc < 0) errors.push('balance().btc must be a number ≥ 0');
    if (b && b.eur !== null && !(isNum(b.eur) && b.eur >= 0)) errors.push('balance().eur must be a number ≥ 0 or null');
    if (b) lines.push('Balance: ' + b.btc + ' BTC, ' + (b.eur === null ? 'euros unknown' : '€ ' + b.eur));
  }
  const since = Date.now() - 365 * 86400000;
  const fs = attempt('filledSells()', () => x.filledSells(since));
  if (fs !== undefined) {
    if (!Array.isArray(fs)) errors.push('filledSells() must return a list');
    else {
      fs.forEach((s, i) => {
        if (!s || !s.id || !isDate(s.time) || !isNum(s.btc) || !isNum(s.grossEur) || !isNum(s.feeEur)) {
          errors.push('filledSells()[' + i + '] is missing id, time (Date), btc, grossEur or feeEur');
        }
      });
      lines.push('Filled sell orders (last year): ' + fs.length);
    }
  }
  const oo = attempt('openOrders()', () => x.openOrders());
  if (oo !== undefined) {
    if (!Array.isArray(oo)) errors.push('openOrders() must return a list');
    else {
      oo.forEach((o, i) => {
        if (!o || ['buy', 'sell'].indexOf(o.side) < 0 || !isNum(o.price) || !isNum(o.btc)) {
          errors.push('openOrders()[' + i + '] is missing side (buy/sell), price or btc');
        }
      });
      lines.push('Open orders: ' + oo.length);
    }
  }
  const tx = attempt('transactions()', () => x.transactions());
  if (tx === null) lines.push('Transactions: not connected (the Transactions tab is left as it is)');
  else if (tx !== undefined) {
    if (!tx || !Array.isArray(tx.rows)) errors.push('transactions() must return null or { rows: [...], complete }');
    else {
      tx.rows.forEach((t, i) => {
        if (!t || !isDate(t.time)) errors.push('transactions().rows[' + i + '].time must be a Date');
        else if (TRANSACTION_TYPES_.indexOf(t.type) < 0) errors.push('transactions().rows[' + i + '].type unknown: ' + t.type);
        else if (t.type === 'sell' && !t.ref) errors.push('transactions().rows[' + i + '] (sell) is missing ref');
      });
      lines.push('Transactions: ' + tx.rows.length + (tx.complete ? ' (complete)' : ''));
    }
  }
  const w = attempt('euroWithdrawals()', () => x.euroWithdrawals(0));
  if (w !== undefined) {
    if (!isNum(w) || w < 0) errors.push('euroWithdrawals() must return a number ≥ 0');
    else lines.push('Euro withdrawals to the bank (total): € ' + w);
  }
  return { errors: errors.slice(0, 30), lines: lines };
}

/** Menu BitCheck → Test exchange: fetches everything once and reports whether it is right. Changes nothing. */
function testExchange() {
  let text;
  try {
    const x = exchange_();
    const r = checkExchangeOutput_(x);
    text = 'Exchange: ' + x.name + ' (' + x.code + ')\n\n' + r.lines.join('\n') + '\n\n' +
      (r.errors.length ? '⚠️ Problems:\n- ' + r.errors.join('\n- ') : '✅ All good.');
  } catch (e) {
    text = '⚠️ ' + (e && e.message || e);
  }
  Logger.log(text);
  try { SpreadsheetApp.getUi().alert(text); } catch (e) { /* started from the editor */ }
}
