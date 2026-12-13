# Hold Short — data dictionary

## EvidenceObservation (`src/lib/evidence.ts`)
| Field | Meaning |
|---|---|
| `id` | Stable unique source ID used for validated citations |
| `sourceId` / `sourceUrl` | Canonical provider key and public URL without secrets |
| `providerEventId` | Provider event identifier when available |
| `entity`, `eventType` | Subject (for example Falcon 9, SPCXc or DFW) and event class |
| `summary` | Plain-English fact with source coverage stated |
| `publishedAt` | Source-published UTC time when available |
| `effectiveFrom/To`, `expiresAt` | Validity window |
| `retrievedAt` | When this system retrieved or created the record |
| `unit`, `scope`, `coverage` | Units, applicable scope and explicit non-coverage |
| `mode` | `live` \| `historical` \| `unavailable`; synthetic records are outside the release product |
| `authority` | `primary` \| `secondary` \| `derived` |
| `vehicle`, `incidentType`, `scenarioId` | Optional scope keys retained for aerospace evidence compatibility |

Times are stored in UTC and displayed with date and zone. Unknown values stay absent.

## Flight timing and status

Scheduled departure, provider estimate, actual gate departure and wheels-off are distinct times. Group codeshares by the operating leg and service date. Only authorised provider observations belong on public screens. Unsupported rows are hidden rather than replaced by samples.

## BTS aggregate (`data/bts-summary.json`, from `scripts/import_bts.py`)
- Archive: September 2026 BTS On-Time Marketing Carrier file; SHA-256 is recorded in the JSON and checked by the importer.
- `totalRecords` 630,177 across 30 dates in the verified import.
- Per group: `networkScheduleRows`, `originRows`, `originShare`, `cancelled`, `depDel15Operated`, `trainN/testN`, `trainBaseRate`, Brier scores and four-hour scheduled-local buckets.
- Target: P(depart ≥15 minutes late \| operated). Cancelled rows are excluded from the probability. One month is a feasibility/history check, not a live forecast by itself.

## Active release records

| Record | Meaning |
| --- | --- |
| Launch revision | Same provider and launch ID, observed revision, scheduled time, structured status, source update and local retrieval. The first observation cannot establish a change. |
| Directional observation | Fixed one-SPCXc two-way quote at one verified block. Distinct observations require distinct block numbers and chain timestamps. |
| Market estimate | Asset, chain, token and pool identity, side, exact quantity, block number/hash, UTC time, expiry and cross-check state. Integer strings use the token's real decimals. |
| Quote gap | Exact-size buy cost minus exact-size sell proceeds at the same block. Neither leg is a completed order. |
| Research call | Issuer, event revision, independent issuance quote and block, evidence digest, direction, neutral band, horizon and evaluation window. One basis point is 0.01 percentage points. |
| Outcome | First eligible issuance-route observation in minutes 60–65 after issue. Pending, hit, miss, flat and unavailable are separate; invalid legacy rows are excluded from valid scoring. |
| Practice ticket | Session hash, period, asset, action, exact amount, quoted cash/reference amount, block, expiry and one-use identity. It is private to the session and cannot fill twice. |
| Virtual portfolio | Starting cash, current cash, open long positions, weighted cost, realized long P&L, ledger and preserved periods. |
| Price-drop exercise | Separate simplified directional simulation. Entry uses the real sell estimate; closing uses the real buy-back estimate. It does not change cash, holdings, realized portfolio P&L or research accuracy. Financing, margin, liquidation and network costs are excluded. |
| No-action comparison | Actual post-decision portfolio versus unchanged pre-decision cash/holdings at the same evaluation block and exact remaining sizes. Ends at the next portfolio decision or one hour, whichever is first. |
| Evidence digest | SHA-256 fingerprint of canonical UTF-8 JSON. A local match proves consistency with that digest only; Base Sepolia EAS simulation does not create a public timestamp. |

## Local persistence

`data/practice-v1.json` stores anonymous practice sessions keyed by SHA-256 session hashes. `data/direction-v2.json` stores observations, calls and outcomes. `data/store.json` stores a small activity/usage feed. These files are user data, not public metrics, and must not be packaged for submission.
