# Hold Short — reuse record (new work vs borrowed)

Rules require recording reused components separately from new work. Both sibling repositories were inspected at the revisions named in the brief; neither was modified.

## Inspected (patterns borrowed, ideas rewritten — no verbatim code copied into `src/` or `server/`)
- **SkyBurn @ 2d564e2** (`../skyburn/server/aerospace.ts`, `server/index.ts`, `src/`):
  - Borrowed *ideas*: per-sector TTL caching (here: single-flight coalescing cache with upstream counters), haversine/bearing helpers (rewritten in `src/lib/airports.ts`), ADS-B display-only treatment with the 25-aircraft airborne cap (documented, off by default).
  - Deliberately **not** reused (bugs fixed): unknown-airport → Heathrow default (here: `getAirport` returns null and the API rejects unknown codes with 400); weather failures returning zeros (here: missing = null/unknown everywhere).
- **VeriMint-Aevum @ 7fac5f8** (`../verimint-aevum/contracts/src/AgentLicenseMandate.sol` + tests):
  - Borrowed *patterns*: owner-only mandate control, pause vs revoke separation, expiry checks, replay prevention via consumed authorisation, non-reverting `preview*` view mirroring execution checks, typed errors + events (including the `RuleRevokedEvent` naming pattern). The licence-purchase routing itself was **not** reused. `HoldShortPolicy` was a cancelled developer-only mock experiment and is not part of the release runtime.

## Vendored libraries (under their own licences, not new work)
- `contracts/lib/openzeppelin-contracts` (v5.0.2, MIT) and `contracts/lib/forge-std` (MIT/Apache-2.0) — copied from the sibling's already-vendored libs; see `contracts/lib/*/LICENSE`.
- npm dependencies pinned in `package.json` + `package-lock.json`: react, react-dom, vite, typescript, vitest, tsx (MIT), viem 2.58.13 (MIT), ox 1.10.4 (MIT).

## Project work and its history

The project includes a React client, data adapters, the historical BTS importer, research logic, market quotes, practice accounting, evidence preparation, tests and documentation. The market protocol and source feeds are external services. Credit the data providers, original authors and their licences. See [source boundaries](entitlements.md).

Earlier work also included mock contracts, funding tools and an isolated chain rehearsal. Those experiments are preserved only under `dev-legacy/`, `dev-scripts/` and historical evidence directories; they are excluded from the release runtime and journey. The [original brief](../BUILD-BRIEF.md) is retained as a historical document. Before submitting, describe which functions are working in the actual build and which were extensions of prior work.
