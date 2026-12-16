/**
 * Exchange: Manual. EXCHANGE = manual.
 * For any exchange or wallet, even without an API. No key needed.
 *
 * Script Properties:
 *   MANUAL_BTC      BTC on the exchange (update it yourself after buying or selling), e.g. 0.25
 *   MANUAL_EUR      euros still on the exchange (optional, default 0)
 *   MANUAL_NAME     name of your exchange for texts and e-mails (optional), e.g. Kraken
 *   MANUAL_WEBSITE  link for the button on the website (optional), e.g. https://www.kraken.com
 *
 * The Transactions tab is not overwritten: you can add rows there yourself.
 * Column B (Type) exactly like this: "Buy", "Sell" or "EUR withdrawn (… → bank)".
 * Euro withdrawals count as "already withdrawn" and pocket money; buys and sells become dots in the chart.
 */
function exchange_manual_() {
  const number = (name, fallback) => {
    const raw = String(instelling_(name, fallback)).replace(',', '.').trim();
    const n = Number(raw);
    if (!isFinite(n) || n < 0) throw new Error('Script Property ' + name + ' is not a valid number: use e.g. 0.25');
    return n;
  };
  return {
    name: String(instelling_('MANUAL_NAME', 'your exchange')),
    website: String(instelling_('MANUAL_WEBSITE', '')),

    balance: function () {
      return { btc: number('MANUAL_BTC', '0'), eur: number('MANUAL_EUR', '0') };
    },

    transactions: function () { return null; },

    // Euro withdrawals from the rows you added yourself in the Transactions tab.
    euroWithdrawals: function (sinceMs) {
      const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Transactions');
      if (!sh || sh.getLastRow() < 2) return 0;
      return sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues()
        .filter(r => r[0] instanceof Date && r[0].getTime() > sinceMs && String(r[1]).indexOf('EUR withdrawn') === 0
          && ['Cancelled', 'Failed'].indexOf(String(r[7])) < 0)
        .reduce((t, r) => t + (Math.abs(Number(r[4])) || 0), 0);
    },
  };
}
