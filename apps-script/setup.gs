/**
 * First setup: prepares an empty Google Sheet for BitCheck.
 * Menu BitCheck → "Prepare sheet (first time)". Existing tabs are not overwritten.
 * Then: fill in the investment (Overview!B3) and start date (B2) and set the Script Properties (README).
 */
const TABBLADEN_ = {
  'History': ['Date', 'Price', 'Total value', 'Profit EUR', 'Profit %'],
  'Open Orders': ['Type', 'Limit price', 'BTC amount', 'Value EUR', 'Distance %', 'Status'],
  'Filled Orders': ['Date', 'Type', 'Price', 'BTC', 'Gross', 'Fee', 'Net', 'Order ID'],
  'Transactions': ['Date & time', 'Type', 'Bitcoin (+ in / − out)', 'Price (EUR)', 'Amount (EUR)', 'Fee (EUR)', 'Net (+ received / − paid)', 'Status', 'Reference'],
  'Year Overview': ['Date', 'BTC price', 'Hardware wallet', 'Exchange', 'Total', 'BTC value', 'Withdrawn', 'Total value', 'Note'],
  'Release notes': ['Version', 'Date', 'Part', 'Description'],
};

/** First rows of the Release notes tab (newest first); the same as CHANGELOG.md. */
const RELEASE_NOTES_ = [
  ['v1.1', '16-12-2026', 'Language', 'Everything is now in English: website, e-mails, sheet menu and tabs, and settings.'],
  ['v1.1', '16-12-2026', 'Settings', 'Script Properties have English names, e.g. EXCHANGE, MANUAL_BTC and HARDWARE_WALLET_BTC (see README).'],
  ['v1.0', '16-12-2026', 'First release', 'Dashboard, e-mails, any exchange through an adapter, device linking with a code and the optional Night Ladder.'],
];

function maakSheetKlaar() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const gemaakt = [];

  let ov = ss.getSheetByName('Overview');
  if (!ov) {
    ov = ss.getSheets().length === 1 && ss.getSheets()[0].getLastRow() === 0 ? ss.getSheets()[0].setName('Overview') : ss.insertSheet('Overview', 0);
    const rijen = [
      ['Item', 'Value'],
      ['Start date (dd-mm-yyyy)', ''],
      ['Investment (EUR)', ''],
      ['BTC price (EUR)', ''],
      ['BTC amount', ''],
      ['BTC value (EUR)', '=B4*B5'],
      ['Withdrawn (EUR)', ''],
      ['Total value (EUR)', '=B6+B7'],
      ['Profit (EUR)', '=B8-B3'],
      ['Profit (%)', '=IF(B3>0,B9/B3,0)'],
      ['', ''], ['', ''],
      ['RSI (14 days)', ''],
      ['200-day average', ''],
      ['Highest price', ''],
      ['', ''],
      ['Signal', ''],
      ['Last updated', ''],
      ['Version', 'v1.1'],
    ];
    ov.getRange(1, 1, rijen.length, 2).setValues(rijen);
    ov.getRange('B10').setNumberFormat('0.00%');
    ov.getRange('A1:B1').setFontWeight('bold');
    gemaakt.push('Overview');
  }
  Object.keys(TABBLADEN_).forEach(function (naam) {
    if (ss.getSheetByName(naam)) return;
    const sh = ss.insertSheet(naam);
    const kop = TABBLADEN_[naam];
    sh.getRange(1, 1, 1, kop.length).setValues([kop]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (naam === 'Release notes') {
      sh.getRange('B:B').setNumberFormat('@'); // date as text, otherwise the sheet turns it into a number
      sh.getRange(2, 1, RELEASE_NOTES_.length, 4).setValues(RELEASE_NOTES_);
    }
    gemaakt.push(naam);
  });
  if (typeof maakDashboardToken === 'function') maakDashboardToken();

  const msg = (gemaakt.length ? 'Created: ' + gemaakt.join(', ') + '.' : 'All tabs already existed; nothing was changed.') +
    '\n\nNext steps (see README):\n1. In Overview fill in B2 (start date, dd-mm-yyyy) and B3 (investment in euros).\n' +
    '2. Set the Script Properties (Project Settings → Script Properties): EXCHANGE (bitvavo, manual or your own) ' +
    'and the keys for your exchange, e.g. BITVAVO_API_KEY and BITVAVO_API_SECRET (a key with read-only rights).\n' +
    '3. Choose menu BitCheck → Test exchange. If everything is right, choose Refresh now and create a trigger "syncBitvavo" that runs every minute.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* not started from the sheet */ }
}
