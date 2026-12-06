import React, { useMemo, useState } from "react";
import type { PmAmmClient } from "@pm-amm/sdk";
import { mapAnchorError, solscanTxUrl } from "@pm-amm/sdk";
import {
  expectedDailyLvr,
  expectedTerminalWealth,
  simulateLpDeposit,
} from "@pm-amm/sdk/math";
import type { EnrichedMarket, TxReceipt } from "./MarketDesk";

export interface LpPositionView {
  sharesUi: number;
  depositedUsdc: number;
  poolSharePct: number;
}

interface Props {
  market: EnrichedMarket | null;
  client: PmAmmClient | null;
  lpPosition: LpPositionView | null;
  yesBal: number;
  noBal: number;
  usdcBalance: number;
  onAfterTx: (receipt: TxReceipt) => void;
}

export const LpHarvester: React.FC<Props> = ({
  market,
  client,
  lpPosition,
  yesBal,
  noBal,
  usdcBalance,
  onAfterTx,
}) => {
  const [depositInput, setDepositInput] = useState<string>("25");
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; url?: string } | null>(null);

  const nowSecs = Math.floor(Date.now() / 1000);
  const remSecs = market ? Math.max(market.endTs - nowSecs, 60) : 86400;

  const sim = useMemo(() => {
    if (!market) return null;
    const amt = Number(depositInput);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    try {
      const s = simulateLpDeposit(
        amt * 1_000_000,
        market.priceYes,
        market.lEff,
        Math.max(market.totalLpShares, 1),
        remSecs,
        market.lZero,
      );
      const rawDailyLvr = expectedDailyLvr(market.priceYes, market.lEff, remSecs);
      return {
        ...s,
        estDailyYieldUsdc: Number(s.estDailyYield || 0) / 1_000_000,
        terminalWealth: expectedTerminalWealth(amt),
        dailyLvrUsdc: Number(rawDailyLvr || 0) / 1_000_000,
      };
    } catch {
      return null;
    }
  }, [market, depositInput, remSecs]);

  const redeemablePairs = Math.floor(Math.min(yesBal, noBal) * 1000) / 1000;

  const runAction = async (label: string, fn: () => Promise<string>) => {
    setBusyStep(label);
    setNotice(null);
    try {
      const sig = await fn();
      const url = solscanTxUrl(sig, "devnet");
      setNotice({ ok: true, text: `${label} confirmed on Solana Devnet`, url });
      onAfterTx({
        kind: label,
        label: `${label} on ${market?.name.slice(0, 28) ?? ""}`,
        sig,
        url,
        ts: new Date().toLocaleTimeString(),
      });
    } catch (err) {
      const mapped = mapAnchorError(err);
      const msg = mapped ? `${mapped.name} (${mapped.code}): ${mapped.msg ?? ""}` : String((err as Error)?.message ?? err);
      setNotice({ ok: false, text: msg });
    } finally {
      setBusyStep(null);
    }
  };

  if (!market) {
    return (
      <div className="card">
        <div className="card-sub">Select a live Devnet market in the Perp Binary Desk first.</div>
      </div>
    );
  }

  return (
    <div className="grid-main">
      {/* LEFT: LP Deposit & Paradigm Math Telemetry */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">Dynamic pm-AMM LP Desk — {market.name}</div>
            <div className="card-sub">
              Liquidity decays as L_eff = L₀·√(T − t), streaming released YES+NO reserves continuously to LPs via dC_t
            </div>
          </div>
          <span className="badge violet">Market #{market.marketId}</span>
        </div>

        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="metric-label">Effective Liquidity L_eff</div>
            <div className="kpi-num mono">${(market.lEff / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })}</div>
            <div className="card-sub">L₀ = {(market.lZero / 1_000_000).toFixed(3)} / √s</div>
          </div>
          <div className="kpi-card">
            <div className="metric-label">Pool Value V(P)</div>
            <div className="kpi-num pos">${market.poolValUsdc.toFixed(2)}</div>
            <div className="card-sub">YES = {(market.priceYes * 100).toFixed(1)}%</div>
          </div>
          <div className="kpi-card">
            <div className="metric-label">Your LP Deposit</div>
            <div className="kpi-num mono">${(lpPosition?.depositedUsdc ?? 0).toFixed(2)}</div>
            <div className="card-sub">{(lpPosition?.poolSharePct ?? 0).toFixed(2)}% pool share</div>
          </div>
          <div className="kpi-card">
            <div className="metric-label">Redeemable YES+NO Pairs</div>
            <div className="kpi-num pos">{redeemablePairs.toFixed(3)}</div>
            <div className="card-sub">1 YES + 1 NO = 1.00 mUSDC</div>
          </div>
        </div>

        <div className="field">
          <label>Deposit mUSDC Liquidity (Wallet Balance: {usdcBalance.toFixed(2)} mUSDC)</label>
          <input
            className="input"
            type="number"
            min="5"
            step="5"
            value={depositInput}
            onChange={(e) => setDepositInput(e.target.value)}
          />
        </div>

        {sim && (
          <div className="quote-box">
            <div className="quote-line">
              <span className="muted">Projected Pool Share</span>
              <span className="mono">{(sim.poolSharePct * 100).toFixed(2)}%</span>
            </div>
            <div className="quote-line">
              <span className="muted">Expected Terminal Wealth E[W_T] = W₀ / 2</span>
              <span className="mono pos">${sim.terminalWealth.toFixed(2)} mUSDC + fees</span>
            </div>
            <div className="quote-line">
              <span className="muted">Est. Daily dC_t Release Yield</span>
              <span className="mono">${sim.estDailyYieldUsdc.toFixed(3)} / day</span>
            </div>
            <div className="quote-line">
              <span className="muted">Pool Uniform Daily LVR Bound</span>
              <span className="mono warn-text">${sim.dailyLvrUsdc.toFixed(2)} / day</span>
            </div>
          </div>
        )}

        <button
          className="btn primary"
          style={{ width: "100%" }}
          disabled={!!busyStep || !client}
          onClick={() =>
            runAction("depositLiquidity", () => client!.send.depositLiquidity(market.pubkey, Math.max(1, Number(depositInput) || 25)))
          }
        >
          {busyStep === "depositLiquidity" ? "Confirming LP Deposit..." : `Deposit ${depositInput} mUSDC as Dynamic LP`}
        </button>
      </div>

      {/* RIGHT: One-Click dC_t Harvester Pipeline */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">dC_t Accrual &amp; Pair Redemption Harvester</div>
            <div className="card-sub">Execute the 3-step Paradigm dynamic liquidity release pipeline directly on Solana Devnet</div>
          </div>
        </div>

        <div className="quote-box">
          <div className="quote-line">
            <span className="muted">Wallet YES Tokens</span>
            <span className="mono pos">{yesBal.toFixed(4)} YES</span>
          </div>
          <div className="quote-line">
            <span className="muted">Wallet NO Tokens</span>
            <span className="mono neg">{noBal.toFixed(4)} NO</span>
          </div>
          <div className="quote-line">
            <span className="muted">Matched Pairs (1 YES + 1 NO → 1 mUSDC)</span>
            <span className="mono pos">{redeemablePairs.toFixed(4)} mUSDC</span>
          </div>
        </div>

        {notice && (
          <div className={notice.ok ? "banner-ok" : "banner-err"}>
            {notice.text}{" "}
            {notice.url && (
              <a href={notice.url} target="_blank" rel="noreferrer" style={{ fontWeight: 700 }}>
                Solscan ↗
              </a>
            )}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <button
            className="btn violet"
            disabled={!!busyStep || !client}
            onClick={() => runAction("accrue:dCt", () => client!.send.accrue(market.pubkey))}
          >
            {busyStep === "accrue:dCt" ? "Accruing dC_t on-chain..." : "1. Accrue dC_t (Shrink L_eff & Update Accumulators)"}
          </button>

          <button
            className="btn"
            disabled={!!busyStep || !client || (lpPosition?.sharesUi ?? 0) <= 0}
            onClick={() => runAction("claimLpResiduals", () => client!.send.claimLpResiduals(market.pubkey))}
          >
            {busyStep === "claimLpResiduals"
              ? "Claiming YES+NO residuals..."
              : "2. Claim Released YES + NO LP Residuals"}
          </button>

          <button
            className="btn primary"
            disabled={!!busyStep || !client || redeemablePairs < 0.001}
            onClick={() =>
              runAction("redeemPair", () =>
                client!.send.redeemPair(market.pubkey, Math.floor(redeemablePairs * 1_000_000)),
              )
            }
          >
            {busyStep === "redeemPair"
              ? "Redeeming pair to mUSDC..."
              : `3. Redeem ${redeemablePairs.toFixed(3)} YES+NO Pairs → mUSDC (0% Fee)`}
          </button>
        </div>

        <div className="divider" />
        <div className="card-sub">
          <strong>Why this matters on Solana:</strong> Unlike static Uniswap pools where LPs stay 100% exposed to binary jump
          risk until expiry, the dynamic pm-AMM unlocks paired YES+NO collateral continuously as{" "}
          <span className="mono">√(T − t)</span> decays. Redeeming matched pairs via <span className="mono">redeemPair</span>{" "}
          recovers risk-free USDC at <strong>0% protocol fee</strong>.
        </div>
      </div>
    </div>
  );
};
