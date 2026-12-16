# BitCheck

**Een rustig, overzichtelijk Bitcoin-dashboard in gewone taal.**
BitCheck laat in één oogopslag zien hoeveel uw Bitcoin waard is, hoeveel u erin hebt gestoken en of u
"in de plus" staat. Gemaakt voor iemand die geen beurs-jargon wil, met grote tekst en een eenvoudig scherm.

*English: BitCheck is a Dutch-language Bitcoin portfolio dashboard (Google Sheets + Apps Script backend,
static website on Cloudflare Pages). Works with Bitvavo out of the box, with any exchange in manual mode,
and with your own exchange through a small adapter file ([guide](docs/aanbieder-toevoegen.md)).
MIT licensed. Not financial advice.*

> ⚠️ **Geen financieel advies.** BitCheck toont cijfers en stuurt meldingen; het zegt nooit wat u moet doen.
> Het optionele onderdeel **Nachtladder** kan zelf verkooporders plaatsen: gebruik dat alleen als u precies
> begrijpt wat het doet. U bent zelf verantwoordelijk. De software komt zonder garantie (zie [LICENSE](LICENSE)).

---

## Inhoud

1. [Wat kan BitCheck?](#1-wat-kan-bitcheck)
2. [Hoe werkt het?](#2-hoe-werkt-het) (en [welke beurs?](#welke-beurs))
3. [Wat heeft u nodig?](#3-wat-heeft-u-nodig)
4. [Installeren, stap voor stap](#4-installeren-stap-voor-stap)
5. [Telefoon en tablet koppelen](#5-telefoon-en-tablet-koppelen)
6. [Alle instellingen](#6-alle-instellingen)
7. [Nachtladder (optioneel)](#7-nachtladder-optioneel-eigen-risico)
8. [Problemen oplossen](#8-problemen-oplossen)
9. [Veiligheid](#9-veiligheid)
10. [Meedoen en licentie](#10-meedoen-en-licentie)

---

## 1. Wat kan BitCheck?

| Op de website | Per e-mail |
|---|---|
| De prijs van Bitcoin, live | Een seintje als er genoeg winst is om "zakgeld" op te nemen |
| Wat uw Bitcoin nu waard is en wat u erin stak | Een tweede seintje als de prijs daarna flink zakt |
| Winst of verlies in euro's | Melding bij elke verkoop |
| Hoeveel zakgeld u dit jaar al opnam | Melding bij een grote koersbeweging (5% in een uur) |
| Grafieken per week, maand, jaar of alles | Weekoverzicht op zondag, met een reservekopie |
| **Kijkstand**: alleen de prijs, heel groot (fijn voor een tablet op tafel) | Melding als het ophalen langer dan een half uur mislukt |
| Donkere modus en grotere tekst (knop **Aa**) | 's Nachts (22:00–8:00) wachten niet-dringende mails tot de ochtend |

Extra (optioneel): een koppeling met **Home Assistant** en de **Nachtladder** (zie hoofdstuk 7).

## 2. Hoe werkt het?

```
  Bitvavo  ──►  Google Sheet + Apps Script  ──►  BitCheck-website
 (uw saldo)     (haalt elke minuut op,          (op uw telefoon, tablet
                 rekent, stuurt mails)            of computer)
```

- **Google Sheet met Apps Script** is het "brein". Het haalt elke minuut uw saldo en de koers op bij Bitvavo,
  houdt alles bij in tabbladen, stuurt de mails en geeft de cijfers door aan de website.
- **De website** is alleen een venster: hij toont wat de sheet doorgeeft. Er staan geen gegevens op een server
  van iemand anders. Alles draait in **uw eigen** Google-account en **uw eigen** (gratis) Cloudflare-account.

| Map / bestand | Wat het is |
|---|---|
| `apps-script/Code.gs` | Het brein: ophalen, rekenen, mails, de verbinding met de website |
| `apps-script/aanbieders.gs` | De tussenlaag naar de beurs (het "contract") |
| `apps-script/aanbieder-bitvavo.gs`, `aanbieder-handmatig.gs` | De meegeleverde beurzen |
| `apps-script/sjabloon/` | Sjabloon voor uw eigen beurs |
| `apps-script/nachtladder.gs`, `installatie.gs` | Nachtladder (optioneel) en de eerste installatie |
| `index.html`, `app.js`, `tw.css`, `sw.js` | De website |
| `functions/api/koppel.js` | Kleine helper voor de koppelcode (Cloudflare) |
| `home-assistant/` | Voorbeeld voor Home Assistant |
| `tests/` | Automatische controles (`node --test tests/*.test.mjs`) |

### Welke beurs?

Alles over uw rekening loopt via een **aanbieder**: een klein bestand dat met uw beurs praat. U kiest er één met
de Scripteigenschap `AANBIEDER`:

| `AANBIEDER` | Voor wie | Wat u krijgt |
|---|---|---|
| `bitvavo` (standaard) | Bitvavo-gebruikers | Alles automatisch: saldo, orders, transacties, opnames, verkoopmails, Nachtladder |
| `handmatig` | **Elke** beurs of wallet, ook zonder API | U vult zelf het aantal BTC in; dashboard, grafieken, seintjes en mails werken gewoon |
| uw eigen, bijv. `kraken` | Ontwikkelaars | Schrijf één bestand volgens het sjabloon: **[Een eigen beurs aansluiten](docs/aanbieder-toevoegen.md)** |

De koers en de grafieken komen altijd van de openbare marktdata van Bitvavo; daarvoor is geen account nodig.

## 3. Wat heeft u nodig?

- Een account bij **Bitvavo**, of bij een andere beurs (zie [welke beurs?](#welke-beurs)).
- Een **Google**-account (voor Google Sheets).
- Een gratis **Cloudflare**-account (voor de website).
- Een computer met **[Node.js](https://nodejs.org)** (versie 20 of nieuwer) om de website één keer online te zetten.
- Ongeveer **een uur** tijd voor de eerste installatie.

## 4. Installeren, stap voor stap

### Stap 1: Download de code

Klik op GitHub op **Code → Download ZIP** en pak het bestand uit, of gebruik:

```bash
git clone https://github.com/PasVanEDEV/bitcheck.git
cd bitcheck
```

### Stap 2: Maak de Google Sheet

1. Ga naar [sheets.new](https://sheets.new) en geef de sheet een naam, bijvoorbeeld *BitCheck*.
2. Kies in het menu **Extensies → Apps Script**. Er opent een editor.
3. Vervang de inhoud van `Code.gs` door de inhoud van **`apps-script/Code.gs`**.
4. Klik voor elk ander bestand in `apps-script/` op **+** naast *Bestanden* → **Script**, geef het dezelfde naam
   (zonder `.gs`) en plak de inhoud erin: `aanbieders`, `aanbieder-bitvavo`, `aanbieder-handmatig`,
   `nachtladder` en `installatie`. (De map `sjabloon` is alleen voor ontwikkelaars.)
5. Klik op 💾 **Opslaan**.

✅ *Resultaat:* zes bestanden in de editor, zonder rode foutmeldingen.

> Handiger voor ontwikkelaars: [clasp](https://github.com/google/clasp). Kopieer `apps-script/.clasp.json.example`
> naar `apps-script/.clasp.json`, vul uw script-ID in en doe `cd apps-script && npx @google/clasp@2.4.2 push`.

### Stap 3: Zet de tabbladen klaar

1. Ga terug naar de sheet en **herlaad de pagina**. Bovenaan verschijnt het menu **Bitvavo**.
2. Kies **BitCheck → Sheet klaarmaken (eerste keer)**. Google vraagt de eerste keer om toestemming: kies uw account,
   klik op *Geavanceerd → Ga naar (projectnaam)* en sta het toe. Dit is uw eigen script.
3. Vul in tabblad **Overzicht** in:
   - cel **B2**: de datum waarop u begon (bijvoorbeeld `1-1-2026`)
   - cel **B3**: hoeveel euro u in totaal in Bitcoin hebt gestoken (uw **inleg**, bijvoorbeeld `10000`)

✅ *Resultaat:* tabbladen *Overzicht, Historie, Openstaande Orders, Afgehandelde Orders, Transacties,
Jaaroverzicht / Box 3* en *Release notes*.

### Stap 4: Kies uw beurs

**Bitvavo:** log in bij Bitvavo → **Instellingen → API** → **Nieuwe API-sleutel**. Zet **alleen "Bekijken"** aan
(**niet** "Handelen", **nooit** "Opnemen") en bevestig via de e-mail. Bewaar de *API-sleutel* en het *geheim* even.

**Andere beurs of wallet:** gebruik de stand **Handmatig** (geen sleutel nodig), of sluit uw eigen beurs aan
met [deze handleiding](docs/aanbieder-toevoegen.md).

### Stap 5: Vul de instellingen in

1. In de Apps Script-editor: **⚙️ Projectinstellingen** → helemaal onderaan **Scripteigenschappen** →
   **Scripteigenschap toevoegen**.
2. Voeg toe wat bij uw beurs hoort:

| Bij Bitvavo | Waarde |
|---|---|
| `BITVAVO_API_KEY` | de API-sleutel uit stap 4 |
| `BITVAVO_API_SECRET` | het geheim uit stap 4 |

| Bij Handmatig | Waarde |
|---|---|
| `AANBIEDER` | `handmatig` |
| `HANDMATIG_BTC` | hoeveel BTC u op de beurs hebt, bijv. `0.25` (zelf bijwerken na een aan- of verkoop) |
| `HANDMATIG_NAAM` | naam van uw beurs voor de teksten, bijv. `Kraken` (optioneel) |
| `HANDMATIG_WEBSITE` | adres voor de knop op de website, bijv. `https://www.kraken.com` (optioneel) |

3. `DASHBOARD_TOKEN` staat er al (gemaakt in stap 3). Dat is de **hoofdsleutel** van uw dashboard: deel hem met niemand.
4. Kies in de sheet **BitCheck → Aanbieder testen**. U ziet wat er bij uw beurs is opgehaald, of wat er nog ontbreekt.
   Dit verandert niets.

Meer instellingen (zoals een hardware wallet) vindt u in [hoofdstuk 6](#6-alle-instellingen).

### Stap 6: Laat het elke minuut bijwerken

1. Kies in de sheet **BitCheck → Nu verversen**. Na een paar seconden staan in *Overzicht* de koers en uw saldo.
2. In de editor: **⏰ Triggers → Trigger toevoegen**:
   functie `syncBitvavo`, *Tijdgestuurd*, *Minutentimer*, *Elke minuut* → **Opslaan**.

✅ *Resultaat:* "Laatst bijgewerkt" (cel B18) verandert elke minuut.

### Stap 7: Maak de web-app (de verbinding voor de website)

1. In de editor: **Implementeren → Nieuwe implementatie** → tandwiel → **Web-app**.
2. *Uitvoeren als:* **Ik**. *Wie heeft toegang:* **Iedereen**. Klik **Implementeren**.
3. Kopieer de **web-app-URL** (eindigt op `/exec`).

> Dat "Iedereen" klinkt eng, maar zonder de geheime toegangscode krijgt niemand gegevens te zien.

### Stap 8: Zet de website online (Cloudflare Pages)

Open een terminal in de map `bitcheck` en voer uit:

```bash
npm install --ignore-scripts                 # hulpmiddelen installeren (eenmalig)
npx wrangler login                           # inloggen bij Cloudflare (eenmalig)
npx wrangler kv namespace create KOPPEL      # opslag voor de koppelcode
```

Het laatste commando toont een `id`. Zet dat in **`wrangler.toml`** op de plek van `<uw-KV-namespace-id>`.
Zet daarna de website online (kies zelf een projectnaam, bijvoorbeeld `mijn-bitcheck`):

```bash
npm run css && rm -rf dist && mkdir dist \
  && cp index.html app.js tw-config.js tw.css sw.js manifest.json _headers icon.svg icon-*.png dist/ \
  && npx wrangler pages deploy --project-name=mijn-bitcheck --branch=main
```

✅ *Resultaat:* een adres zoals `https://mijn-bitcheck.pages.dev`. Zet dat adres ook als Scripteigenschap
**`DASHBOARD_URL`** (stap 5), dan werkt de koppel-link uit het menu.

### Stap 9: Open BitCheck

1. Open uw website-adres. Het instellingenvenster opent vanzelf.
2. Vul in: **Apps Script Web-app URL** (stap 7) en **Toegangscode** (`DASHBOARD_TOKEN` uit stap 5).
3. Klik **Test verbinding** en daarna **Opslaan**.

🎉 Klaar! Dit apparaat is nu uw **hoofdapparaat**: alleen hier kunt u instellingen veranderen en apparaten koppelen.

**Tip voor iPhone/iPad:** tik in Safari op de deelknop → **Zet op beginscherm**. Koppel daarna vanuit dat
icoon, want Safari en het beginscherm-icoon onthouden hun gegevens apart.

## 5. Telefoon en tablet koppelen

U hoeft de lange toegangscode nooit over te typen:

1. Open BitCheck op het nieuwe apparaat. Het koppelvenster opent vanzelf.
2. Tik op uw **hoofdapparaat** op ⚙️ → **Nieuw apparaat koppelen (code)**. U ziet 6 cijfers (5 minuten geldig).
3. Typ die 6 cijfers op het nieuwe apparaat en tik **Koppelen**.

Elk apparaat krijgt een **eigen sleutel** en kan alleen meekijken. Op het hoofdapparaat ziet u bij ⚙️ alle
apparaten en kunt u er een **afsluiten** (twee keer tikken). U krijgt een mail bij elke nieuwe koppeling.
Koppelt een apparaat opnieuw, dan wordt zijn oude koppeling vanzelf afgesloten.

**Telefoon kwijt?** Sluit hem af op het hoofdapparaat, of kies in de sheet **BitCheck → Nieuwe toegangscode maken…**
(dan worden álle apparaten ontkoppeld en koppelt u ze opnieuw).

## 6. Alle instellingen

Alles wat persoonlijk of geheim is, staat **alleen** in de Scripteigenschappen, nooit in de code.

| Eigenschap | Nodig? | Wat het doet |
|---|---|---|
| `AANBIEDER` | nee | `bitvavo` (standaard), `handmatig` of uw eigen ([welke beurs?](#welke-beurs)) |
| `BITVAVO_API_KEY`, `BITVAVO_API_SECRET` | bij Bitvavo | Bitvavo-sleutel met alleen *Bekijken* |
| `HANDMATIG_BTC`, `HANDMATIG_EUR` | bij Handmatig | BTC en euro's op uw beurs (zelf bijwerken) |
| `HANDMATIG_NAAM`, `HANDMATIG_WEBSITE` | nee | Naam en adres van uw beurs voor teksten en de knop |
| `DASHBOARD_TOKEN` | **ja** | Hoofdsleutel van het dashboard (maakt "Sheet klaarmaken" aan) |
| `DASHBOARD_URL` | aanbevolen | Adres van uw website, bijv. `https://mijn-bitcheck.pages.dev` |
| `TREZOR_BTC` | nee | Aantal BTC op een hardware wallet (bijv. Trezor); vast getal, standaard `0` |
| `START_OPGENOMEN_EUR` | nee | Euro's die u al naar de bank haalde vóór u BitCheck gebruikte |
| `OPNAMES_TELLEN_VANAF` | nee | Opnames vanaf dit moment tellen mee, bijv. `2026-01-01T00:00:00Z` |
| `TRANSACTIES_VANAF` | nee | Oudere transacties niet tonen, bijv. `2026-01-01T00:00:00Z` |

Instellingen voor de Nachtladder staan in hoofdstuk 7. Het zakgeld-bedrag en het koersalarm stelt u gewoon
in op de website (hoofdapparaat) en in het menu.

> **Hardware wallet:** het getal `TREZOR_BTC` wordt **niet** vanzelf bijgewerkt. Verplaatst u Bitcoin tussen
> uw wallet en Bitvavo, pas het dan aan. Elk jaar op 2 januari krijgt u een herinnering.

## 7. Nachtladder (optioneel, eigen risico)

> De Nachtladder werkt **alleen met Bitvavo**. Bij een andere `AANBIEDER` doet hij niets.

**Wat het doet:** elke avond rond **21:00** zet de Nachtladder vier verkooporders klaar boven de huidige prijs
(standaard € 200, € 300, € 500 en € 300). De prijzen zijn zo gekozen dat er na elke verkoop nog precies uw
**inleg** (Overzicht!B3) aan Bitcoin overblijft: alleen winst wordt verkocht. Stijgt de prijs 's nachts tot zo'n
prijs, dan verkoopt Bitvavo dat stukje. Rond **07:30** haalt hij de orders weg die niet zijn uitgevoerd.

**Ingebouwde veiligheden**

- `DRY_RUN` staat standaard **aan**: dan wordt er alleen in het logboek geschreven wat er zou gebeuren.
- Staat er al een eigen verkooporder open, dan doet hij die nacht niets. Uw eigen orders laat hij altijd staan.
- Orders zijn `postOnly`: ze verkopen nooit direct tegen de huidige prijs.
- Komt er BTC binnen op Bitvavo (bijv. van uw hardware wallet), dan pauzeert hij tot u bevestigt dat
  `TREZOR_BTC` klopt (menu **Nachtladder: BTC-storting verwerkt**).
- Is de inleg in B3 leeg of onzin, dan plaatst hij niets en krijgt u een mail.

**Aanzetten (in deze volgorde)**

1. Maak bij Bitvavo een **tweede** API-sleutel met **Bekijken + Handelen** (**nooit Opnemen**).
2. Scripteigenschappen: `BITVAVO_TRADE_API_KEY`, `BITVAVO_TRADE_API_SECRET`, `BITVAVO_OPERATOR_ID`
   (een eigen vast getal, bijv. `1001`), `DRY_RUN` = `true` en eventueel `NACHTLADDER_INLEG_MIN_EUR`
   (vangnet: de ladder rekent nooit met een lagere inleg).
3. Kies **BitCheck → Nachtladder plaatsen** en bekijk in de editor bij **Uitvoeringen** welke orders hij zou plaatsen.
4. Klopt alles? Kies **BitCheck → Nacht-triggers activeren** en zet pas daarna `DRY_RUN` op `false`.

**Stoppen:** zet `DRY_RUN` weer op `true`. De orders van die avond worden 's ochtends nog geannuleerd; daarna
plaatst hij niets meer.

## 8. Problemen oplossen

| Wat ziet u? | Wat kunt u doen? |
|---|---|
| **"Geen toegang"** op de website | De toegangscode klopt niet of het apparaat is afgesloten. ⚙️ → *Gegevens wissen* en opnieuw koppelen. |
| **"De API gaf een HTML-pagina terug"** | De web-app staat niet op *Toegang: Iedereen* (stap 7). |
| Website toont oude cijfers | Kijk in de sheet naar cel B18 (*Laatst bijgewerkt*). Staat die stil, controleer de trigger (stap 6). |
| iPhone vraagt opnieuw om een koppelcode | Safari en het beginscherm-icoon bewaren gegevens apart; koppel altijd via hetzelfde icoon. |
| Na een wijziging in de code verandert de website niet | Bij Apps Script: **Implementeren → Implementaties beheren → bewerken → Nieuwe versie**. |
| "Stel eerst BITVAVO_API_KEY … in" | De Scripteigenschappen uit stap 5 ontbreken of hebben een typefout. |
| "Aanbieder … bestaat niet" | `AANBIEDER` heeft een typefout, of het bestand `aanbieder-<naam>.gs` ontbreekt in de editor. |
| Cijfers kloppen niet bij Handmatig | Werk `HANDMATIG_BTC` bij na elke aan- of verkoop. |
| Mail "Nachtladder gepauzeerd" | Er kwam BTC binnen op Bitvavo. Pas `TREZOR_BTC` aan en kies *Nachtladder: BTC-storting verwerkt*. |

## 9. Veiligheid

- **Geen geheimen in de code.** Sleutels staan alleen in uw eigen Scripteigenschappen en in uw eigen browser.
- De Bitvavo-sleutel van het dashboard kan **alleen kijken**. Alleen de (optionele) Nachtladder-sleutel mag handelen,
  en geen enkele sleutel mag ooit geld of Bitcoin opnemen.
- De koppelcode is 5 minuten geldig en werkt één keer. Elk apparaat heeft een eigen sleutel die u kunt afsluiten.
- Strikte beveiligingsregels voor de website (Content-Security-Policy in `_headers`).
- **Deel nooit uw herstelzin** (de woorden van uw hardware wallet), met niemand, ook niet "voor hulp".
- Een lek gevonden? Zie [SECURITY.md](SECURITY.md).

## 10. Meedoen en licentie

Verbeteringen en ideeën zijn welkom: open een *issue* of *pull request*. Lees eerst [CONTRIBUTING.md](CONTRIBUTING.md).
Een nieuwe beurs aansluiten? Zie **[Een eigen beurs aansluiten](docs/aanbieder-toevoegen.md)**; werkende aanbieders
(met een test) zijn van harte welkom.

**Optioneel voor ontwikkelaars:** de workflows in `.github/workflows/` zetten `apps-script/` automatisch in uw
Apps Script. Ze doen niets tot u in uw eigen kopie instelt: secret `CLASPRC_JSON` (inhoud van `~/.clasprc.json`
na `npx @google/clasp@2.4.2 login`), secret `APPS_SCRIPT_DEPLOYMENT_ID` en variabele `APPS_SCRIPT_ID`.

BitCheck is open source onder de [MIT-licentie](LICENSE): u mag het gebruiken, kopiëren, aanpassen en delen.
