# Trust boundaries and release checks

These are requirements verified for the current candidate, not blanket claims of production readiness. See the [review register](RELEASE-REVIEW.md) and [audit](AUDIT-REPORT.md).

| Boundary | Expected behaviour | Acceptance check |
| --- | --- | --- |
| Browser to server | Treat quantities, asset selections, tickets, keys and cached pages as untrusted. Validate the anonymous session, request origin and action. | Wrong session, duplicate submission, expiry or changed terms cannot change balances. |
| Idempotency | Bind a key to operation type and exact intent. Replay returns the original result; conflicting reuse is structured 409 without mutation. | Supplied retry tests, HTTP conflict evidence, reload recovery and restart checks pass. |
| Shared storage | Commit a practice period and ledger entry together. Protect other sessions and previous periods. | Concurrent users/processes, interrupted writes, reset, reload and restart are exercised in isolated data. |
| Quote nonce storage | Allocate signed testnet authorities under cross-process lock; malformed state fails closed. | Concurrent processes coalesce to one order ID/nonce; unreadable stores refuse signing. |
| Market providers | Allowlist the network, provider and pool. Reject inconsistent or stale evidence. | A disagreement blocks the quote even when one provider returns a plausible price. |
| Research engine | Bind each outcome to the frozen issuance snapshot and method. | Recovery clears stale warnings. A missed observation stays unavailable. |
| AI and telemetry | Use validated source IDs. Keep secrets, private portfolio details and addresses out of model requests, analytics, shared caches and error reports. | Redacted logs, public errors, builds and telemetry are checked with synthetic test values. |
| Wallet boundary | The server never holds or uses a user wallet key. The user wallet signs approvals and settlement. | Connected account, chain ID, exact calldata, events and transfers are verified before completion. |
| Attestor key | Use the isolated encrypted incident-verifier test key only to sign exact reference terms. | Contract attestor must match; wrong signer/sender/side/expiry/generation tests revert. |
| Approval boundary | Never leave unlimited test-USDC approval. Exact approval is keyed to the signed order; stale allowance resets to zero first. | Final allowance is zero in fork rehearsal and wrong allowance/balance tests revert atomically. |
| Deployment approval | Read-only preflight first; exact immutable approval hash required before broadcast. | Changed inputs invalidate approval in regression tests; missing/incorrect hash refuses broadcast. |
| Transaction recovery | Never blindly replace an in-flight or uncertain transaction. | Same-hash recovery, no nonce increase, manifest-loss recovery and completed-journey rerun evidence pass. |
| Builder attribution | Exactly one approved Builder suffix on every submitted transaction. | Calldata, signed transaction and independent receipt verification enforce exact count. |
| Resource usage | Limit per-session and total provider usage, coalesce identical reads and bound retained entries. | Controlled local-provider load tests; public RPC endpoints are not stress-tested. |
| Market proof | Separate hashes, timestamp simulations, third-party receipts and the user's ledger. | A changed report fails comparison. No read-only call appears as a confirmed transaction. |

## Publication boundary

Serve only build assets and intended APIs. Never publish the workspace root, private environment files, local runtime stores, practice sessions, encrypted wallet custody, Keychain material, signing tools, backups or raw provider logs. Browser code is visible. Never rely on hidden controls for access control.

Archived mock contracts and funding scripts remain development history outside the active web runtime. The active testnet path is limited to `HoldShortPractice`, official Circle Base Sepolia test USDC and explicit approval-gated scripts. Base Mainnet remains read-only. No real funds or mainnet writes are authorised.

Local JSON files do not support independent multi-instance writers without coordination. A second instance needs verified shared transactional storage and quota strategy. A local build does not establish production readiness.
