# Data sources and usage boundaries

This is a source inventory, not a guarantee that each feed is available or licensed for every use. Check provider terms, redistribution, attribution, retention and quotas for the intended audience before public display. Prior successful requests do not establish those rights.

| Source | Role and fallback |
| --- | --- |
| [FAA NAS](https://nasstatus.faa.gov/api/airport-status-information) | Airport restrictions and delay programmes. Read the affected traffic and exceptions. A missing feed means unknown. |
| [Aviation Weather Center](https://aviationweather.gov/data/api/) | Dated station weather reports and forecasts. Flag stale or missing observations. |
| [BTS](https://www.transtats.bts.gov/) | September 2026 historical departure aggregates. Use the archive metadata in `data/bts-summary.json`. Never describe these as predictions of a cancellation. |
| [Launch Library](https://thespacedevs.com/llapi) | Launch identity, schedule and status. Respect the provider's limits. Confirm serious claims from the issuing authority. |
| [Coinbase stock catalogue](https://docs.base.org/sdks/tokenized-stocks/overview) | Token identity and dated reference values. Presence in the catalogue does not prove usable liquidity. |
| [Aero](https://github.com/dromos-labs/metadex-slipstream-public) on Base | Read-only, specific-size mainnet estimates. Recheck pool state. Do not substitute a price from an indexer when a quote fails. |
| [Base Sepolia](https://docs.base.org/base-chain/network-information/base-contracts) | Optional EAS timestamp simulation and, only after separate approval, `HoldShortPractice` settlement using official Circle test USDC. Test USDC has no real value. No token creation or mainnet write is required. |
| [AirLabs](https://airlabs.co/docs/schedules) | Conditional flight-specific schedules. Leave disabled until terms, quota, field coverage and retention are confirmed. Use airport-level facts when unavailable. |
| ADS-B and DexScreener | Optional context only. Positions do not establish cancellations. Pool listings do not establish exact trade prices. |

## AirLabs check

Confirm plan limits and display rights before enabling any use. If authorised, run the existing one-page check from the project directory with the server credential provisioned privately.

```bash
AIRLABS_CHECK=single-dfw-aa-page node scripts/check-airlabs.mjs
```

Check quota change, timestamp meaning, returned fields and pagination. Stop on uncertain billing. A first page cannot represent total airline disruption. Keep the key server-side. See [integration setup](INTEGRATION-SETUP.md) for configuration.

## Market evidence

Independent public checks on 12 December 2026 found both quote directions at five tested sizes in seven Aero pools on Base block [69539373](https://basescan.org/block/69539373). The results for Rocket Lab and AST SpaceMobile were size-limited. The availability of tokens to borrow is a separate question. No research snapshot promises present-day execution or financing.
