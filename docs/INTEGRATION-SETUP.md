# Integration setup

Run from the project root. `server/env.ts` loads private local configuration from `.env.local` or the file selected with `HOLDSHORT_ENV_FILE`. Non-empty process settings take precedence. Never overwrite a working configuration, commit secrets, put keys in browser variables or print their values.

```bash
npm run integrations:check
```

This is a configuration check. Live probes are separate and can contact external services, create records or use quota. A detected configuration does not prove live delivery.

## Research and data

- `BASE_MAINNET_RPC_URL` selects a supported public provider for the market adapter. Its internal allowlist has public defaults. Inspect `server/baseMarket.ts` for supported endpoints. An older readiness route has different configuration checks.
- `BASE_SEPOLIA_RPC_URL` can select an allowed testnet endpoint for the optional EAS read simulation and testnet reconciliation reads. Research proof needs no signer. The optional `HoldShortPractice` signer is the isolated encrypted incident-verifier test key and is used only for exact reference terms after separate deployment approval; user wallets sign their own transactions.
- `AIRLABS_API_KEY` stays on the server. Leave `AIRLABS_ENABLED` off until [provider requirements](entitlements.md) are verified. Never rely on a sample schedule as real data.
- `SUBQ_API_KEY` enables optional SubQ explanations. See `server/subq.ts` for model and validation. Control cost with `SUBQ_DAILY_REQUEST_LIMIT`, `SUBQ_DAILY_TOKEN_LIMIT`, `SUBQ_SESSION_LIMIT_PER_HOUR` and `SUBQ_TIMEOUT_MS`. Keep the source-backed rule summary on failure.

## Storage and monitoring

- `HOLDSHORT_DATA_DIR` selects the local runtime directory. Use a different empty directory for test state. Keep the public BTS aggregate available to the importer and application.
- `MONGODB_URI` and `MONGODB_DATABASE` configure the optional database adapter. Check the collection used by each feature. Practice and directional-call files are separate from provider records in MongoDB.
- First-party analytics must distinguish anonymous sessions from actual users. Verify the opt-out and Do Not Track paths. Keep metrics private. There is no Mixpanel setup.
- `SENTRY_DSN`, `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE` control optional error reporting. Use redacted test payloads when verifying delivery. Do not send questions, balances, tickets or addresses.

## Running locally

`HOST` defaults to `127.0.0.1` and `PORT` to `8787`. The local app needs the Node server as well as frontend assets. The core release does not need `DEMO_ENABLED`, a wallet, deployment keys or any funding step. The optional public testnet rehearsal additionally requires separately approved encrypted test wallets and free Base Sepolia test ETH/USDC. See the [README](../README.md).
