# Meedoen aan BitCheck

Fijn dat u wilt helpen! Een paar afspraken houden het dashboard veilig en duidelijk.

## Uitgangspunten

- **Duidelijkheid voor iedereen**: grote tekst, gewone woorden ("in de plus", "zakgeld"), geen jargon, u-vorm.
- **Geen geheimen of persoonlijke gegevens** in code, tests of commits. Persoonlijke waarden lezen via
  Scripteigenschappen (`instelling_()` in `Code.gs`). Gebruik in tests verzonnen bedragen.
- **Geen koop- of verkoopadvies** in teksten of mails. Alleen melden wat er is.
- Nieuwe code die zelf handelt: standaard uit (`DRY_RUN`), met tests die bewijzen dat een proefrun niets verstuurt.

## Techniek

- Website: vanilla JS in `app.js` (IIFE), geen framework. Kleuren alleen via Tailwind-klassen of `kl()` (donkere modus).
  Klassen voluit schrijven; na een klassewijziging `npm run css` en `tw.css` mee committen (CI controleert dit).
- CSP staat in `_headers`: een nieuwe externe bron moet daar bij. Geen inline `<script>`.
- Gegevens uit het script altijd via `esc()` in `innerHTML`.
- Apps Script-aanroepen blijven "simple requests" (geen eigen headers, anders CORS-preflight).
- Tabbladen die de website leest: eerst schrijven, daarna oude rijen wissen (`schrijfRijen_`), nooit eerst leegmaken.

## Een beurs toevoegen

Zie [docs/aanbieder-toevoegen.md](docs/aanbieder-toevoegen.md). Kort: één bestand `apps-script/aanbieder-<naam>.gs`
volgens het contract in `apps-script/aanbieders.gs`, met een test met verzonnen antwoorden. Code buiten de
aanbieder praat nooit rechtstreeks met een beurs. Sleutels met alleen leesrechten.

## Testen

```bash
node --test tests/*.test.mjs
```

De tests draaien ook in GitHub Actions (`test.yml`). Rekenregels die zowel in `app.js` als in `Code.gs` staan
(zakgeld-seintje) moeten gelijk blijven: `tests/uithaal.test.mjs` controleert dat.

## Pull requests

Houd een pull request klein en beschrijf in gewone woorden wat er voor de gebruiker verandert.
