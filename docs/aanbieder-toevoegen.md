# Een eigen beurs (aanbieder) aansluiten

BitCheck praat nooit rechtstreeks met een beurs. Alles over **uw rekening** (saldo, orders, transacties,
opnames) loopt via een klein bestand: een *aanbieder*. Wilt u BitCheck gebruiken met Kraken, Coinbase,
Binance of een andere beurs, dan schrijft u alleen zo'n bestand. De rest van BitCheck (website, mails,
zakgeld-seintje, grafieken) werkt daarna vanzelf.

*English: to support another exchange, copy `apps-script/sjabloon/aanbieder-sjabloon.gs` to
`apps-script/aanbieder-<name>.gs`, rename the function to `aanbieder_<name>_`, implement the methods below,
set script property `AANBIEDER=<name>` and run menu BitCheck → "Aanbieder testen".*

## Wat er al is

| `AANBIEDER` | Wat | Sleutel nodig |
|---|---|---|
| `bitvavo` (standaard) | Alles automatisch: saldo, orders, transacties, opnames | Ja, alleen "Bekijken" |
| `handmatig` | Elke beurs of wallet: u vult zelf het aantal BTC in | Nee |
| uw eigen | Zie hieronder | Die van uw beurs, alleen leesrechten |

De **koers** en de **grafieken** komen altijd van de openbare marktdata van Bitvavo (geen account nodig).
Daar hoeft u dus niets voor te bouwen. De **Nachtladder** (automatisch verkopen) werkt alleen met Bitvavo.

## In 5 stappen

1. **Kopieer het sjabloon**
   `apps-script/sjabloon/aanbieder-sjabloon.gs` → `apps-script/aanbieder-kraken.gs`
   (de naam na `aanbieder-`: alleen kleine letters en cijfers).
2. **Hernoem de functie** naar `aanbieder_kraken_` (zelfde naam als in de bestandsnaam).
3. **Vul de methodes in** met de API van uw beurs (zie het contract hieronder). Begin met `saldo()`:
   dat is genoeg om BitCheck te laten werken.
4. **Zet de Scripteigenschappen**: `AANBIEDER` = `kraken` en uw eigen sleutels, bijvoorbeeld
   `KRAKEN_API_KEY` en `KRAKEN_API_SECRET`. Lees ze in de code uit met
   `PropertiesService.getScriptProperties().getProperty('KRAKEN_API_KEY')`.
5. **Test**: menu **BitCheck → Aanbieder testen**. U ziet wat er is opgehaald en of het in het goede formaat is.
   Dit plaatst en annuleert niets. Klopt alles, kies dan **Nu verversen**.

Gebruikt u clasp of de GitHub-workflow? Bestanden `aanbieder-*.gs` gaan vanzelf mee (zie `.claspignore`).
Plakt u met de hand in de online editor: maak daar een nieuw scriptbestand `aanbieder-kraken`.

## Het contract

Alleen `naam` en `saldo()` zijn verplicht. Laat een methode weg als uw beurs het niet kan; BitCheck vult
dan een lege standaard in (geen orders, transacties niet aanraken, opnames 0).

| Onderdeel | Geeft terug | Waarvoor |
|---|---|---|
| `naam` | `'Kraken'` | Teksten, mails en de website |
| `website` | `'https://www.kraken.com'` of `''` | Knop "Naar Kraken" op de website (alleen `https://`) |
| `saldo()` | `{ btc: 0.25, eur: 12.5 }` | **Verplicht.** `btc` = alle BTC op de beurs (beschikbaar + in orders). `eur` = euro-saldo, `null` als onbekend. Gooi een fout als het BTC-saldo niet lukt. |
| `afgerondeVerkopen(vanafMs)` | `[{ id, tijd: Date, btc, brutoEur, kostenEur, prijs? }]` | Tabblad Afgehandelde Orders en de verkoopmail |
| `openOrders()` | `[{ kant: 'koop' \| 'verkoop', prijs, btc, deels }]` | Tabblad Openstaande Orders |
| `transacties()` | `null` of `{ rijen: [Transactie], compleet }` | Tabblad Transacties, zakgeld, stippen in de grafiek |
| `euroOpnames(vanafMs)` | `350.00` | "Al opgenomen": euro's naar de bank (zonder geannuleerde) |

**Transactie** = `{ tijd: Date, soort, btc?, koers?, eur?, kosten?, status?, ref? }`

- `soort`: `aankoop`, `verkoop`, `euro-storting`, `euro-opname`, `btc-ontvangen` of `btc-verzonden`.
- `btc`, `eur` en `kosten` altijd **positief**; BitCheck zet zelf het plus- of minteken.
- `status`: `afgerond`, `bezig`, `geannuleerd` of `mislukt` (standaard `afgerond`).
- `ref`: uniek kenmerk. Verplicht bij verkopen: zo wordt elke verkoop maar één keer gemaild.
- `compleet: true` betekent dat **alle** verkopen erin staan; dan gaan de verkoopmails via deze lijst
  in plaats van via `afgerondeVerkopen()`.

Bedragen zijn **getallen in euro** (geen tekst), aantallen in **BTC** (niet in satoshi), tijden als **`Date`**.
Gebruikt uw beurs een andere naam voor Bitcoin (Kraken: `XBT`), zet dat dan in uw aanbieder om.

## Regels

- **Alleen leesrechten.** BitCheck hoeft nooit te handelen of geld op te nemen. Maak de sleutel zo.
- **Geen sleutels in de code**, alleen in de Scripteigenschappen. Log nooit een sleutel of handtekening.
- **Fouten mogen**: gooi een `Error` met een duidelijke tekst. Een korte storing is geen probleem;
  BitCheck mailt pas na 30 minuten storing.
- Apps Script mag ongeveer 20.000 verzoeken per dag doen. BitCheck vraagt `saldo()` elke minuut en de rest
  hooguit elke 5 minuten. Houd het aantal verzoeken per methode klein (liefst 1 of 2).
- Gebruik `UrlFetchApp.fetch(url, { muteHttpExceptions: true })` en controleer zelf `getResponseCode()`.

## Testen zonder echte beurs

`tests/aanbieders.test.mjs` laat zien hoe u een aanbieder test met nagemaakte antwoorden
(`UrlFetchApp` nabootsen in een `vm`). Voeg voor uw aanbieder een vergelijkbare test toe, met
**verzonnen** bedragen, en draai:

```bash
node --test tests/*.test.mjs
```

De test controleert ook dat elk bestand `aanbieder-<naam>.gs` een functie `aanbieder_<naam>_()` heeft.

## Delen met anderen

Werkt uw aanbieder? Stuur hem in als pull request, met:

- het bestand `apps-script/aanbieder-<naam>.gs`;
- een test met verzonnen antwoorden in `tests/`;
- in de beschrijving: welke API-rechten nodig zijn en dat u hem met een **echt account** hebt geprobeerd
  (menu **Aanbieder testen** gaf ✅).
