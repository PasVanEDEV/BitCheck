/**
 * Aanbieder: Handmatig. AANBIEDER = handmatig.
 * Voor elke beurs of wallet, ook zonder API. Geen sleutel nodig.
 *
 * Scripteigenschappen:
 *   HANDMATIG_BTC      aantal BTC op de beurs (zelf bijwerken na een aan- of verkoop), bijv. 0.25
 *   HANDMATIG_EUR      euro's die nog op de beurs staan (optioneel, standaard 0)
 *   HANDMATIG_NAAM     naam van uw beurs voor teksten en mails (optioneel), bijv. Kraken
 *   HANDMATIG_WEBSITE  adres voor de knop op de website (optioneel), bijv. https://www.kraken.com
 *
 * Tabblad Transacties wordt niet overschreven: daar kunt u zelf regels invullen.
 * Kolom B (Soort) precies zo: "Aankoop", "Verkoop" of "Euro opgenomen (… → bank)".
 * Euro-opnames tellen mee als "al opgenomen" en zakgeld; aankopen en verkopen worden stippen in de grafiek.
 */
function aanbieder_handmatig_() {
  const getal = (naam, standaard) => {
    const ruw = String(instelling_(naam, standaard)).replace(',', '.').trim();
    const n = Number(ruw);
    if (!isFinite(n) || n < 0) throw new Error('Scripteigenschap ' + naam + ' is geen geldig getal: gebruik bijv. 0.25');
    return n;
  };
  return {
    naam: String(instelling_('HANDMATIG_NAAM', 'uw beurs')),
    website: String(instelling_('HANDMATIG_WEBSITE', '')),

    saldo: function () {
      return { btc: getal('HANDMATIG_BTC', '0'), eur: getal('HANDMATIG_EUR', '0') };
    },

    transacties: function () { return null; },

    // Euro-opnames uit wat u zelf in tabblad Transacties hebt gezet.
    euroOpnames: function (vanafMs) {
      const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Transacties');
      if (!sh || sh.getLastRow() < 2) return 0;
      return sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues()
        .filter(r => r[0] instanceof Date && r[0].getTime() > vanafMs && String(r[1]).indexOf('Euro opgenomen') === 0
          && ['Geannuleerd', 'Mislukt'].indexOf(String(r[7])) < 0)
        .reduce((t, r) => t + (Math.abs(Number(r[4])) || 0), 0);
    },
  };
}
