# Hold Short honest metrics report

Measurement cutoff: **12 December 2026, pre-public-release**. This report must be regenerated from `/api/public-metrics` after public hosting.

## Current truthful values

- Real-money volume: **0 USDC**
- Project token holders: **0 — no project token exists**
- Distinct participating wallets: **0 verified public users**
- Public settlement transactions: **0 — no public contract deployment has been approved or broadcast**
- Daily/weekly active users: **not measured publicly**
- Average trades per participating wallet: **N/A**
- Predictive accuracy: **not claimed; no mature one-hour directional outcome exists**

## Product analytics method

Hold Short uses first-party privacy-safe counters, not an external analytics vendor. Events are allowlisted and sanitised. Anonymous session hashes are never exposed. Wallets, IPs, exact balances and typed questions are not collected. Detected bots/tests/opt-outs are excluded.

A deployed instance exposes this aggregate JSON at:

```text
/api/public-metrics
```

That endpoint is suitable as the public analytics evidence URL only after the production service is deployed and verified in a signed-out browser. Localhost is not acceptable public evidence.

## Developer evidence kept separate

Automated tests, browser journeys, fork rehearsals and developer wallets are engineering evidence, not user traction. They must not be counted as active users, participating wallets or transaction volume.
