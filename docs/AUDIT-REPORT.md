# Hold Short release audit · 12 December 2026

This is the current real-data release-candidate audit. The cancelled mock-contract audit is preserved at [contract-archive/AUDIT-REPORT.md](evidence/contract-archive/AUDIT-REPORT.md) and does not describe this product. **No public deployment has been broadcast.**

## Scope verified

- Real operational inputs with explicit unavailable states; no synthetic flight or incident substitution.
- SpaceX directional research with issuance-time scoring, stale-evidence handling, restart recovery and bounded outcome windows.
- Seven enabled tokenized-stock practice instruments through the allowlisted Base Mainnet registry; RKLBc and ASTSc are watch-only.
- Server-bound virtual practice tickets, long accounting, separate no-leverage price-drop exercises, idempotency, cross-process write protection and no-action comparisons.
- A new `HoldShortPractice` Base Sepolia settlement contract in `contracts/src/HoldShortPractice.sol`, plus isolated encrypted test-key custody, server-signed exact reference terms, journal-based transaction recovery and an approval-hash deployment gate.
- Canonical research proof and Base Sepolia EAS simulation-only status. No public timestamp or mainnet write.

## Results

| Check | Result | Evidence |
| --- | --- | --- |
| Application tests | 10 files, 100 tests passed | `evidence/test-final-all.log` |
| Contract tests | 30/30 passed, including 7/7 HoldShortPractice tests | `evidence/contract-final-all.log` |
| Typecheck/build | Pass; main JS 284.32 kB / 85.80 kB gzip, lazy wallet chunk 61.40 kB / 20.35 kB gzip | `evidence/build-final.log` |
| Release smoke | All checks passed | `evidence/smoke-final.log` |
| Browser journey | 28/28 checks passed | `evidence/browser-release-journey.json` |
| Viewport matrix | 24 screenshots, zero overflow/console errors | `docs/screenshots/final/metrics.json` |
| Browser idempotency | Reload recovered same intent; exactly one ledger effect | `evidence/browser-idempotency-final.log` |
| HTTP conflict | 409 `IDEMPOTENCY_CONFLICT`; no second mutation | `evidence/http-idempotency-conflict.json` |
| Cross-process quote lock | Concurrent processes returned same order ID/nonce | `evidence/testnet-concurrent-quote-lock.json` |
| Fork deployment rehearsal | Full buy/sell round trip passed on isolated fork only | `evidence/testnet-practice-fork-journey.json` |
| Fork crash recovery | Same transaction hash recovered; no nonce increase | `evidence/testnet-crash-after-broadcast-recovery.json` |
| Manifest-loss recovery | Original contract/journey recovered; no duplicate deployment | `evidence/testnet-manifest-loss-recovery.json` |
| Public read-only preflight | Chain 84532, balances sufficient, no existing manifest; approval hash regenerated | `deployments/base-sepolia-practice-preflight.json` |
| Secret scan | 373 files, 0 findings | `evidence/secret-scan-final.log` |
| Dependency audit | 0 production vulnerabilities | `npm audit --omit=dev` |

## Deployment safety properties now enforced

- The approval hash is recomputed from immutable deployment identity: exact constructor arguments, asset ID, creation/deployed bytecode digests, source digest, attributed deploy-data digest, reserve, spending ceiling, fee ceilings and operation list. Volatile nonce, gas and market prices are outside the identity, but spending ceilings remain immutable.
- `preflight` is read-only. A public journey cannot run without `--approved-hash=` exactly matching the recomputed hash.
- Before each signature the exact chain, signer, recipient, value and attributed calldata digest are journaled. In-flight or reverted operations fail closed rather than being blindly replaced.
- Every submitted transaction must carry exactly one Builder attribution suffix for `bc_nbogl00z`.
- Exact approvals are keyed to the signed order. Stale nonzero allowances are reset to zero first; unused approval is reset after a buy.
- Quote nonces are allocated under a cross-process file lock, malformed stores fail closed, and repeat requests reuse one unexpired authority instead of creating competing signatures.
- Existing manifests, deployment journals, receipts, runtime bytecode, attestor, token, asset ID and maximum position size must agree before an existing deployment is reused. Journal/manifest disagreement requires manual recovery.

## Important boundaries

- Base Mainnet market data is read-only reference data. Settlement practice is Base Sepolia test USDC only. No real-money order, mainnet write or custom token is part of the release.
- Price-drop exercises are simplified directional simulations. They exclude financing, margin, liquidation, ordering and network costs and remain separate from portfolio performance.
- The server never signs user transactions. It signs exact reference terms with the isolated attestor key; the connected wallet signs approvals and settlement transactions.
- Fork rehearsal transactions are not public proof. Public deployment requires Daniel's explicit checkpoint approval.
- Local JSON persistence is appropriate for this single-instance candidate, not independent multi-instance production writers.

## Remaining limitations

- No completed real one-hour directional outcome existed at verification time; no accuracy claim is made.
- SubQ live completion is not proved; the deterministic fallback is proved.
- Sentry delivery and AirLabs flight-level data are unproved/disabled.
- If an external wallet broadcasts but never returns a hash, manual hash recovery is required; the UI correctly blocks blind replacement.

## Publication boundary

Do not publish `.env.local`, `data/`, `.verify-data/`, `.bench-data/`, `.quoteperf-data/`, encrypted wallet custody directories, Keychain material, signing tools, local screenshots containing private state, `dev-legacy/` or `dev-scripts/` as product runtime. Public contract addresses and transaction hashes may be published only after the separately approved real public deployment completes and is independently verified.
