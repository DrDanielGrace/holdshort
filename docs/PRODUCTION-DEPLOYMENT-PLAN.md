# Hold Short production deployment plan

Status: **prepared, not executed**. No public hosting, public repository, deployment transaction, post or form submission has been performed.

## Recommended target

Use one small always-on Node.js service, not static-only hosting. Hold Short needs the Node server for read-only market proxying, practice idempotency, first-party analytics, server-side provider secrets and durable JSON state.

Recommended simple option: **Render Web Service** or an equivalent small VPS.

- Runtime: Node.js 20.20+
- Build command: `npm ci && npm run build`
- Start command: `npm start`
- Required environment: `HOST=0.0.0.0`, `PORT` supplied by host, `NODE_ENV=production`
- Persistent disk mounted at the project data path, or set `HOLDSHORT_DATA_DIR` to the mounted data directory
- Optional server-only values only if used: `MONGODB_URI`, `SUBQ_API_KEY`, `SENTRY_DSN`, `METRICS_OWNER_TOKEN`
- Never place wallet keys, CDP keys or `.env.local` in the public repository or documentation

## Pre-publish checklist

1. Create a clean git repository. Do not commit `data/practice-v1.json`, `data/direction-v1.json`, `.env.local`, encrypted wallet keystores, local logs or Hackathon key documents.
2. Publish either the sanitised repository or a single public documentation page. `docs/PUBLIC-TECHNICAL-OVERVIEW.md` is written for public use.
3. Deploy the production service with a persistent disk.
4. Verify in a signed-out browser and on a phone off Wi-Fi:
   - `/` loads the chart-first specialist aerospace homepage
   - `/api/health` returns `ok`
   - `/api/public-metrics` returns only aggregate counters
   - `/api/market/registry` shows Space, Aviation and Related classification
   - no unrelated technology stock appears in the homepage watchlist
5. Confirm the exact public product URL, documentation URL and metrics URL:
   - product: `https://<host>/`
   - technical docs: public rendered copy of `docs/PUBLIC-TECHNICAL-OVERVIEW.md`
   - analytics evidence: `https://<host>/api/public-metrics`
6. Only then record the final demo and complete the form personally.

## Explicitly not approved by this plan

- public Base Sepolia contract broadcast
- real-money or Base Mainnet transactions
- posting to X
- automated form submission
- exposing owner-only `/api/metrics`, raw logs, wallet files, credentials or local user data

## Operational notes

The application can run with local durable JSON storage. MongoDB is optional for analytics/intelligence durability. The BTS summary is small and included in application data; absent data must degrade to unavailable rather than substitute fixtures. Public Base Mainnet reads are read-only `eth_call` market checks. The optional Base Sepolia settlement panel is disabled until a separately approved public contract exists.
