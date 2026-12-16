# Security Policy

## Reporting a vulnerability

Please **do not** report security problems in a public issue, discussion or pull request.

Use GitHub's private reporting instead: **Security → Report a vulnerability** in this repository.
Describe what you found, how to reproduce it and what the impact could be. You will get a reply as soon as possible.
This is a hobby project maintained in spare time; there is no bug bounty.

## Supported versions

Only the latest version on the `main` branch receives fixes.

## In scope

- The website (`index.html`, `app.js`, `sw.js`, `_headers`) and the Cloudflare Function `functions/api/koppel.js`
- The Apps Script code in `apps-script/` (access control, device keys, exchange adapters, Night Ladder)
- The GitHub workflows in `.github/workflows/`

Out of scope: vulnerabilities in Google, Cloudflare, exchanges or other third-party services; findings that require
a stolen access token or full access to the victim's Google account.

## Advice for users

- **Never** put API keys, access tokens, your web-app URL or personal amounts in code, issues or pull requests.
  Everything personal belongs in the Script Properties of your own Apps Script project.
- Dashboard exchange key: **read-only**. Night Ladder key (Bitvavo): **View + Trade**, never **Withdraw**.
- Think your `DASHBOARD_TOKEN` leaked? In the sheet choose **BitCheck → Nieuwe toegangscode maken…**:
  all devices are disconnected immediately.
- Never share your recovery phrase (seed words) with anyone.
