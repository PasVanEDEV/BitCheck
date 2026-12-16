# Contributing to BitCheck

Thank you for helping! A few agreements keep BitCheck safe and clear.
By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Principles

- **Clarity for everyone.** The dashboard is built for non-technical users: large text, plain words, no jargon.
  The interface is in Dutch and uses the polite "u" form; keep new texts in that style (or add translations).
- **No secrets or personal data** in code, tests, issues or commits. Read personal values from Script Properties
  (`instelling_()` in `Code.gs`). Use invented amounts in tests.
- **No buy/sell advice** in texts or e-mails. Only report facts.
- **Anything that trades** must be off by default (`DRY_RUN`) and come with tests proving that a dry run sends nothing.

## Ways to contribute

- **Bug reports and ideas:** open an issue with the matching template.
- **A new exchange:** see [docs/adding-an-exchange.md](docs/adding-an-exchange.md). One file
  `apps-script/aanbieder-<name>.gs` following the contract in `apps-script/aanbieders.gs`, plus a test with mocked
  responses. Code outside the adapter never talks to an exchange directly. Read-only keys only.
- **Translations:** the UI texts are in `index.html`, `app.js` and the e-mail texts in `apps-script/`.
  Please open an issue first to agree on the approach.

## Technical rules

- Website: vanilla JS in `app.js` (one IIFE), no framework. Colours only through Tailwind classes or `kl()` (dark mode).
  Write class names in full; after changing classes run `npm run css` and commit `tw.css` (CI checks this).
- The CSP lives in `_headers`: any new external source must be added there. No inline `<script>`.
- Always pass data from the script through `esc()` before putting it in `innerHTML`.
- Apps Script requests stay "simple requests" (no custom headers), otherwise CORS preflight breaks them.
- Sheet tabs the website reads: write first, then clear old rows below (`schrijfRijen_`); never clear first.

## Tests

```bash
npm install --ignore-scripts
node --test tests/*.test.mjs
```

Tests also run in GitHub Actions (`test.yml`). Rules that exist in both `app.js` and `Code.gs` (the pocket-money alert)
must stay identical; `tests/uithaal.test.mjs` checks this.

## Pull requests

- Keep a pull request small and focused; describe in plain words what changes for the user.
- Make sure all tests pass and add tests for new behaviour.
- Never include real keys, URLs, IDs or amounts.

## License of contributions

By submitting a contribution you agree that it is licensed under the project's [MIT License](LICENSE)
("inbound = outbound"), and you confirm you have the right to submit it.
