# Hold Short Aerospace Intelligence — public technical overview

Hold Short checks aerospace evidence against tokenized stock market data on Base and lets a visitor test a decision against doing nothing. It is a specialist aerospace intelligence and practice-trading product, not a broker, exchange, investment adviser or real-money execution system.

## Product model

- **Real inputs:** Launch Library mission records, FAA airport status, Aviation Weather Center reports, dated US transport statistics, the official Coinbase tokenized-stock catalogue and read-only Base Mainnet pool state.
- **Market estimates:** for supported liquid markets the server checks the cost to buy and the proceeds from selling the same quantity at one pinned Base block, then cross-checks the pinned result through a second RPC provider. Estimates expire quickly and are not guaranteed fills.
- **Practice only:** guest practice uses virtual USDC. Price-drop exercises are simplified directional simulations using real entry/closing estimates; borrowing, funding, liquidation, margin and network costs are excluded and disclosed.
- **Optional test settlement:** the interface includes a Base Sepolia practice settlement panel for Circle test USDC. Following Daniel’s explicit approval of hash `edc5792d`, `HoldShortPractice` is deployed at `0x96E710Ac51F2f7F87CE3f1352A9aafdC0c14b306`. It records only simulated positions and settles only valueless test USDC; it is not a stock token, share, custody arrangement or real-money market.
- **No token launch:** Hold Short has no project token and no project liquidity pool.

## Specialist market classification

The homepage is organised into Space, Aviation and Related Companies. Unrelated technology stock quote code remains internal regression/infrastructure coverage but is not part of the primary specialist selector.

- **Space:** SPCXc, RKLBc, ASTSc, PLc, FLYc
- **Aviation:** AALc, UALc, LUVc, BAc, ACHRc
- **Related companies:** AMZNc because of Amazon Leo satellite connectivity; GOOGLc because of Wing aviation/drone delivery. Amazon does **not** own Blue Origin. Related exposure is not represented as pure aerospace exposure or an investment signal.

On 12 December 2026 the official Coinbase catalogue entries and token contracts for these priority assets were checked directly on Base. SPCXc had a verified two-way 1-token quote at the pinned block. RKLBc and ASTSc had verified factory pools but incomplete two-way 1-token quotes because the buy-side quote reverted, so they are watch-only. PLc, FLYc, AALc, UALc, LUVc, BAc and ACHRc had no verified USDC pool in the integrated concentrated-liquidity factory at the checked tick spacings, so no price is displayed for them. Dated evidence: `evidence/aerospace-market-verification.json`.

## Safety and privacy boundaries

- Base Mainnet access is read-only. The web server has no mainnet signer.
- No wallet is required for guest research or virtual practice.
- First-party analytics are aggregate product counters only: anonymous sessions, research views, quote views, practice confirmations and proof preparations. Wallet addresses, IPs, exact balances and typed questions are not collected. Public aggregate evidence is available at `/api/public-metrics` on a deployed instance.
- Owner metrics, raw logs, credentials and local data files are private.
- A research result can say “Insufficient evidence”. A schedule move alone is not presented as a failure or a price prediction.

## Verification snapshot

Current local release evidence includes 101 automated tests, production build/typecheck, release smoke checks, a 28-check real browser practice journey, dark/light desktop/mobile screenshots with no horizontal overflow or console errors, secret scanning and dependency audit. Performance is measured honestly with the chart, resolved real quote and primary action visible; latest evidence files are in `docs/evidence/`. These results are time-sensitive local-release evidence, not claims of public user traction.

## Honest limitations

- No real one-hour directional outcome has matured yet, so no predictive accuracy claim is made.
- No public users, real-money volume or project token holders exist.
- The Base Sepolia practice contract is testnet-only. Its one-time deployment/buy/sell safety verification is public evidence, not user traction or trading volume.
- SubQ live completion, Sentry delivery and authorised live flight-provider coverage were not fully proved in the local release; deterministic fallbacks or unavailable states are used.
