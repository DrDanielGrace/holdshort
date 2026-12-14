# Hold Short Aerospace Intelligence

**What changed in aerospace, what does the market say, and would doing nothing have worked better?**

Hold Short is a Creative Grace research and paper-trading project for tokenized stocks on Base. It brings launch revisions and airport conditions together with market quotes for the quantity a visitor chooses. Paper trading means trying a decision with virtual money.

> **Public release · 14 December 2026, specialist aerospace UI revision.** The current build has passed the active regression suite, release smoke checks, a real browser practice journey, responsive screenshots and secret scanning. Evidence is in `evidence/` and `docs/screenshots/final/`. The live product is at <https://hs.creativegrace.tech/> and public technical documentation is at <https://hs.creativegrace.tech/docs>. Hackathon submission remains Daniel's separate step.

## A decision you can test

Suppose a launch moves to a later time. What actually changed for that mission? What would it cost to buy 20 SPCXc, and how much USDC would selling 20 return? If you tried reducing your position, did it work out better than keeping it?

The release has three main views. The default Markets view is a chart-first specialist trading interface with dark/light/system themes, a compact aerospace watchlist, verified quote evidence, guest practice and the separately gated Base Sepolia test panel.

| View | What the visitor learns |
| --- | --- |
| Markets | How an exact-size buy and sell compare on the same Base block, with Space, Aviation and Related Companies clearly separated. |
| Desk | Which airport or aerospace source changed, how old it is, what could matter, and what would change the assessment. |
| Activity | How a practice decision compares with doing nothing, and separately how earlier research calls turned out. |

A schedule change alone cannot establish a failure or explain a price move. When evidence is weak, the answer is “Insufficient evidence”.

## What is real and what is simulated

- **Real inputs.** FAA airport programmes, Aviation Weather Center reports, Launch Library mission records, dated US transport statistics, the Coinbase token catalogue and read-only Base Mainnet market queries. Each source has its own time and coverage. Flight-specific data stays hidden unless provider access and usage rights are verified.
- **Read-only market estimates.** The server queries an existing Aero pool on Base Mainnet for a particular quantity. These are read-only estimates: they exclude network costs, do not guarantee a fill and are not share trading. Coinbase's reference value is shown separately when available. A verified public swap represents independent market activity, never Hold Short usage.
- **Practice only.** Guest practice uses virtual cash and held units; no money moves. The price-drop exercise compares a real sale estimate with a later real buy-back estimate; it excludes borrowing, funding, margin, liquidation and network costs, caps open exercise notional against uncommitted virtual cash, and is separate from portfolio returns.
- **Optional test settlement.** A wallet is not required for guest use. The `HoldShortPractice` contract is deployed on Base Sepolia `84532` at [`0x96E710Ac51F2f7F87CE3f1352A9aafdC0c14b306`](https://sepolia.basescan.org/address/0x96e710ac51f2f7f87ce3f1352a9aafdc0c14b306); its deployment receipt is [`0x42899e33a8ff173bb75533a71e13cb468560f08b94441d8da120a6905649e18f`](https://sepolia.basescan.org/tx/0x42899e33a8ff173bb75533a71e13cb468560f08b94441d8da120a6905649e18f). It uses Circle test USDC for test-only SPCXc practice positions. Those positions are valueless test records, never real shares, transferable stock tokens or real-money positions. Any test transaction must be signed by the connected wallet.
- **Evidence.** A downloaded report can be checked for changes. Simulating a timestamp on Base Sepolia creates no public record.

### Market coverage

Hold Short is a specialist aerospace product. The homepage is organised into **Space**, **Aviation** and **Related Companies**. Unrelated technology-stock quote infrastructure remains available internally for regression coverage but is hidden from the primary selector.

- **Space:** SPCXc, RKLBc, ASTSc, PLc and FLYc.
- **Aviation:** AALc, UALc, LUVc, BAc and ACHRc.
- **Related companies:** AMZNc because of Amazon Leo satellite connectivity, and GOOGLc because of Wing aviation/drone delivery. Amazon does not own Blue Origin; related exposure is not represented as pure aerospace exposure or an investment signal.

On 12 December 2026 the official Coinbase catalogue entries and token contracts were checked directly on Base. SPCXc had a complete verified two-way 1-token quote at the pinned block. RKLBc and ASTSc had verified factory pools but incomplete two-way quotes, so they are watch-only. PLc, FLYc, AALc, UALc, LUVc, BAc and ACHRc had no verified USDC pool in the integrated concentrated-liquidity factory at checked tick spacings, so no price is displayed for them. Dated evidence is in `evidence/aerospace-market-verification.json`.

## Run locally

Use Node.js 20.20 or a compatible newer runtime and npm. The build creates the web assets in `dist/`; the Node server serves the site and API together.

```bash
npm ci
npm run build
npm start
```

Open [the local app](http://127.0.0.1:8787). No wallet setup or deployment command is part of this flow. Public feeds need connectivity. Optional providers are documented in [integration setup](docs/INTEGRATION-SETUP.md).

For development, run `npm run dev:server` and `npm run dev` in separate terminals.

## Verification

```bash
npm run typecheck
npm test
npm run build
npm run smoke
npm run browser-journey
npm run visual-check
npm run secret-scan
```

Use isolated test data (`HOLDSHORT_DATA_DIR`) and disable paid services for automated verification. The historical contract tests and testnet rehearsal are archived developer material; they do not verify this real-data product.

## Documentation

- [Live technical documentation](https://hs.creativegrace.tech/docs)
- [Architecture and release design](docs/architecture.md) · [Data dictionary](docs/data-dictionary.md) · [Trust boundaries](docs/threat-model.md)
- [Provider status and rights](docs/entitlements.md) · [Reuse and attribution](docs/REUSE.md)
- [Review and acceptance criteria](docs/RELEASE-REVIEW.md) · [Demo script](docs/DEMO-SCRIPT.md) · [Submission checklist](docs/SUBMISSION-CHECKLIST.md)
- [Production deployment plan](docs/PRODUCTION-DEPLOYMENT-PLAN.md) · [Public technical overview](docs/PUBLIC-TECHNICAL-OVERVIEW.md) · [Honest metrics report](docs/METRICS-REPORT.md)

Earlier contract demonstrations and Protection workflows are retired developer experiments preserved outside the release runtime. Do not use old wallet, funding or deployment instructions to run this release. Live order execution is a future proposal and is outside the current scope.
