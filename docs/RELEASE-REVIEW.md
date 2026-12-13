# Release review · 12 December 2026

**Decision at 19:10 WAT: pending fixes.** This is a review of a moving local checkout. The latest brief describes acceptance criteria. It does not certify the implementation. Recheck against the build being submitted. No production release or publication is implied.

## What changed in the assignment

| Earlier plan | Current release |
| --- | --- |
| Claim custom tokens, arm a rule and trigger a mock sale | Read Base Mainnet, review a research outlook and make a virtual decision; a separately approval-gated Base Sepolia test settlement path was added later. |
| SpaceX as the single practice case, then a separate expansion request | SpaceX research plus six additional practice targets through one validated registry. |
| Simplified short positions could affect portfolio performance | Separate price-drop exercise. Portfolio cash and research scoring must be unchanged. |
| A price move around a news event and a later outcome shared a baseline | Store the event comparison separately. Score only movement after the call was issued. |
| Prior demo and contract test counts as the main evidence | New release requires actual browser journeys, legacy-path removal, regression tests and measured performance on the same build. |

## Review register

The six original findings are all covered by the release brief. The statuses below describe observations, not assumptions about another worker's progress.

| Finding | Evidence at review | Required proof to close |
| --- | --- | --- |
| Forward scoring | Reproduced. In `server/direction.ts`, a bearish call at 90 scored a hit at 94 against a previous 100. | Score that as a miss. Test both directions, the neutral band and the evaluation window. |
| Direction and recovery | Reproduced. A seven-hour reschedule alone plus falling quotes triggered Bearish watch. Same-mission success left it active. | Test for no forced call, resolution of previous alerts and stale or absent evidence. |
| Market disagreement | Open by inspection. `server/baseMarket.ts` catches differing block hashes or amounts with other secondary-provider errors and returns success. | A deliberate provider disagreement blocks the quote, practice and scoring. Distinguish timeouts. |
| Retired product | Partly addressed. The demo and Sepolia APIs return 410. `src/App.tsx` still imports the simulator and renders old controls. Server paths still offer synthetic records. | Inspect the release bundle, direct navigation, refresh, empty states, API and activity. No retired flow. |
| Slow quote path | Open by inspection. The market snapshot awaits historical checks. Cache entries expire for reads but are not evicted. | Separate diagnostics, bound memory and measure cold/warm behavior and request coalescing. |
| Outdated tests | Open by inspection. Smoke checks expect a demo success and the browser script clicks Protection. | Assert the new journey and confirm old routes stay unavailable. |

## Reproduce the three focused checks

The review evaluated the pure TypeScript functions for assessment, issuance and scoring in isolation, without importing providers, opening wallets or writing product data. The inspected `server/direction.ts` SHA-256 was `1c5a50744e63929384db18052f6448f81b8cb96ef2f82a0bac8a0d20954538e4`. These figures are controlled test inputs.

1. Use one launch with status TBD. At minute 1 its scheduled time moves seven hours later. Use unit sell estimates 100, 95 and 90 at minutes 0, 5 and 10, with a five-basis-point gap. There is no separate material event. The assessment at minute 10 wrongly produced a bearish call.
2. Append a Success status for the same launch at minute 11. The old warning incorrectly persisted.
3. Evaluate the original call at minute 70 with a price of 94. A rise from 90 to 94 contradicted the bearish call, yet the scorer used 100. After fixing issuance eligibility, seed a separate valid bearish call for this regression so the scoring test cannot pass by skipping issuance.

## Additional checks for this build

- In `server/practice.ts` the sampled short close credits virtual cash and realized profit. Split the exercise from the portfolio and check that opening and closing leave those totals untouched.
- Test two distinct sessions updating the same file while quote reads overlap. Per-session locks alone do not isolate concurrent changes to a shared file. Verify both histories survive restart.
- The observed research route samples on request. Verify unattended sampling and recovery of pending calls. A cap on displayed rows must not discard the underlying calls.
- Test a real read-only quote for each enabled instrument. The inspected adapter is SpaceX-specific. The saved multi-market evidence is from independent checks, not proof of seven working screens.
- Confirm provider rights, safe diagnostic output and data exclusions before any public source upload.

## Marking a later revision ready

Append the date, revision or source digest, checks run, evidence paths and remaining exceptions. Keep this historical review intact. Never replace a failed check with a checkbox or counts from the old contract demonstration. See the [release checklist](SUBMISSION-CHECKLIST.md).

## Release-candidate resolution addendum · 20:37 WAT

The historical findings above were preserved. The current candidate was rechecked after the fixes. Relevant source digests at this review point: `server/direction.ts` SHA-256 `f0757dcf7367ecd4cb06ad3fcc5fb9d2e25ea577448e6ba24c5a6675244e4873`, `server/practice.ts` `8e80ba40c5ed3ca30ad28cf91c4a28ada0c32787c42269124fba06de610cf316`, `server/baseMarket.ts` `7d62ccb6af951f75930e686707244b7dc72b3a38f1a0de3365e26dee486d779d`, `src/App.tsx` `1c0fdc83b80a9756f084737d04533ad17b5ef2d42a7cde28611ef90271027dd7`.

| Finding | Current result |
| --- | --- |
| Forward scoring | Closed for the controlled regressions. `tests/direction-release.test.ts` passes 5/5, including bearish issuance 90/outcome 94 as a miss, exact neutral-band handling and minutes 60–65 evaluation. |
| Direction and recovery | Closed for the controlled regressions. Seven-hour TBD movement alone does not issue persistent bearish direction; same-launch success supersedes the warning. |
| Market disagreement | Closed by production-tested fail-closed validators in `tests/market-release.test.ts` (4/4). Conflicting block hashes, amounts, chain or pair throw dispute errors; secondary timeout remains unavailability. |
| Practice accounting | Closed by `tests/practice-release.test.ts` (7/7) and `evidence/browser-release-journey.json`. Price-drop open/close leaves cash and portfolio performance unchanged; concurrent sessions, duplicate tickets, expiry and restart are covered. Zero-quantity residues are no longer exposed as holdings. |
| Retired product | Closed for the active runtime. Retired paths return 410 in `evidence/release-smoke-final.txt`; `evidence/runtime-import-graph.json` has no legacy mock/Sepolia/fixture modules. Legacy material is preserved under `dev-legacy/`, `dev-tests/` and `dev-scripts/`, outside the runtime. |
| Slow quote path | Closed with measurements. Historical checks are outside the hot path, stable metadata is cached with expiry while dynamic pool state is rechecked, cache entries are bounded/evicted, and obsolete browser fetches are aborted. `evidence/quote-performance-final.json` shows GOOGLc cold stable-metadata validation 1516ms versus 454ms with warm metadata; `evidence/api-cache-benchmark-final.json` shows 100 concurrent controlled readers coalesced to one upstream call and warm p95 1.8ms. |
| Outdated tests | Closed. Active suite is 8 files/67 tests. Smoke asserts the release journey and retired-route 410s. Browser evidence is `evidence/browser-release-journey.json` (16 checks) and `docs/screenshots/final/metrics.json` (24 shots, no overflow/console errors). |

Remaining honest exceptions: no qualifying real directional call had completed a one-hour outcome at verification time, so no accuracy claim is made; flight-specific rows remain hidden because AirLabs is not enabled/authorised; optional SubQ/Mongo/Sentry were disabled for the isolated verification run and therefore only fallback behavior was proved; local JSON persistence remains single-instance. These are scope/operational gaps, not fabricated data.


## Release-candidate resolution addendum · 21:17 WAT

The historical review and the 20:37 WAT addendum are preserved unchanged above. This addendum describes the exact final local candidate after additional independent scrutiny. Relevant source digests are saved in `evidence/final-source-digests.txt`; key values are `server/direction.ts` SHA-256 `09be13a2e3e6ed895d60a82332037e75de146c1b90dea879caa5ecf8fd63eec2`, `server/practice.ts` `6b62c0778d3a5e7e0c4074e9ea0006deba089831e7922617d6c2d5653cd17090`, `server/baseMarket.ts` `7d62ccb6af951f75930e686707244b7dc72b3a38f1a0de3365e26dee486d779d`, `server/index.ts` `e07b8c088cead0ea3e774071cc7611e21f7971ce295513335ebcddbd67e9c8e8`, `server/subq.ts` `14aafd518eab0be7632195fc255a4ee13ea4e43c8b1d070b58a63eaa74564698`, `server/database.ts` `f7fb04f43b7cefa54811e13f92501c4d8249c0b058d23fedf11fc8225721faca`, `src/App.tsx` `8643d318ab96d272a829c4b285edf98aafa6396fa47cfd88e753d93060992bd8`.

### Additional defects found after 20:37 WAT and fixed

- **Practice leverage edge:** repeated price-drop exercises could each pass against the same unchanged cash. Aggregate open exercise notional is now reserved against uncommitted virtual cash across all assets; long buys cannot spend that reserved capacity; closing releases it. Cash, holdings and portfolio performance still do not change. Covered in `tests/practice-release.test.ts`, including multi-asset aggregation and close-then-reopen.
- **Unreliable event baselines:** first local tracking no longer imports older market history from before Hold Short observed the event. Reliable pre-event comparison remains separate. Covered in `tests/direction-release.test.ts`.
- **Stale operational evidence:** old or absent launch confirmation is unknown, not neutral. A live verification regression where routine evidence incorrectly became insufficient was also fixed and tested.
- **Late what-if outcomes:** a one-hour comparison can no longer be priced hours later and presented as a one-hour result. A bounded server sampler evaluates due periods; marks outside the bounded horizon become unavailable. Full-close portfolios use one common pinned block.
- **MongoDB startup defect:** invalid explicit `_id` index specifications prevented the optional Atlas connection. They were removed; final health shows MongoDB configured and connected.
- **Briefing hang:** SubQ completion attempts are hard-bounded and timeout is not immediately retried, so the deterministic evidence fallback responds instead of a mobile request hanging for two long provider attempts. SubQ authentication and model availability were verified; live completion itself still timed out and is not claimed.

### Final verification evidence

| Check | Final result |
| --- | --- |
| Automated suite | 8 files, **74 tests passed** (`evidence/test-final.log`) |
| Typecheck/build | Passed; JavaScript 259.64 kB / 78.96 kB gzip, CSS 12.91 kB / 3.44 kB gzip (`evidence/build-final.log`) |
| Release smoke | All checks passed on the exact final server (`evidence/release-smoke-final.txt`) |
| Browser journey | 16/16 passed; price-drop cash unchanged (`9999999386` before/after in the final recorded run) (`evidence/browser-release-journey.json`) |
| Viewport matrix | 24 screenshots, no horizontal overflow, no console errors (`docs/screenshots/final/metrics.json`) |
| Seven assets | 7/7 live two-way quotes matched second-RPC checks (`evidence/seven-asset-live-quotes.json`) |
| Live spot-check | Research signal “No material change”; SPCXc 20-token quote at Base block 69581126 matched cross-check; sell `2902.349666`, buy `2904.670677` USDC at capture time (`evidence/final-local-spotcheck.json`) |
| Performance | slow mobile 1.10s fresh / 1.22s warm; desktop 88ms fresh / 63ms warm (`evidence/browser-performance-final.json`); 100 controlled readers coalesced to one upstream fetch, warm p95 2.3ms (`evidence/api-cache-benchmark-final.json`) |
| Legacy runtime | 21 project runtime inputs, no legacy mock/Sepolia/fixture matches (`evidence/runtime-import-graph.json`) |
| Secret scan | 304 files, 0 findings (`evidence/secret-scan-final.log`) |
| Dependencies | `npm audit` and production audit both report 0 vulnerabilities |

Remaining honest exceptions: no qualifying real directional call had completed a one-hour outcome, so no accuracy claim is made; SubQ completion generation was not proved even though auth/model-list verification passed and the deterministic fallback worked; Sentry delivery was not deliberately proved; AirLabs remains disabled/unauthorised so flight rows stay hidden; local JSON persistence remains single-instance even though optional MongoDB is connected for its intended records.


## Demo-correction addendum · 21:35 WAT

The independent demo-check findings were reproduced against the 21:17 candidate and fixed without changing scope. Corrected source digests are in `evidence/demo-fix-source-digests.txt`.

- Asset/quantity changes now invalidate in-flight quote and ticket generations immediately, clear mismatched values before the debounce, bind rendering to the returned asset and exact quantity, and render only immutable ticket asset/size values. Browser transition evidence is in `evidence/browser-release-journey.json`.
- Quotes derive remaining life from server expiry with a ticking/focus/visibility re-evaluation. Expired quotes hide amounts, disable review and offer refresh. Practice tickets disable confirmation at expiry, and the server rechecks expiry again after asynchronous pinned-block validation before mutation. Regression coverage includes expiry passing during validation.
- The logo now uses `/brand/cg-mark.svg`; browser checks prove positive `naturalWidth` on Desk, Market & Practice and Activity. Internal rules, launch IDs, status IDs and machine timestamps are behind Technical evidence details. The first screen labels this as an experimental SpaceX downside watch with seven practice markets and does not claim comprehensive launch-failure detection.
- Directional watches now require a trailing run of two independent confirmations beyond the noise band at least five minutes apart, with fresh data and the latest eligible observation still supporting the watch. Controlled reversal, sustained-move and delayed-move tests pass; historical calls are not rewritten.

Final verification for this correction: **8 files / 76 tests passed** (`evidence/test-demo-fixes.log`); production build passed (`evidence/build-demo-fixes.log`); all smoke checks passed (`evidence/release-smoke-demo-fixes.txt`); browser journey passed **26/26** including transition, quote expiry, ticket expiry, logo and accounting checks; all seven enabled markets returned unexpired matched two-provider quotes (`evidence/seven-asset-demo-fixes.json`); running bundle/logo/research spot-check passed (`evidence/demo-fix-final-spotcheck.json`); secret scan passed with **310 files / 0 findings**. Remaining limitations are unchanged: no completed real one-hour directional outcome, no live SubQ completion proof, no Sentry delivery proof, AirLabs disabled, and no comprehensive launch-failure detection claim.


## Final testnet/idempotency resolution addendum · 23:25 WAT

The historical review and prior addenda are preserved unchanged above. This addendum describes the exact current candidate after the retry/idempotency release blocker, the testnet settlement redesign and final performance correction. Source digests are saved in `evidence/final-source-digests.txt`; key values are `server/practice.ts` SHA-256 `318a749a27ed5cf316a2ac27ab3c6c9ddf93449e7bc1022ddf3315890bd4bd05`, `server/testnet.ts` `38aa5755d8236ea73f1c799ac6fddccda528673e63c9a9fe439a37033514a488`, `scripts/testnet-practice.ts` `d4d65d17e0cfcb0955f74885711bd07eaeaf755e60f9d366ab71226d75aef976`, `contracts/src/HoldShortPractice.sol` `c47f6296eb39370be459b2cfb29eb961bc9e8c20966b0df9b047267b23e2e4e8`, `src/App.tsx` `2da41a2c3abd58a5448901f39549391b867e2435e72651986dfa277175d418bb`, and `src/lib/testnetWallet.ts` `abe2f31c92549bb984829bba020c837de93c305f3cf8490d379e71d4a93e2a8d`.

### New findings closed in this addendum

| Finding | Final result |
| --- | --- |
| Supplied retry failures | Closed. `tests/idempotency.test.ts` passes 6/6 without weakened assertions. Structured conflict evidence is HTTP 409 `IDEMPOTENCY_CONFLICT` with no second mutation (`evidence/http-idempotency-conflict.json`). |
| Browser retry/reload duplication | Closed. Pending intent is persisted without credentials, reload reconciliation returns the original ledger result and exactly one ledger effect is proved (`evidence/browser-idempotency-final.log`). |
| Contract replay/generation safety | Closed. `HoldShortPractice` tests pass 7/7, including order-id reuse, position-generation invalidation, wrong signer/sender/side/expiry/partial close, reserve protection, allowance/balance atomicity and wrong-chain rejection. |
| Deployment approval correctness | Closed for the reviewed defect. Approval hash is recomputed from immutable deployment identity, not another persisted preflight copy. Changed inputs invalidate approval in `tests/testnet-release.test.ts`; volatile nonce/gas/market values are outside identity while spending ceilings remain immutable. |
| Transaction recovery | Closed on isolated fork evidence. Broadcast-crash recovery returned the same hash with no nonce increase, completed-journey rerun recovered rather than trading twice, and manifest loss recovered the original contract without a duplicate deployment (`evidence/testnet-manifest-loss-recovery.json`). |
| Quote nonce race | Closed. Concurrent separate processes coalesced to the same order ID/nonce and no second independently usable authority was created (`evidence/testnet-concurrent-quote-lock.json`). Malformed quote storage fails closed. |
| First-screen performance regression | Closed. Independent evidence resolution prevents a slow airport provider from blocking the verified market price. Final measured slow-mobile first usable is 1.344s fresh / 1.927s warm; desktop 94ms / 84ms (`docs/evidence/browser-performance-2026-12-12T22-16-44-621Z.json`). |

Final verification for this revision: **10 files / 100 application tests passed** (`evidence/test-final-all.log`), **30/30 contract tests passed** (`evidence/contract-final-all.log`), production build passed (`evidence/build-final.log`), all smoke checks passed (`evidence/smoke-final.log`), browser journey passed **28/28**, visual matrix passed **24/24** with zero console errors/overflow, and secret scan passed with **373 files / 0 findings**. The complete deployment → reserve → exact approval → buy → full sell rehearsal passed only on an isolated Base Sepolia fork; those transactions are absent from public Sepolia and are not public deployment proof.

Historical pre-deployment limitation, now superseded by the Approved Base Sepolia deployment addendum below: external-wallet broadcast-without-hash requires manual hash recovery rather than automatic replacement; no completed real one-hour directional outcome exists; SubQ live completion and Sentry delivery are unproved; AirLabs remains disabled.

## Late specialist product correction — 12 December 2026

The homepage was corrected from a broad stock-terminal presentation into a specialist aerospace intelligence product. Space, Aviation and Related Companies are now separated. Apple, Microsoft, NVIDIA and Tesla quote infrastructure remains internally available for regression coverage but is hidden from the primary homepage selector. Amazon appears only as a related company because of Amazon Leo, with an explicit note that Amazon does not own Blue Origin; Alphabet appears only because of Wing.

Independent verification was performed before displaying market status. SPCXc remains the only fully enabled specialist quote market. RKLBc and ASTSc are watch-only because complete two-way verification failed. PLc, FLYc, AALc, UALc, LUVc, BAc and ACHRc are research-only because no verified pool was found in the integrated factory at checked tick spacings. The UI does not fabricate prices for them.

Regression evidence: 101/101 tests, all release smoke checks, 28/28 browser journey checks, zero dark/light overflow or console errors, secret scan 392 files / 0 findings. Public hosting and public documentation links remain unresolved because they require Daniel-approved publishing infrastructure.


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
