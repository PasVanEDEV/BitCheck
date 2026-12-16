/**
 * Eerste installatie: zet een lege Google Sheet klaar voor BitCheck.
 * Menu BitCheck → "Sheet klaarmaken (eerste keer)". Bestaande tabbladen worden niet overschreven.
 * Daarna: inleg (Overzicht!B3) en startdatum (B2) invullen en de Scripteigenschappen zetten (README).
 */
const TABBLADEN_ = {
  'Historie': ['Datum', 'Koers', 'Totale waarde', 'Winst EUR', 'Winst %'],
  'Openstaande Orders': ['Type', 'Limietprijs', 'Aantal BTC', 'Waarde EUR', 'Afstand %', 'Status'],
  'Afgehandelde Orders': ['Datum', 'Type', 'Koers', 'BTC', 'Bruto', 'Fee', 'Netto', 'Order ID'],
  'Transacties': ['Datum & tijd', 'Soort', 'Bitcoin (+ erbij / − eraf)', 'Koers (EUR)', 'Bedrag (EUR)', 'Kosten (EUR)', 'Netto (+ ontvangen / − betaald)', 'Status', 'Referentie'],
  'Jaaroverzicht / Box 3': ['Peildatum', 'BTC-koers', 'Trezor', 'Beurs', 'Totaal', 'Waarde BTC', 'Opgenomen', 'Totale waarde', 'Toelichting'],
  'Release notes': ['Versie', 'Datum', 'Onderdeel', 'Beschrijving'],
};

function maakSheetKlaar() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const gemaakt = [];

  let ov = ss.getSheetByName('Overzicht');
  if (!ov) {
    ov = ss.getSheets().length === 1 && ss.getSheets()[0].getLastRow() === 0 ? ss.getSheets()[0].setName('Overzicht') : ss.insertSheet('Overzicht', 0);
    const rijen = [
      ['Onderdeel', 'Waarde'],
      ['Startdatum', ''],
      ['Inleg (EUR)', ''],
      ['Koers BTC (EUR)', ''],
      ['Aantal BTC', ''],
      ['Waarde BTC (EUR)', '=B4*B5'],
      ['Opgenomen (EUR)', ''],
      ['Totale waarde (EUR)', '=B6+B7'],
      ['Winst (EUR)', '=B8-B3'],
      ['Winst (%)', '=IF(B3>0,B9/B3,0)'],
      ['', ''], ['', ''],
      ['RSI (14 dagen)', ''],
      ['Gemiddelde 200 dagen', ''],
      ['Hoogste koers', ''],
      ['', ''],
      ['Signaal', ''],
      ['Laatst bijgewerkt', ''],
      ['Versie', 'v1.0'],
    ];
    ov.getRange(1, 1, rijen.length, 2).setValues(rijen);
    ov.getRange('B10').setNumberFormat('0.00%');
    ov.getRange('A1:B1').setFontWeight('bold');
    gemaakt.push('Overzicht');
  }
  Object.keys(TABBLADEN_).forEach(function (naam) {
    if (ss.getSheetByName(naam)) return;
    const sh = ss.insertSheet(naam);
    const kop = TABBLADEN_[naam];
    sh.getRange(1, 1, 1, kop.length).setValues([kop]).setFontWeight('bold');
    sh.setFrozenRows(1);
    gemaakt.push(naam);
  });
  if (typeof maakDashboardToken === 'function') maakDashboardToken();

  const msg = (gemaakt.length ? 'Aangemaakt: ' + gemaakt.join(', ') + '.' : 'Alle tabbladen bestonden al; er is niets veranderd.') +
    '\n\nVolgende stappen (zie README):\n1. Vul in Overzicht B2 (startdatum) en B3 (inleg in euro) in.\n' +
    '2. Zet de Scripteigenschappen (Projectinstellingen → Scripteigenschappen): AANBIEDER (bitvavo, handmatig of uw eigen) ' +
    'en de sleutels van uw beurs, bijv. BITVAVO_API_KEY en BITVAVO_API_SECRET (sleutel met alleen leesrechten).\n' +
    '3. Kies menu BitCheck → Aanbieder testen. Klopt alles, kies dan Nu verversen en maak een trigger "syncBitvavo" die elke minuut draait.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* niet vanuit de sheet gestart */ }
}
