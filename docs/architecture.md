# Hold Short architecture

This document describes the implemented real-data research, virtual-practice and optional Base Sepolia practice-settlement release candidate. The [implementation review](RELEASE-REVIEW.md) remains the acceptance register and historical audit trail. The application has a React and TypeScript client built by Vite and a Node.js server. A static copy of the client alone cannot supply market data, sign reference terms or persist decisions.

## System boundaries

```mermaid
flowchart TD
  U["Desk, Market & Practice, Activity"] --> API["Node API"]
  OPS["FAA, aviation weather, BTS, Launch Library"] --> E["Dated observations"]
  E --> R["Versioned assessment"]
  BASE["Base Mainnet and Coinbase catalogue"] --> Q["Validated size-specific estimates"]
  Q --> R
  R --> X["Source-linked explanation"]
  X --> API
  R --> H["Research history and later evaluation"]
  H --> API
  Q --> P["Virtual portfolio and no-action comparison"]
  API --> P
  Q --> S["Base Sepolia signed reference terms"]
  W["User test wallet"] --> C["HoldShortPractice contract"]
  S --> C
  USDC["Official Circle Base Sepolia test USDC"] --> C
  R --> D["Canonical report and digest"]
  D -.-> T["Base Sepolia EAS read-only simulation"]
```

The browser requests estimates and reviews virtual or test practice orders. The server calculates prices, records decisions, controls persistence and signs only exact testnet reference terms. It never signs user transactions. The connected wallet signs approvals and settlement transactions. Base Mainnet is read-only reference data; settlement practice is Base Sepolia only.

## Operational evidence

1. `server/providers.ts` and `server/cache.ts` fetch and share upstream observations. Retain source and observation times. Mark stale and unavailable data explicitly.
2. `server/launchWatch.ts` tracks Launch Library revisions by provider and launch ID. Compare the same mission across revisions. If it disappears, its outcome is unknown. A later recovery supersedes an unresolved warning for that mission.
3. `server/bts.ts` and `forecast.ts` separate dated historical frequency from future authorised flight-specific records. Use the flight's own origin-local scheduled time. Missing aircraft positions cannot prove cancellation. Unsupported flight rows are hidden in this release.
4. `server/direction.ts` is responsible for the outlook. `server/subq.ts` may explain validated evidence. Its absence leaves the same facts, citations and conclusions available. It cannot enter orders or create prices.
5. First-screen evidence requests settle independently. A slow airport provider must not block the verified market price or make the first screen appear broken.

## Two separate baselines

**Event analysis** asks how the market has moved since an event. A pre-event observation needs a reliable source event time and a genuinely earlier quote. Otherwise say “since first observed”. Compare fixed one-token sell estimates on the same route. A directional watch requires a verified material development and two distinct post-event observations at least five minutes apart beyond the documented noise threshold. A delay alone is insufficient.

**Forecast evaluation** starts when a call is issued. Save the fresh issuance estimate separately from the event comparison. Freeze instrument, amount, route, block and hash, evidence revision, rule version, neutral band, direction and due time. At 60 minutes, use the first equivalent verified quote in the following five-minute window. Record hit, miss, flat or unavailable. Keep pending evaluations visible. An example bearish call issued at 90 and evaluated at 94 is a miss outside the neutral band, even if the earlier event comparison started at 100.

A bounded sampler collects observations independently of visits, respects provider limits and resumes pending work after restart. Repeated views of one cached block cannot become distinct observations. Preserve the ledger when paginating results. Keep invalid earlier scores identifiable.

## Market reads

`server/baseMarket.ts` uses a viem public client on chain 8453. Match the approved token address, decimals, pool factory, pair order and tick spacing. Both quotes share a pinned block number and hash. Compare the exact selected quantity.

| Estimate | Aero Metaquoter call | Returned value |
| --- | --- | --- |
| Buy Q tokens | `quoteExactOutputSingleV3(pool, USDC, Qraw, 0)` | Required USDC input |
| Sell Q tokens | `quoteExactInputSingleV3(pool, token, Qraw, 0)` | Expected USDC output |

Use integer units. Refuse partial results, inconsistent providers, reorgs, expired blocks and invalid values. A second provider timing out is distinct from conflicting evidence. An estimate expires no later than 30 seconds after its block timestamp. No fallback to the last reference price. Cache shared reads by chain, route, block, amount and side with bounded eviction.

## Virtual portfolio and decision comparison

`server/practice.ts` owns anonymous practice periods. Start with virtual cash only. A single-use ticket binds the session, period, selected asset, side, quantity, price, expiry and block. Revalidate the quote, inventory and funds before committing an order. Serialize changes to the same backing store across sessions and processes. An atomic file rename alone cannot prevent a lost update from concurrent readers.

Use weighted average cost. Value open units at a fresh full-size sell estimate. Missing marks make totals incomplete. Compare the post-decision portfolio with the unchanged pre-decision portfolio at the same evaluation block, ending at the next decision or one hour, whichever occurs first. A bounded server sampler evaluates due periods; marks outside the bounded horizon window become unavailable rather than false one-hour results. Keep the separate price-drop exercise out of cash, positions, performance and accuracy. Cap aggregate open exercise notional against uncommitted virtual cash and release that capacity on close; do not model leverage, borrowing, margin or liquidation.

Practice mutations are idempotent. A client key is bound to the operation type and exact ticket/research identity. Replay returns the original result after restart or reset. The same key with changed intent returns structured `409 IDEMPOTENCY_CONFLICT` without mutation. Malformed storage fails closed.

## Base Sepolia practice settlement

`contracts/src/HoldShortPractice.sol` is a settlement-only practice contract. It uses the official Circle Base Sepolia test USDC at `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. It does not mint stock tokens, represent real shares or create transferable positions. Positions are internal contract accounting records only.

`server/testnet.ts` recomputes genuine Base Mainnet reference terms and signs a typed-data quote with the isolated incident-verifier test key. The quote binds wallet, asset ID, side, exact units, exact test-USDC amount, reference chain/block/hash, nonce, position generation, issue time and expiry. Reuse of an order ID or nonce is impossible. A full close increments position generation, invalidating old authorisations.

The user wallet performs exact approval and settlement. The interface persists pending operation state before opening the wallet, blocks blind replacement while an operation is unresolved, validates chain 84532 and the expected wallet, verifies mined calldata and reconciles exact `TradeExecuted` plus test-USDC transfer events by order ID. Manual transaction-hash recovery is available when a wallet never returns a hash.

`scripts/testnet-practice.ts` is the approval-gated deployment/rehearsal runner. Preflight is read-only. Broadcast requires an exact recomputed approval hash covering immutable constructor arguments, asset ID, bytecode/source/attributed deploy-data digests, reserve, fee ceilings, spending ceiling and operation list. Journaled incomplete operations recover the original signed transaction where safe; mismatches, reverts and uncertain states fail closed. Every submitted transaction carries exactly one Builder attribution suffix.

## Evidence and state

`server/easProof.ts` prepares a deterministic report and Keccak-256 digest. Local recomputation detects changes relative to a trusted digest. A read-only simulation against the existing EAS service on chain 84532 neither records a timestamp nor proves accuracy. No signature or transaction is required for this research proof.

Local direction, launch, practice and quote-nonce data use files under `HOLDSHORT_DATA_DIR`, defaulting to `data/`. Optional MongoDB integration for other app records does not make those files shared across instances. Keep one writer until shared transactional storage is verified. Exclude runtime state, tickets and secrets from publication. See [trust boundaries](threat-model.md).

## Active API map

- Operational data uses `/api/desk`, `/api/flights`, `/api/bts` and `/api/spacex/launch`.
- The allowlisted registry uses `/api/market/registry`; per-asset snapshots/quotes use `/api/market/asset` and `/api/market/asset/quote`.
- Compatibility reads for the primary asset remain at `/api/market/spcxc` and `/api/market/spcxc/quote`.
- Research uses `/api/research/spcxc` and `/api/intelligence/briefing`.
- Practice state uses `/api/practice` with `/start`, `/quote`, `/order` and `/reset` actions.
- Testnet status, signed review and reconciliation use `/api/testnet/status`, `/api/testnet/quote` and `/api/testnet/reconcile` after separate deployment approval.
- Proof preparation and checking use `/api/proof/prepare` and `/api/proof/verify`.
- Retired synthetic incident, Protection, demo and old mock-contract routes return 410.
