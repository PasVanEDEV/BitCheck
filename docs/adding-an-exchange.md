# Adding an exchange

BitCheck never talks to an exchange directly. Everything about **your account** (balance, orders, transactions,
withdrawals) goes through one small file: an **exchange adapter**.
To use BitCheck with Kraken, Coinbase, Binance or any other exchange, you only write that file. The rest of BitCheck
(website, e-mails, pocket-money alert, charts) then works on its own.

## What already exists

| `EXCHANGE` | What | Key needed |
|---|---|---|
| `bitvavo` (default) | Fully automatic: balance, orders, transactions, withdrawals | Yes, "View" only |
| `manual` | Any exchange or wallet: you enter the BTC amount yourself | No |
| your own | See below | Your exchange's key, read-only |

The **price** and **charts** do not come from the adapter but from Bitvavo's public market data (no account or key),
so you do not need to build that. The **Night Ladder** (automatic selling) works only with Bitvavo.

## In 5 steps

1. **Copy the template**
   `apps-script/template/exchange-template.gs` → `apps-script/exchange-kraken.gs`
   (the part after `exchange-`: lowercase letters and digits only).
2. **Rename the function** to `exchange_kraken_` (the same name as in the file name).
3. **Implement the methods** with your exchange's API (see the contract below). Start with `balance()`:
   that alone is enough to make BitCheck work.
4. **Set the Script Properties:** `EXCHANGE` = `kraken` plus your own keys, e.g. `KRAKEN_API_KEY` and
   `KRAKEN_API_SECRET`. Read them in code with
   `PropertiesService.getScriptProperties().getProperty('KRAKEN_API_KEY')`.
5. **Test:** in the sheet choose menu **BitCheck → Test exchange**. It shows what was fetched and whether it has the
   right shape. It never places or cancels anything. All good? Choose **Refresh now**.

Using clasp or the GitHub workflow? Files named `exchange-*.gs` are included automatically (see `.claspignore`).
Pasting by hand in the online editor: create a new script file `exchange-kraken` there.

## The contract

Only `name` and `balance()` are required. Leave out a method your exchange cannot support;
BitCheck fills in an empty default (no orders, leave the Transactions tab alone, withdrawals 0).
The full contract is also documented at the top of `apps-script/exchanges.gs`.

| Member | Returns | Used for |
|---|---|---|
| `name` | `'Kraken'` | Texts, e-mails and the website |
| `website` | `'https://www.kraken.com'` or `''` | "Go to Kraken" button on the website (`https://` only) |
| `balance()` | `{ btc: 0.25, eur: 12.5 }` | **Required.** `btc` = all BTC on the exchange (available + in orders). `eur` = euro balance, `null` if unknown. Throw if the BTC balance fails. |
| `filledSells(sinceMs)` | `[{ id, time: Date, btc, grossEur, feeEur, price? }]` | Filled **sell** orders: tab *Filled Orders* and the sale e-mail |
| `openOrders()` | `[{ side: 'buy' \| 'sell', price, btc, partial }]` | Open orders (side, price, amount, partly filled): tab *Open Orders* |
| `transactions()` | `null` or `{ rows: [Transaction], complete }` | Tab *Transactions*, pocket money, dots in the chart |
| `euroWithdrawals(sinceMs)` | `350.00` | Total euros withdrawn to the bank (excluding cancelled) |

**Transaction** = `{ time: Date, type, btc?, price?, eur?, fee?, status?, ref? }`

- `type`: `buy`, `sell`, `eur-deposit`, `eur-withdrawal`, `btc-received` or `btc-sent`.
- `btc`, `eur` and `fee` are always **positive**; BitCheck adds the sign itself.
- `status`: `done`, `pending`, `cancelled` or `failed`. Default: done.
- `ref`: a unique ID. Required for sells: it makes sure each sale is e-mailed only once.
- `complete: true` means **all** sells are included; sale e-mails then use this list instead of `filledSells()`.

Amounts are **numbers in euros** (not strings), quantities in **BTC** (not satoshi), times as **`Date`**.
If your exchange uses another symbol for Bitcoin (Kraken: `XBT`), convert it inside your adapter.

## Rules

- **Read-only keys.** BitCheck never needs to trade or withdraw. Create the key that way.
- **No keys in code**, only in Script Properties. Never log a key or signature.
- **Errors are fine:** throw an `Error` with a clear message. A short outage is no problem;
  BitCheck only e-mails after 30 minutes of failures.
- Apps Script allows about 20,000 URL requests per day on a free account. BitCheck calls `balance()` every minute and
  the rest at most every 5 minutes. Keep it to one or two requests per method.
- Use `UrlFetchApp.fetch(url, { muteHttpExceptions: true })` and check `getResponseCode()` yourself.

## Testing without a real exchange

`tests/exchanges.test.mjs` shows how to test an adapter with mocked responses (a fake `UrlFetchApp` inside a `vm`).
Add a similar test for your adapter with **invented** amounts and run:

```bash
node --test tests/*.test.mjs
```

The tests also check that every file `exchange-<name>.gs` defines a function `exchange_<name>_()`.

## Sharing it

Does your adapter work? Send it as a pull request with:

- the file `apps-script/exchange-<name>.gs`;
- a test with mocked responses in `tests/`;
- in the description: which API permissions are needed, and confirmation that you tried it with a **real account**
  (menu **Test exchange** showed ✅).
