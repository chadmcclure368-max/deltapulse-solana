# DeltaPulse — Official Submission Packet
**Hackathon:** Solana Foundation — Perps and Prediction Markets (`$50,000` Main Track + `$1,000` Best use of `pm-AMM` by PREDICT)  
**Submission Portal:** https://hackathons.solana.com/hackathons/perps-and-prediction-markets  
**Deadline:** Tuesday, Dec 8, 2026 · 4:00 PM ET (Beijing Time: **Dec 9, 2026 05:00 CST**)  
**Direct Payout Solana Wallet:** `DPNfcsBGb9T8GYZ3VQ66W5gQHnb5REGdTKzyXj5Uycwq`

---

## Copy-Paste Fields for `Submit Project`

### Project Name
`DeltaPulse — Perp-Anchored Dynamic pm-AMM & dC_t LP Terminal`

### Tagline (One-Liner)
`Real-time Black-Scholes perpetual-to-binary mispricing desk, multi-outcome coherence arbitrageur, and one-click dC_t LP yield harvester built live on Solana's Paradigm pm-AMM (GV1FM...N16y).`

### Links
- **Live App (1-Tap Auto-Funded Devnet Burner Wallet — Zero Setup):** `https://chadmcclure368-max.github.io/deltapulse-solana/`
- **Public GitHub Repository (MIT):** `https://github.com/chadmcclure368-max/deltapulse-solana`
- **Target Solana On-Chain Program:** `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (Mainnet & Devnet)

### Sponsor Bounty Track Selected
- [x] **Solana Foundation Main Track (`$50,000`)**
- [x] **Best use of the pm-AMM by PREDICT (`$1,000` + Spark Backable support)**

### Project Description (Copy-Paste Ready)
```markdown
## What We Built
**DeltaPulse** turns Paradigm's Dynamic **pm-AMM** (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, Moallemi & Robinson Nov 2024) into an institutional-grade **Perpetuals × Prediction Markets trading, arbitrage, and LP yield terminal on Solana** — runnable in 1 tap with zero wallet installation via an auto-funded Devnet burner wallet.

## The Problem & Why It Belongs on Solana + pm-AMM
1. **Perp traders need liquid short-dated binary hedges**, while **prediction market LPs get destroyed on Uniswap v2 (`x·y=k`) or Hanson LMSR** because binary volatility spikes near `p = 50%` and `t → T`.
2. **Dynamic `pm-AMM` solves LP bleed mathematically:** by decaying effective liquidity as `L_eff = L₀·√(T − t)` along the Gaussian CDF invariant, Loss-Versus-Rebalancing becomes **strictly uniform across every price** (`β(P) = 1 / (2τ)`, `0.000%` std across prices) and continuously streams released YES+NO reserves to LPs via on-chain `dC_t` accumulators (`E[W_T] = W₀ / 2` + fees).
3. **Why Solana:** sub-second 400ms finality and `~$0.0002` tx fees make continuous `accrue → claimLpResiduals → redeemPair` harvesting and multi-leg categorical coherence arbitrage (`Σ pᵢ ≠ 100%`) profitable even for small LPs — economically impossible on high-gas L1s.

## Working End-to-End Features (Built During Hackathon)
1. **1-Tap Auto-Funded Devnet Burner Wallet:** Opens ready to sign real Solana Devnet transactions (`swap`, `depositLiquidity`, `accrue`, `claimLpResiduals`, `redeemPair`, `createMarket`) with clickable Solscan receipts.
2. **Perp-to-Binary Live Mispricing Engine:** Streams live SOL / BTC / ETH / JUP perp mark prices, 8h funding rates, and 24h realized volatility (Binance Futures + DefiLlama + CoinGecko), computes exact Black-Scholes Digital Fair Odds `Φ(d₂)` with funding drift, flags 2%-fee-adjusted edge (bps) + ¼-Kelly sizing, and supports all 6 `pm-AMM` swap directions (including 0%-fee `yesToNo` / `noToYes` cross-swaps).
3. **One-Click `dC_t` LP Yield Harvester:** Simulates pool share, daily LVR, and expected terminal wealth via `@pm-amm/sdk/math`, then executes on-chain `depositLiquidity`, `accrue`, `claimLpResiduals`, and 0%-fee `redeemPair` (`1 YES + 1 NO = 1 mUSDC`).
4. **Multi-Outcome Coherence Scanner:** Reads on-chain `GroupMarket` legs (`fetchAllGroups`), computes `Σ pᵢ` drift, and lets traders rebalance Dutch-book mispricings in 1 click.
5. **Interactive Uniform-LVR Proof & Live Mainnet Telemetry:** Visualizes live pm-AMM vs CPMM vs LMSR LVR curves across price and time-to-expiry, alongside a live read-only Solana Mainnet-Beta cluster probe of `GV1FM...N16y` and an autonomous headless Devnet keeper (`keeper/seed_and_trade.cjs`) recording verified Solscan Devnet TXs into `src/data/onchain_proof.json`.
```
