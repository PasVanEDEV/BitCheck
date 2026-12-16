# BitCheck

**A calm, simple Bitcoin portfolio dashboard in plain language.**

BitCheck shows at a glance what your Bitcoin is worth, how much you put in, and whether you are "in the plus".
It was built for a non-technical, older user: large text, no trading jargon, one clear screen.
Everything runs in **your own** Google and Cloudflare accounts. There is no central server and no tracking.

> ⚠️ **Use at your own risk. Not financial advice.** BitCheck shows numbers and sends notifications; it never
> tells you what to do. The optional **Night Ladder** can place real sell orders on your exchange. You are solely
> responsible for how you use this software. Read the [Disclaimer](DISCLAIMER.md) before installing.

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="BitCheck dashboard on a computer: profit, investment, pocket-money alert and the Bitcoin price chart" width="720">
</p>
<p align="center">
  <img src="docs/screenshots/mobile-dark.png" alt="BitCheck on a phone in dark mode" width="240">
  &nbsp;
  <img src="docs/screenshots/big-view.png" alt="Big view on a tablet: the price, the pocket-money alert and the chart since the start" width="460">
</p>
<p align="center"><sub>Screenshots with invented demo numbers.</sub></p>

> 🇳🇱 **Language note:** the dashboard itself, the e-mails and the spreadsheet menu are in **Dutch**.
> The documentation and the developer guides are in English. Translations are welcome (see [Contributing](#13-contributing)).

---

## Contents

1. [Features](#1-features)
2. [How it works](#2-how-it-works)
3. [Which exchange?](#3-which-exchange)
4. [Requirements](#4-requirements)
5. [Installation guide](#5-installation-guide)
6. [Linking phones and tablets](#6-linking-phones-and-tablets)
7. [All settings (Script Properties)](#7-all-settings-script-properties)
8. [Night Ladder (optional, at your own risk)](#8-night-ladder-optional-at-your-own-risk)
9. [Updating](#9-updating)
10. [Troubleshooting](#10-troubleshooting)
11. [Security and privacy](#11-security-and-privacy)
12. [Limitations](#12-limitations)
13. [Contributing](#13-contributing)
14. [License, disclaimer and trademarks](#14-license-disclaimer-and-trademarks)

---

## 1. Features

| On the website | By e-mail |
|---|---|
| Live Bitcoin price | A heads-up when there is enough profit to take out some "pocket money" |
| What your Bitcoin is worth and what you invested | A second alert when the price then drops |
| Profit or loss in euros | A notice for every sale |
| Pocket money taken out this year | A notice on a big price move (5% within an hour) |
| Charts per week, month, year or all time | A weekly summary on Sunday, with a spreadsheet backup |
| **Big view**: only the price, very large (for a tablet on the table) | A notice if fetching data fails for more than 30 minutes |
| Dark mode and larger text (button **Aa**) | Quiet hours (22:00–08:00): non-urgent mail waits until morning |

Optional extras: a [Home Assistant](home-assistant/bitcheck-rest.yaml) integration and the **Night Ladder** (chapter 8).

## 2. How it works

```
   Exchange  ──►  Google Sheet + Apps Script  ──►  BitCheck website
 (your balance)   (fetches every minute,           (phone, tablet
                   calculates, sends e-mail)         or computer)
```

- **Google Sheet with Apps Script** is the "brain". Every minute it fetches your balance from your exchange and the
  price from public market data, keeps everything in sheet tabs, sends the e-mails and serves the numbers to the website.
- **The website** is only a window: a static page on Cloudflare Pages that shows what your sheet serves.
  It stores nothing on anyone else's server.

| Path | What it is |
|---|---|
| `apps-script/Code.gs` | The brain: fetching, calculating, e-mails, the web API for the website |
| `apps-script/aanbieders.gs` | The exchange layer (the "contract" every exchange adapter follows) |
| `apps-script/aanbieder-bitvavo.gs`, `aanbieder-handmatig.gs` | Built-in adapters: Bitvavo and Manual |
| `apps-script/sjabloon/` | Template for your own exchange adapter |
| `apps-script/nachtladder.gs` | Night Ladder (optional, Bitvavo only) |
| `apps-script/installatie.gs` | First-time setup: creates the sheet tabs |
| `index.html`, `app.js`, `tw.css`, `sw.js` | The website (vanilla JavaScript, Chart.js, prebuilt Tailwind CSS) |
| `functions/api/koppel.js` | Cloudflare Function for the 6-digit device link code |
| `home-assistant/` | Home Assistant example |
| `tests/` | Automated tests (`node --test tests/*.test.mjs`) |

## 3. Which exchange?

Everything about **your account** goes through an *adapter*: one small file that talks to your exchange.
Choose one with the Script Property `AANBIEDER` ("provider"):

| `AANBIEDER` | For whom | What you get |
|---|---|---|
| `bitvavo` (default) | Bitvavo users | Fully automatic: balance, orders, transactions, withdrawals, sale e-mails, Night Ladder |
| `handmatig` (manual) | **Any** exchange or wallet, even without an API | You enter your BTC amount yourself; dashboard, charts, alerts and e-mails all work |
| your own, e.g. `kraken` | Developers | Write one file from the template: **[Adding an exchange](docs/adding-an-exchange.md)** |

The **price and charts** always come from Bitvavo's public market data (BTC-EUR). No account or key is needed for that.

## 4. Requirements

- An account at an exchange, or Bitcoin in a wallet (see [Which exchange?](#3-which-exchange)).
- A **Google** account (for Google Sheets and Apps Script). Free.
- A **Cloudflare** account (for the website). The free plan is enough.
- A computer with **[Node.js](https://nodejs.org) 20 or newer** and **git**, to put the website online once.
- About **one hour** for the first installation.

## 5. Installation guide

Follow the steps in order. After the important steps, ✅ tells you what you should see.

### Step 1: Get the code

```bash
git clone https://github.com/PasVanEDEV/bitcheck.git
cd bitcheck
```

No git? On GitHub click **Code → Download ZIP** and unzip it.

### Step 2: Create the Google Sheet and add the script

1. Go to [sheets.new](https://sheets.new) and name the sheet, for example *BitCheck*.
2. In the menu choose **Extensions → Apps Script**. An editor opens.
3. Replace the contents of `Code.gs` with the contents of **`apps-script/Code.gs`**.
4. For each other file in `apps-script/`, click **+** next to *Files* → **Script**, give it the same name
   (without `.gs`) and paste the contents: `aanbieders`, `aanbieder-bitvavo`, `aanbieder-handmatig`,
   `nachtladder` and `installatie`. (The `sjabloon` folder is only for developers.)
5. Open **⚙️ Project Settings**, tick **Show "appsscript.json" manifest file**, open `appsscript.json` in the
   editor and replace it with **`apps-script/appsscript.json`**.
6. Click 💾 **Save**.

✅ Seven files in the editor, no red error messages.

> **Developers:** you can use [clasp](https://github.com/google/clasp) instead. Copy `apps-script/.clasp.json.example`
> to `apps-script/.clasp.json`, fill in your script ID (Project Settings → IDs) and run
> `cd apps-script && npx @google/clasp@2.4.2 login && npx @google/clasp@2.4.2 push`.

### Step 3: Prepare the sheet tabs

1. Go back to the sheet and **reload the page**. A menu **BitCheck** appears.
2. Choose **BitCheck → Sheet klaarmaken (eerste keer)** ("prepare sheet, first time").
   Google asks for permission the first time. Choose your account, click **Advanced → Go to (project name)**
   and allow it. Google shows this warning for every personal script; this is your own code.
3. In the tab **Overzicht** ("overview") fill in:
   - cell **B2**: the date you started, e.g. `1-1-2026`
   - cell **B3**: the total amount in euros you invested in Bitcoin (your **investment**), e.g. `10000`

✅ Tabs *Overzicht, Historie, Openstaande Orders, Afgehandelde Orders, Transacties, Jaaroverzicht / Box 3* and
*Release notes*. A Script Property `DASHBOARD_TOKEN` has been created.

### Step 4: Choose your exchange and create a read-only API key

**Bitvavo:** log in → **Settings → API** → **New API key**. Enable **only "View"** (**not** "Trade", **never**
"Withdraw") and confirm via e-mail. Keep the *API key* and *secret* at hand for the next step.

**Other exchange or wallet:** use **Manual** mode (no key needed), or connect your own exchange with the
[developer guide](docs/adding-an-exchange.md).

### Step 5: Enter your settings

1. In the Apps Script editor: **⚙️ Project Settings** → scroll down to **Script Properties** → **Add script property**.
2. Add what belongs to your exchange:

| With Bitvavo | Value |
|---|---|
| `BITVAVO_API_KEY` | the API key from step 4 |
| `BITVAVO_API_SECRET` | the secret from step 4 |

| With Manual mode | Value |
|---|---|
| `AANBIEDER` | `handmatig` |
| `HANDMATIG_BTC` | your BTC amount on the exchange, e.g. `0.25` (update it yourself after buying or selling) |
| `HANDMATIG_NAAM` | name of your exchange for texts, e.g. `Kraken` (optional) |
| `HANDMATIG_WEBSITE` | link for the button on the website, e.g. `https://www.kraken.com` (optional) |

3. `DASHBOARD_TOKEN` already exists (step 3). It is the **master key** of your dashboard: never share it.
4. In the sheet choose **BitCheck → Aanbieder testen** ("test provider"). It shows what was fetched from your
   exchange, or what is missing. It changes nothing.

✅ A message ending in "✅ Alles in orde." ("all good").

More settings (hardware wallet and so on): [chapter 7](#7-all-settings-script-properties).

### Step 6: Refresh every minute

1. In the sheet choose **BitCheck → Nu verversen** ("refresh now"). After a few seconds the tab *Overzicht*
   shows the price and your balance.
2. In the editor: **⏰ Triggers → Add Trigger**: function `syncBitvavo`, event source *Time-driven*,
   *Minutes timer*, *Every minute* → **Save**. (The function name is historical; it works for every exchange.)

✅ Cell **B18** ("last updated") changes every minute.

### Step 7: Deploy the web app (the connection for the website)

1. In the editor: **Deploy → New deployment** → gear icon → **Web app**.
2. *Execute as:* **Me**. *Who has access:* **Anyone**. Click **Deploy**.
3. Copy the **web app URL** (it ends in `/exec`).

> "Anyone" sounds scary, but without the secret access token nobody gets any data.

### Step 8: Put the website online (Cloudflare Pages)

In a terminal, in the `bitcheck` folder:

```bash
npm install --ignore-scripts                 # build tools (once)
npx wrangler login                           # log in to Cloudflare (once)
npx wrangler kv namespace create KOPPEL      # storage for the device link code (once)
```

The last command prints an `id`. Put it in **`wrangler.toml`** in place of `<uw-KV-namespace-id>`.
Then publish the website (choose a project name, e.g. `my-bitcheck`):

```bash
npm run css && rm -rf dist && mkdir dist \
  && cp index.html app.js tw-config.js tw.css sw.js manifest.json _headers icon.svg icon-*.png dist/ \
  && npx wrangler pages deploy --project-name=my-bitcheck --branch=main
```

✅ An address like `https://my-bitcheck.pages.dev`. Also add it as Script Property **`DASHBOARD_URL`** (step 5).

### Step 9: Open BitCheck

1. Open your website address. The settings window opens automatically.
2. Fill in the **Apps Script Web-app URL** (step 7) and the **Toegangscode** ("access code" = `DASHBOARD_TOKEN`).
3. Click **Test verbinding** ("test connection"), then **Opslaan** ("save").

🎉 Done. This device is now your **main device**: only here can you change settings and link other devices.

**iPhone/iPad tip:** in Safari tap Share → **Add to Home Screen**, and link from that icon. Safari and the
home-screen icon store their data separately.

## 6. Linking phones and tablets

You never have to type the long access token on another device:

1. Open BitCheck on the new device. The link window opens.
2. On your **main device** tap ⚙️ → **Nieuw apparaat koppelen (code)** ("link new device"). You see 6 digits, valid for 5 minutes.
3. Type them on the new device and tap **Koppelen** ("link").

Every device gets its **own key** and can only view. On the main device ⚙️ lists all devices; you can
disconnect one (tap twice to confirm). You receive an e-mail for every new link.

**Lost a phone?** Disconnect it on the main device, or choose **BitCheck → Nieuwe toegangscode maken…**
("new access code") in the sheet: all devices are disconnected and you link them again.

## 7. All settings (Script Properties)

Everything personal or secret lives **only** in Script Properties, never in the code.

| Property | Needed? | What it does |
|---|---|---|
| `DASHBOARD_TOKEN` | **yes** | Master key of the dashboard (created by step 3) |
| `AANBIEDER` | no | `bitvavo` (default), `handmatig` or your own adapter ([Which exchange?](#3-which-exchange)) |
| `BITVAVO_API_KEY`, `BITVAVO_API_SECRET` | with Bitvavo | Bitvavo key with **View** rights only |
| `HANDMATIG_BTC`, `HANDMATIG_EUR` | with Manual | BTC and euros on your exchange (update yourself) |
| `HANDMATIG_NAAM`, `HANDMATIG_WEBSITE` | no | Name and link of your exchange for texts and the button |
| `DASHBOARD_URL` | recommended | Your website address, e.g. `https://my-bitcheck.pages.dev` |
| `TREZOR_BTC` | no | BTC on a hardware wallet (fixed number, default `0`; not read from the blockchain) |
| `START_OPGENOMEN_EUR` | no | Euros already withdrawn to your bank before you started using BitCheck |
| `OPNAMES_TELLEN_VANAF` | no | Count bank withdrawals from this moment, e.g. `2026-01-01T00:00:00Z` |
| `TRANSACTIES_VANAF` | no | Hide older transactions, e.g. `2026-01-01T00:00:00Z` |

Night Ladder settings are in chapter 8. The pocket-money amount and the price alarm are set on the website
(main device) and in the sheet menu.

> **Hardware wallet:** `TREZOR_BTC` is **not** updated automatically. Change it when you move Bitcoin between
> your wallet and the exchange. You get a reminder every year on 2 January.

## 8. Night Ladder (optional, at your own risk)

> ⚠️ The Night Ladder **places real sell orders** on your exchange. It works **only with Bitvavo**.
> It is off by default. Read the [Disclaimer](DISCLAIMER.md). The author accepts no liability for any order it places.

**What it does:** every evening around **21:00** it places four limit sell orders above the current price
(by default € 200, € 300, € 500 and € 300). The prices are chosen so that after every sale exactly your
**investment** (Overzicht!B3) remains in Bitcoin: only profit is sold. Around **07:30** it cancels whatever was not filled.

**Built-in safeguards**

- `DRY_RUN` is **on** by default: it only writes to the log what it would do.
- If one of your own sell orders is already open, it does nothing that night. It never touches your own orders.
- Orders are `postOnly`: they never sell immediately at the current price.
- If BTC arrives on Bitvavo (e.g. from your hardware wallet) it pauses until you confirm `TREZOR_BTC` is correct
  (menu **Nachtladder: BTC-storting verwerkt**).
- If the investment in B3 is empty or invalid, it places nothing and e-mails you.

**Turning it on (in this order)**

1. At Bitvavo create a **second** API key with **View + Trade** (**never Withdraw**).
2. Script Properties: `BITVAVO_TRADE_API_KEY`, `BITVAVO_TRADE_API_SECRET`, `BITVAVO_OPERATOR_ID` (a fixed number of
   your choice, e.g. `1001`), `DRY_RUN` = `true`, and optionally `NACHTLADDER_INLEG_MIN_EUR` (a floor: the ladder never
   calculates with a lower investment).
3. Choose **BitCheck → Nachtladder plaatsen** and check under **Executions** in the editor which orders it would place.
4. Happy? Choose **BitCheck → Nacht-triggers activeren** and only then set `DRY_RUN` to `false`.

**Stopping:** set `DRY_RUN` back to `true`. That evening's orders are still cancelled in the morning; after that it places nothing.

## 9. Updating

1. `git pull` (or download the new ZIP).
2. Copy the changed files from `apps-script/` into the editor (or `clasp push`).
3. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**. The URL stays the same.
4. Publish the website again (step 8, the second command).

**Optional, automatic:** the GitHub workflows in `.github/workflows/` push `apps-script/` to your script on every
push to `main`. They do nothing until you set, in your own fork: secret `CLASPRC_JSON` (contents of
`~/.clasprc.json` after `clasp login`), secret `APPS_SCRIPT_DEPLOYMENT_ID` and repository variable `APPS_SCRIPT_ID`.

## 10. Troubleshooting

| You see | What to do |
|---|---|
| **"Geen toegang"** ("no access") on the website | Wrong access token or the device was disconnected. ⚙️ → *Gegevens wissen* ("clear data") and link again. |
| **"De API gaf een HTML-pagina terug"** | The web app is not set to *Who has access: Anyone* (step 7). |
| Website shows old numbers | Check cell B18 in the sheet. If it does not change, check the trigger (step 6). |
| iPhone asks for a link code again | Safari and the home-screen icon store data separately; always use the same one. |
| A code change does not show on the website | Create a new deployment version (chapter 9, step 3). |
| "Stel eerst BITVAVO_API_KEY … in" | The Script Properties from step 5 are missing or misspelled. |
| "Aanbieder … bestaat niet" | `AANBIEDER` is misspelled, or the file `aanbieder-<name>.gs` is missing in the editor. |
| Numbers are wrong in Manual mode | Update `HANDMATIG_BTC` after every buy or sell. |
| E-mail "Nachtladder gepauzeerd" | BTC arrived on Bitvavo. Update `TREZOR_BTC`, then choose *Nachtladder: BTC-storting verwerkt*. |

## 11. Security and privacy

- **No secrets in code or git.** Keys live only in your own Script Properties and in your own browser.
- Use exchange keys with **read-only** rights. Only the optional Night Ladder key may trade, and **no key ever needs withdrawal rights**.
- The link code is valid for 5 minutes and works once. Every device has its own key that you can revoke.
- A strict Content-Security-Policy (`_headers`); the only third-party script is Chart.js with Subresource Integrity.
- **No telemetry, no analytics.** Your data goes from your exchange to your Google account to your browser, and nowhere else.
  The website loads fonts from Google Fonts and Chart.js from jsDelivr; the live price comes from Bitvavo's public API.
- **Never share your recovery phrase** (seed words) with anyone, not even "for support".
- Found a vulnerability? See [SECURITY.md](SECURITY.md).

## 12. Limitations

- Euro (BTC-EUR) only. Prices and charts come from Bitvavo's public market data.
- The interface, e-mails and sheet menu are in Dutch. Times use the `Europe/Amsterdam` time zone.
- The "Box 3" tab is a Dutch tax overview. It is informational only, **not tax advice**.
- Google Apps Script quotas apply (about 20,000 URL requests per day on a free account; BitCheck stays well below).
- Only Bitvavo is fully tested with a real account. Other exchanges depend on community adapters.

## 13. Contributing

Contributions are welcome: bug reports, translations, new exchange adapters and improvements.
Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) first.
Adding an exchange? See **[Adding an exchange](docs/adding-an-exchange.md)**.

## 14. License, disclaimer and trademarks

- **License:** [MIT](LICENSE). You may use, copy, modify, merge, publish, distribute, sublicense and sell copies,
  as long as the copyright and license notice are kept.
- **No warranty, no liability:** the software is provided "as is". You use it entirely at your own risk.
  See the [Disclaimer](DISCLAIMER.md).
- **Third-party software:** see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Trademarks:** Bitcoin, Bitvavo, Kraken, Trezor, Google, Cloudflare and Home Assistant are names or trademarks of
  their respective owners. BitCheck is an independent project and is **not affiliated with, endorsed by or sponsored by**
  any of them.
