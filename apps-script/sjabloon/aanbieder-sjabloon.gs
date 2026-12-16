/**
 * SJABLOON voor een eigen aanbieder. Zie docs/aanbieder-toevoegen.md.
 *
 * 1. Kopieer dit bestand naar apps-script/aanbieder-mijnbeurs.gs (eigen naam: kleine letters/cijfers).
 * 2. Hernoem de functie hieronder naar aanbieder_mijnbeurs_ en vul de methodes in.
 * 3. Zet in de Scripteigenschappen AANBIEDER = mijnbeurs en uw eigen sleutels (bijv. MIJNBEURS_API_KEY).
 * 4. Menu BitCheck → "Aanbieder testen" laat zien of alles klopt. Dat verandert niets bij de beurs.
 *
 * Regels:
 * - Gebruik een sleutel met alleen LEESRECHTEN. BitCheck hoeft nooit te handelen of op te nemen.
 * - Zet sleutels nooit in de code: lees ze uit de Scripteigenschappen.
 * - Alleen naam en saldo() zijn verplicht. Laat een methode weg als uw beurs het niet kan.
 * - Bedragen in euro, aantallen in BTC, als getal (niet als tekst). Tijden als Date.
 * - Gooi een fout met een duidelijke tekst als iets niet lukt; BitCheck meldt een storing pas na 30 minuten.
 */
function aanbieder_sjabloon_() {
  const props = PropertiesService.getScriptProperties();
  const sleutel = () => {
    const key = props.getProperty('SJABLOON_API_KEY');
    const secret = props.getProperty('SJABLOON_API_SECRET');
    if (!key || !secret) throw new Error('Stel eerst SJABLOON_API_KEY en SJABLOON_API_SECRET in bij de Scripteigenschappen.');
    return { key: key, secret: secret };
  };

  // Voorbeeld van een ondertekend verzoek. Elke beurs ondertekent anders: lees hun API-documentatie.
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
    naam: 'Voorbeeldbeurs',                  // komt in mails en op de website
    website: 'https://www.voorbeeld-beurs.test', // knop "Naar Voorbeeldbeurs" ('' = geen knop)

    // VERPLICHT. Alle BTC op de beurs (beschikbaar + in open orders) en het euro-saldo (null = onbekend).
    saldo: function () {
      const r = get('/balance');                 // TODO: echt pad en echte velden van uw beurs
      return { btc: Number(r.BTC) || 0, eur: r.EUR === undefined ? null : Number(r.EUR) || 0 };
    },

    // Uitgevoerde VERKOOP-orders (BTC-EUR) sinds vanafMs.
    afgerondeVerkopen: function (vanafMs) {
      return []; // TODO, bijv.: get('/orders?status=closed&since=' + vanafMs).map(o => ({
      //   id: o.id, tijd: new Date(o.closedAt), btc: Number(o.volume), brutoEur: Number(o.cost), kostenEur: Number(o.fee), prijs: Number(o.price) }))
    },

    // Openstaande orders (BTC-EUR).
    openOrders: function () {
      return []; // TODO: [{ kant: 'koop' | 'verkoop', prijs: 50000, btc: 0.01, deels: false }]
    },

    // Alle transacties, of null om tabblad Transacties niet aan te raken.
    // soort: aankoop | verkoop | euro-storting | euro-opname | btc-ontvangen | btc-verzonden (bedragen positief)
    transacties: function () {
      return null; // TODO: { rijen: [{ tijd: new Date(...), soort: 'verkoop', btc: 0.01, koers: 60000, eur: 600, kosten: 1.5, status: 'afgerond', ref: 'abc123' }], compleet: true }
    },

    // Totaal in euro naar de bank opgenomen na vanafMs (zonder geannuleerde of mislukte).
    euroOpnames: function (vanafMs) {
      return 0; // TODO
    },
  };
}
