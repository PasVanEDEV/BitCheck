# Changelog

All notable changes to BitCheck. The newest version is at the top.
The same notes appear in the sheet tab *Release notes* and on the website under **What's new?**.

## v1.1 — 16-12-2026

**English only.** All user-facing text is now English; there is no language choice.

- **Website:** all texts, messages, tooltips and chart labels in English. Dates and amounts in English notation (e.g. €13,754.00).
- **E-mails and sheet:** menu, tab names (*Overview, History, Open Orders, Filled Orders, Transactions, Year Overview*),
  error messages and all e-mails in English.
- **Settings:** Script Properties renamed: `EXCHANGE` (`bitvavo` / `manual`), `MANUAL_BTC`, `MANUAL_EUR`, `MANUAL_NAME`,
  `MANUAL_WEBSITE`, `HARDWARE_WALLET_BTC`, `START_WITHDRAWN_EUR`, `COUNT_WITHDRAWALS_FROM`, `TRANSACTIONS_FROM`,
  `NIGHT_LADDER_MIN_INVESTMENT_EUR`.
- **Files:** `exchanges.gs`, `exchange-bitvavo.gs`, `exchange-manual.gs`, `night-ladder.gs`, `setup.gs` and
  `template/exchange-template.gs`. The exchange contract uses English names (`balance()`, `filledSells()`, …);
  the web API field `overzicht.aanbieder` is now `overzicht.exchange`.
- **Maintenance:** tailwindcss 3.4.19 (build tool only).

> **Upgrading from v1.0:** rename your Script Properties and sheet tabs to the new names, replace all files in the
> Apps Script editor (delete the old `aanbieder*`, `nachtladder` and `installatie` files), create a new deployment
> version and publish the website again. See [README → Updating](README.md#9-updating).

## v1.0 — 16-12-2026

First public release.

- Dashboard with live price, investment, profit or loss, pocket money and charts; big view for a tablet.
- E-mails: pocket-money alert, sale notices, big price moves, weekly summary with backup, quiet hours.
- Any exchange through an adapter: Bitvavo (automatic), Manual (any exchange or wallet) or your own.
- Devices linked with a 6-digit code, each with its own key; e-mail on every new link.
- Optional Night Ladder (Bitvavo only, `DRY_RUN` on by default).
