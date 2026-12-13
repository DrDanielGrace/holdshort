# Hold Short · Agentic Stock Finance submission

Use this against the live public build. The [Base event page](https://www.base.org/stocksmaxxing) lists 12 December 2026 at 23:59 UTC, which is 13 December at 00:59 WAT. Check the [official rules](https://www.base.org/stocksmaxxing/rules) and live form before submitting. Daniel must perform the X post and form submission himself.

## Public links required by the form

- Product: https://hs.creativegrace.tech/
- Technical documentation: https://hs.creativegrace.tech/docs
- Public analytics evidence: https://hs.creativegrace.tech/api/public-metrics

Verify each in a logged-out browser before putting it in the form. `/api/metrics` is intentionally blocked; use only `/api/public-metrics` publicly.

## Verified current release

Evidence files are in `evidence/`; public browser screenshots are in `evidence/public-*.png`.

- [x] Public product, `/docs` and `/api/public-metrics` returned HTTP 200 without authentication. `/api/metrics` returned 403.
- [x] Live Base Mainnet SPCXc quote returned pinned-block two-way data with a matching second-RPC cross-check.
- [x] Desktop/mobile public browser audit covered Markets, Desk, Activity, chart hover, wallet entry, clipping and overflow in dark/light. Application checks passed; Cloudflare's injected analytics beacon is blocked by CSP and appears as a console warning until disabled in Cloudflare.
- [x] Isolated injected-provider wallet test passed 15/15: account request, exact Base Sepolia `84532` switch, balance display, cancellation, account/chain reset, explicit disconnect and provider disconnect. This was not a real wallet-extension confirmation and requested no transaction.
- [x] Application suite: **101/101 tests passed**. Contract suite: **30/30 passed**, including **7/7 `HoldShortPractice`** tests. Secret scan: **417 files / 0 findings**.
- [x] Approved Base Sepolia deployment completed under hash `edc5792d`. Independent public verification passed exact deployment, 10 test-USDC reserve, exact approval, 0.01 SPCXc buy, full sell, zero final allowance and closed position. See `evidence/sepolia-public-journey-independent-verification.json`.
- [x] Every verified transaction carries Builder Code `bc_nbogl00z` exactly once. These are safety verification transactions, not user traction or real volume.

## Daniel checks before recording

- [ ] Open https://hs.creativegrace.tech/ and confirm the current live data looks correct. Public feeds can change minute to minute.
- [ ] Confirm the homepage shows Space, Aviation and Related Companies and does not show unrelated technology stocks.
- [ ] Record the [short demo](DEMO-SCRIPT.md) using only real observations and clearly labelled virtual/test actions.
- [ ] If possible, disable Cloudflare Web Analytics injection for this hostname/zone so the blocked beacon warning disappears. Do not weaken CSP to allow it.
- [ ] Review screenshots before publication and exclude local data files, private environment files, encrypted test accounts and unrelated projects.

## Honest limitations to remember

- No real-money trading, mainnet write, project token or investment advice.
- The testnet journey used valueless Circle test USDC only. The small round-trip difference was real market spread cost, not a profit/loss promise.
- No completed real one-hour directional outcome exists yet, so make no accuracy claim.
- Wallet extension behaviour was simulated with an isolated provider; it was not a real user-extension confirmation.
- SubQ live completion, Sentry delivery and AirLabs live coverage remain unproved/disabled; deterministic fallback/unavailable states are used.

## Submission steps only Daniel may perform

- [ ] Publish the demo on X tagging **@buildonbase** and check that the video plays publicly. Review any additional tags requested by the form.
- [ ] Complete the official submission form with the correct track, demo link and accurate supporting evidence. Save the confirmation.
