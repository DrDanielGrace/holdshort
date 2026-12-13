# Hold Short test report · current release candidate

The cancelled mock-contract report is preserved at [contract-archive/TEST-REPORT.md](evidence/contract-archive/TEST-REPORT.md). It does not validate this real-data product. No public Base Sepolia deployment has been broadcast.

## Automated regression suites

- Application: `npm test` — **10 files, 100 tests passed** (`evidence/test-final-all.log`).
- Contracts: `forge test` — **30/30 passed** (`evidence/contract-final-all.log`). This includes **7/7 `HoldShortPractice` safety tests** covering order-id reuse, generation invalidation, wrong signer/sender/side/expiry/partial close, reserve protection, insufficient balance/allowance atomicity and wrong-chain rejection. The other suites are archived development-only contracts and are not runtime dependencies.
- Typecheck and production build: passed (`evidence/build-final.log`). Final bundle: main JavaScript **284.32 kB / 85.80 kB gzip**, lazy testnet wallet chunk **61.40 kB / 20.35 kB gzip**, CSS **18.45 kB / 4.83 kB gzip**.

## Idempotency and recovery evidence

- Supplied regression file `HOLD-SHORT-RETRY.test.ts` was integrated without weakened assertions as `tests/idempotency.test.ts`: **6/6 passed**.
- Changed intent with the same key now returns structured HTTP **409 / `IDEMPOTENCY_CONFLICT`** and causes no second mutation (`evidence/http-idempotency-conflict.json`).
- Browser reload/retry evidence shows the same key recovered, exactly one matching ledger entry and zero console errors (`evidence/browser-idempotency-final.log`).
- Concurrent separate processes requesting the same testnet quote coalesced to the same order ID and quote nonce; no second independently usable authority was created (`evidence/testnet-concurrent-quote-lock.json`).
- Deployment manifest loss recovered the original journaled contract and completed journey without a second deployment (`evidence/testnet-manifest-loss-recovery.json`).
- Fork crash recovery after a broadcast buy recovered the same transaction hash with no nonce increase (`evidence/testnet-crash-after-broadcast-recovery.json`). A completed fork journey rerun returned the original evidence instead of trading twice (`evidence/testnet-practice-fork-idempotent-rerun.json`).

## Isolated Base Sepolia fork rehearsal — not public proof

A complete local Anvil fork rehearsal passed: deploy, exact 10-test-USDC reserve funding, exact approval, genuine-market-priced buy, full sell, zero final allowance, closed position and reserve spread accounting. Independent verification confirmed successful receipts, exact Builder attribution once per submitted transaction, final chain state and absence of those rehearsal transactions from public Sepolia (`evidence/testnet-fork-independent-verification.json`).

Fork transaction hashes are rehearsal evidence only. They are intentionally absent from public Base Sepolia and must not be presented as public deployment or trading proof.

## Live product and browser verification

- Release smoke: all checks passed, including retired-route 410 responses and compressed immutable static assets (`evidence/smoke-final.log`).
- Browser journey: **28/28 passed** (`evidence/browser-release-journey.json`), covering rapid asset switching, stale/expired quotes, immutable tickets, invalid amount recovery, offline/online state, keyboard navigation, virtual long buy/sell, price-drop open/close and unchanged cash.
- Responsive matrix: **24 screenshots**, zero horizontal overflow and zero browser console errors (`docs/screenshots/final/metrics.json`).
- Seven enabled assets returned live matched two-provider quotes in the earlier final market verification (`evidence/seven-asset-demo-fixes.json`); RKLBc and ASTSc remain watch-only.
- Performance after fixing slow airport evidence blocking market paint: slow mobile first usable **1.344s fresh / 1.927s warm**; desktop **94ms fresh / 84ms warm** (`docs/evidence/browser-performance-2026-12-12T22-16-44-621Z.json`). Warm mobile remains dependent on live upstream evidence timing.
- Secret scan: **373 files, 0 findings** (`evidence/secret-scan-final.log`). Production dependency audit: **0 vulnerabilities**.

## Not proved or explicitly limited

- No public contract deployment, public buy/sell journey, public hosting, X post or form submission has occurred.
- Wallet recovery can reconcile an exact user-supplied transaction hash. If a wallet broadcasted but never returned a hash, automatic blind replacement remains disabled; manual recovery is required.
- No completed real one-hour directional outcome existed at verification time, so no accuracy claim is made.
- SubQ authentication/model list were verified, but live completion timed out in earlier verification; the bounded deterministic fallback is the proved path.
- Sentry delivery and AirLabs flight-level data remain unproved/disabled.

## Specialist aerospace UI correction — 12 December 2026 late evidence

- Automated suite after correction: **10 files / 101 tests passed**.
- Production build and typecheck passed; final bundle remains CSP-compatible with no inline bootstrap script.
- Browser journey: **28/28 checks passed**, now asserting the specialist Space/Aviation/Related grouping, hidden unrelated technology stocks, watch-only aerospace states, fractional SPCXc quote recovery, expiry handling and practice accounting.
- Release smoke: all checks passed, including the new privacy-safe `/api/public-metrics` aggregate endpoint.
- Dark/light desktop and mobile browser inspection: no horizontal overflow and no console errors. Evidence: `evidence/theme-terminal-inspection.json`; screenshots in `docs/screenshots/final/`.
- Direct market verification evidence: `evidence/aerospace-market-verification.json`. SPCXc had a complete two-way quote; RKLBc/ASTSc are watch-only because buy-side verification failed; PLc/FLYc/AALc/UALc/LUVc/BAc/ACHRc had no verified pool in the integrated factory at checked tick spacings, so no price is displayed.
- Latest honest performance measurement with chart + resolved real quote + action visible: slow mobile fresh about **2.62s**, warm about **1.82s**; desktop fresh about **0.99s**, warm about **0.50s**. Live read-only blockchain quote latency is included; figures vary with public RPC conditions. Evidence: `docs/evidence/browser-performance-2026-12-12T22-49-16-778Z.json`.
- Secret scan after documentation update: **392 files / 0 findings**.
- Browser idempotency after the terminal redesign: pending intent persisted across reload, duplicate recovered, exactly one ledger effect, zero console errors.
- Responsive visual matrix after the specialist correction: **24 screenshots, zero horizontal overflow, zero console errors**.
- Contract suite rerun: **30/30 tests passed**. At that pre-deployment checkpoint no public deployment was claimed; the separately approved deployment and independently verified testnet journey are documented in the final addendum below.


## Approved Base Sepolia deployment addendum · 00:46 WAT

Daniel explicitly approved hash `edc5792d1bee6543a8596444b535baa4b6f6f84f5b704c3f5dc07e9cdf4a8b85`. The exact approved testnet-only sequence completed successfully on Base Sepolia `84532`; no mainnet write or real-money action occurred.

- Contract: `0x96E710Ac51F2f7F87CE3f1352A9aafdC0c14b306`
- Deployment: `0x42899e33a8ff173bb75533a71e13cb468560f08b94441d8da120a6905649e18f`
- Exact 10 test-USDC reserve: `0x770e92ad9d6c1e869df64989d058194f7552e27f9423f14491deb19c469f7a20`
- Exact 1.447292 test-USDC approval: `0xbad27b24f2294b8d86356503249a6294621626b4565fb9c373cb185ae71918cf`
- 0.01 SPCXc practice buy: `0x2f1651a3b6f5d6fc99287abe09dc6faf5c009b84a08e2c40dbc8918478752bfa`
- Full practice sell: `0x0ac3ea9c9b0db19b99d90c58a04dace4e519967868c7de494aab418acd8a0e11`

Independent public RPC verification passed every check: successful receipts, exact contract address, exact reserve/approval/buy/sell events and token transfers, Builder Code suffix exactly once on every transaction, final allowance zero, position closed, open principal zero, and reserve surplus `10.000459` test USDC. Evidence: `evidence/sepolia-public-journey-independent-verification.json`. The `0.000459` test-USDC difference is the genuine market spread cost of the practice round trip, not a fee or profit claim.

The production signer is a new valueless testnet-only key generated directly on the VPS and protected as a systemd host-encrypted credential. It was never printed or copied; Mac custody keys were not uploaded. This mitigates key-copy risk but does not make a root compromise impossible. The contract and transactions remain test-only evidence, never user traction.
