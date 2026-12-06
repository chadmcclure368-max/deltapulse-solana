import React, { useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import { mapAnchorError, solscanTxUrl } from "@pm-amm/sdk";
import { estimateSwapOutput, formatTimeRemaining, poolValue } from "@pm-amm/sdk/math";
import type { AssetPerpFeed, AssetSymbol } from "../lib/feeds";
import {
  blackScholesDigitalOdds,
  evaluatePerpBinaryEdge,
  parsePerpStrikeFromName,
} from "../lib/quant";

export interface EnrichedMarket {
  pubkey: PublicKey;
  pubkeyStr: string;
  marketId: string;
  name: string;
  endTs: number;
  resolved: boolean;
  winningSide: number;
  x: number;
  y: number;
  lZero: number;
  lEff: number;
  priceYes: number;
  poolValUsdc: number;
  totalLpShares: number;
  isSeededByDeltaPulse: boolean;
  isExpired: boolean;
}

export interface TxReceipt {
  kind: string;
  label: string;
  sig: string;
  url: string;
  ts: string;
}

type SwapDir = "usdcToYes" | "usdcToNo" | "yesToUsdc" | "noToUsdc" | "yesToNo" | "noToYes";

interface Props {
  markets: EnrichedMarket[];
  selectedPda: string | null;
  onSelect: (pda: string) => void;
  feeds: Record<AssetSymbol, AssetPerpFeed> | null;
  client: PmAmmClient | null;
  usdcBalance: number;
  solBalance: number;
  selectedYesBal: number;
  selectedNoBal: number;
  onAfterTx: (receipt: TxReceipt) => void;
}

export const MarketDesk: React.FC<Props> = ({
  markets,
  selectedPda,
  onSelect,
  feeds,
  client,
  usdcBalance,
  solBalance,
  selectedYesBal,
  selectedNoBal,
  onAfterTx,
}) => {
  const [direction, setDirection] = useState<SwapDir>("usdcToYes");
  const [amountInput, setAmountInput] = useState<string>("10");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string; url?: string } | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Create perp-anchored market form state
  const [newAsset, setNewAsset] = useState<AssetSymbol>("SOL");
  const [newDir, setNewDir] = useState<"above" | "below">("above");
  const [newStrike, setNewStrike] = useState<string>("65");
  const [newDays, setNewDays] = useState<string>("7");
  const [newDeposit, setNewDeposit] = useState<string>("50");

  const nowSecs = Math.floor(Date.now() / 1000);
  const selected = useMemo(
    () => markets.find((m) => m.pubkeyStr === selectedPda) ?? markets[0] ?? null,
    [markets, selectedPda],
  );

  // Enrich each market with live Black-Scholes Digital Fair Odds + Arb Edge
  const analyzedMarkets = useMemo(() => {
    return markets.map((m) => {
      const parsed = parsePerpStrikeFromName(m.name);
      if (!parsed || !feeds || !feeds[parsed.asset] || feeds[parsed.asset].spotPrice <= 0) {
        return { market: m, parsed: null, bs: null, arb: null, feed: null };
      }
      const feed = feeds[parsed.asset];
      const remSecs = Math.max(m.endTs - nowSecs, 60);
      const tauYears = remSecs / (365 * 86400);
      const annualDrift = feed.fundingRate8h * 3 * 365;
      const bs = blackScholesDigitalOdds({
        spot: feed.perpMarkPrice || feed.spotPrice,
        strike: parsed.strike,
        direction: parsed.direction,
        timeToExpiryYears: tauYears,
        annualVol: feed.impliedAnnualVol,
        annualDrift,
      });
      const arb = evaluatePerpBinaryEdge(bs.fairProb, m.priceYes, Math.max(usdcBalance, 100));
      return { market: m, parsed, bs, arb, feed };
    });
  }, [markets, feeds, nowSecs, usdcBalance]);

  const selectedAnalysis = useMemo(
    () => analyzedMarkets.find((a) => a.market.pubkeyStr === selected?.pubkeyStr) ?? null,
    [analyzedMarkets, selected],
  );

  // Live curve quote for current trade ticket
  const quote = useMemo(() => {
    if (!selected) return null;
    const amt = Number(amountInput);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    const rawMicro = Math.floor(amt * 1_000_000);
    if (direction === "usdcToYes" || direction === "usdcToNo") {
      const side = direction === "usdcToYes" ? "yes" : "no";
      // 2% USDC-leg fee deducted before curve
      const q = estimateSwapOutput(selected.x, selected.y, selected.lEff, rawMicro * 0.98, side);
      return {
        rawIn: rawMicro,
        estOutUi: q.output / 1_000_000,
        minOutRaw: Math.max(1, Math.floor(q.output * 0.97)),
        priceAfter: q.priceAfter,
        priceImpactPct: q.priceImpact * 100,
        feeLabel: "2.0% USDC leg (50% DAO / 50% Creator)",
        outSymbol: side === "yes" ? "YES" : "NO",
      };
    }
    if (direction === "yesToUsdc" || direction === "noToUsdc") {
      const side = direction === "yesToUsdc" ? "no" : "yes";
      // Approximate sell output via marginal price minus impact & 2% fee on output
      const pSide = direction === "yesToUsdc" ? selected.priceYes : 1 - selected.priceYes;
      const grossUsdc = amt * pSide * 0.98;
      const minOutRaw = Math.max(1, Math.floor(grossUsdc * 0.92 * 1_000_000));
      return {
        rawIn: rawMicro,
        estOutUi: grossUsdc,
        minOutRaw,
        priceAfter: side === "yes" ? Math.min(0.99, selected.priceYes + 0.01) : Math.max(0.01, selected.priceYes - 0.01),
        priceImpactPct: 1.0,
        feeLabel: "2.0% USDC output leg",
        outSymbol: "mUSDC",
      };
    }
    // Fee-free YES <-> NO direct swap
    const side = direction === "yesToNo" ? "no" : "yes";
    const pIn = direction === "yesToNo" ? selected.priceYes : 1 - selected.priceYes;
    const pOut = 1 - pIn;
    const estOutUi = amt * (pIn / Math.max(pOut, 0.02)) * 0.98;
    return {
      rawIn: rawMicro,
      estOutUi,
      minOutRaw: Math.max(1, Math.floor(estOutUi * 0.90 * 1_000_000)),
      priceAfter: selected.priceYes,
      priceImpactPct: 0.5,
      feeLabel: "0.0% FEE-FREE outcome cross-swap",
      outSymbol: side === "yes" ? "YES" : "NO",
    };
  }, [selected, amountInput, direction]);

  const handleSwap = async () => {
    if (!client || !selected || !quote) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const sig = await client.send.swap(selected.pubkey, direction, quote.rawIn, quote.minOutRaw);
      const url = solscanTxUrl(sig, "devnet");
      setStatusMsg({ ok: true, text: `Swap confirmed on Solana Devnet (${direction})`, url });
      onAfterTx({
        kind: `swap:${direction}`,
        label: `${amountInput} -> ${quote.outSymbol} on ${selected.name.slice(0, 28)}`,
        sig,
        url,
        ts: new Date().toLocaleTimeString(),
      });
    } catch (err) {
      const mapped = mapAnchorError(err);
      const msg = mapped ? `${mapped.name} (${mapped.code}): ${mapped.msg ?? ""}` : String((err as Error)?.message ?? err);
      setStatusMsg({ ok: false, text: msg });
    } finally {
      setBusy(false);
    }
  };

  // Live Black-Scholes calibration for new perp-anchored market creation
  const newMarketPreview = useMemo(() => {
    const feed = feeds?.[newAsset];
    const k = Number(newStrike);
    const d = Math.max(0.01, Number(newDays) || 7);
    if (!feed || feed.spotPrice <= 0 || !Number.isFinite(k) || k <= 0) {
      return { fairBps: 5000, name: `${newAsset} ${newDir === "above" ? ">" : "<"} $${newStrike} (${newDays}d)` };
    }
    const bs = blackScholesDigitalOdds({
      spot: feed.perpMarkPrice || feed.spotPrice,
      strike: k,
      direction: newDir,
      timeToExpiryYears: d / 365,
      annualVol: feed.impliedAnnualVol,
      annualDrift: feed.fundingRate8h * 3 * 365,
    });
    const fairBps = Math.min(9500, Math.max(500, Math.round(bs.fairProb * 10_000)));
    const sym = newDir === "above" ? ">" : "<";
    return {
      fairBps,
      name: `${newAsset} ${sym} $${k} (${Math.round(d)}d Perp Binary)`.slice(0, 64),
    };
  }, [feeds, newAsset, newDir, newStrike, newDays]);

  const handleCreateMarket = async () => {
    if (!client) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const durationSecs = Math.max(300, Math.round((Number(newDays) || 7) * 86400));
      const depositUsdc = Math.max(10, Number(newDeposit) || 50);
      const res = await client.send.createMarket({
        name: newMarketPreview.name,
        durationSecs,
        initialPriceBps: newMarketPreview.fairBps,
        depositUsdc,
      });
      const url = solscanTxUrl(res.signature, "devnet");
      setStatusMsg({
        ok: true,
        text: `Launched live pm-AMM market #${res.marketId} at ${(newMarketPreview.fairBps / 100).toFixed(1)}% YES`,
        url,
      });
      onAfterTx({
        kind: "createMarket",
        label: `${newMarketPreview.name} (${depositUsdc} mUSDC)`,
        sig: res.signature,
        url,
        ts: new Date().toLocaleTimeString(),
      });
      setShowCreate(false);
    } catch (err) {
      const mapped = mapAnchorError(err);
      const msg = mapped ? `${mapped.name}: ${mapped.msg ?? ""}` : String((err as Error)?.message ?? err);
      setStatusMsg({ ok: false, text: `${msg} (Note: creating markets requires ~0.045 devnet SOL)` });
    } finally {
      setBusy(false);
    }
  };

  const applyKellyArb = () => {
    if (!selectedAnalysis?.arb || selectedAnalysis.arb.action === "HOLD") return;
    setDirection(selectedAnalysis.arb.action === "BUY_YES" ? "usdcToYes" : "usdcToNo");
    setAmountInput(String(selectedAnalysis.arb.suggestedUsdc));
  };

  return (
    <div className="grid-main">
      {/* LEFT: Active On-Chain Perp-Anchored Markets */}
      <div className="card">
        <div className="card-header">
          <div>
            <div className="card-title">Live On-Chain Solana Devnet pm-AMM Markets ({markets.length})</div>
            <div className="card-sub">
              Real-time Black-Scholes Digital Φ(d₂) vs On-Chain Dynamic pm-AMM Curve (2% fee-adjusted edge)
            </div>
          </div>
          <button className="btn violet sm" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? "Close Launcher" : "+ Launch Perp Market"}
          </button>
        </div>

        {showCreate && (
          <div
            style={{
              background: "#080d17",
              border: "1px solid rgba(153,69,255,0.45)",
              borderRadius: 10,
              padding: 14,
              marginBottom: 14,
            }}
          >
            <div className="card-title" style={{ marginBottom: 8 }}>
              Launch Black-Scholes Calibrated Perp Binary Market on Solana Devnet
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
              <div className="field">
                <label>Asset</label>
                <select className="select" value={newAsset} onChange={(e) => setNewAsset(e.target.value as AssetSymbol)}>
                  <option value="SOL">SOL</option>
                  <option value="BTC">BTC</option>
                  <option value="ETH">ETH</option>
                  <option value="JUP">JUP</option>
                </select>
              </div>
              <div className="field">
                <label>Condition</label>
                <select className="select" value={newDir} onChange={(e) => setNewDir(e.target.value as "above" | "below")}>
                  <option value="above">Above (&gt;)</option>
                  <option value="below">Below (&lt;)</option>
                </select>
              </div>
              <div className="field">
                <label>Strike ($)</label>
                <input className="input" value={newStrike} onChange={(e) => setNewStrike(e.target.value)} />
              </div>
              <div className="field">
                <label>Horizon (days)</label>
                <input className="input" value={newDays} onChange={(e) => setNewDays(e.target.value)} />
              </div>
              <div className="field">
                <label>Seed LP (mUSDC)</label>
                <input className="input" value={newDeposit} onChange={(e) => setNewDeposit(e.target.value)} />
              </div>
            </div>
            <div className="quote-box" style={{ marginTop: 4 }}>
              <div className="quote-line">
                <span className="muted">On-chain market name</span>
                <span className="mono">{newMarketPreview.name}</span>
              </div>
              <div className="quote-line">
                <span className="muted">Black-Scholes Φ(d₂) calibrated initialPriceBps</span>
                <span className="mono pos">{newMarketPreview.fairBps} bps ({(newMarketPreview.fairBps / 100).toFixed(2)}% YES)</span>
              </div>
            </div>
            <button className="btn primary" disabled={busy || !client || solBalance < 0.04} onClick={handleCreateMarket}>
              {busy ? "Confirming on Solana Devnet..." : "Deploy Live pm-AMM Market On-Chain"}
            </button>
            {solBalance < 0.04 && (
              <span className="card-sub" style={{ marginLeft: 10 }}>
                Burner player wallets hold ~0.02 SOL (enough for swaps/LP; market creation uses ~0.045 SOL rent).
              </span>
            )}
          </div>
        )}

        <div className="market-list">
          {analyzedMarkets.map(({ market: m, bs, arb, parsed }) => {
            const isSel = selected?.pubkeyStr === m.pubkeyStr;
            return (
              <div
                key={m.pubkeyStr}
                className={`market-row ${isSel ? "selected" : ""}`}
                onClick={() => onSelect(m.pubkeyStr)}
              >
                <div className="market-row-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="market-name">{m.name}</span>
                    {m.isSeededByDeltaPulse && <span className="badge violet">DeltaPulse</span>}
                    {parsed && <span className="badge muted">{parsed.asset} Perp</span>}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {arb && arb.action !== "HOLD" ? (
                      <span className={`badge ${arb.action === "BUY_YES" ? "green" : "rose"}`}>
                        {arb.action.replace("_", " ")} +{arb.netEdgeBps} bps
                      </span>
                    ) : bs ? (
                      <span className="badge muted">Fairly Priced</span>
                    ) : null}
                    <span className="badge muted">{formatTimeRemaining(m.endTs)}</span>
                  </div>
                </div>

                <div className="prob-bar-track">
                  <div className="prob-bar-fill" style={{ width: `${Math.min(99, Math.max(1, m.priceYes * 100))}%` }} />
                </div>

                <div className="metrics-4">
                  <div>
                    <div className="metric-label">pm-AMM YES</div>
                    <div className="metric-val pos">{(m.priceYes * 100).toFixed(2)}%</div>
                  </div>
                  <div>
                    <div className="metric-label">Perp Fair Φ(d₂)</div>
                    <div className="metric-val">{bs ? `${(bs.fairProb * 100).toFixed(2)}%` : "Event Market"}</div>
                  </div>
                  <div>
                    <div className="metric-label">Pool Value V(P)</div>
                    <div className="metric-val">${m.poolValUsdc.toFixed(1)}</div>
                  </div>
                  <div>
                    <div className="metric-label">Market ID</div>
                    <div className="metric-val">#{m.marketId.length > 8 ? m.marketId.slice(-6) : m.marketId}</div>
                  </div>
                </div>
              </div>
            );
          })}
          {markets.length === 0 && (
            <div className="card-sub" style={{ padding: 20, textAlign: "center" }}>
              Loading live Solana Devnet markets from GV1FM...N16y...
            </div>
          )}
        </div>
      </div>

      {/* RIGHT: 1-Tap Execution Ticket */}
      <div className="card" style={{ position: "sticky", top: 16 }}>
        <div className="card-header">
          <div>
            <div className="card-title">1-Tap On-Chain Execution Ticket</div>
            <div className="card-sub">
              {selected ? `${selected.name} (#${selected.marketId})` : "Select a market"}
            </div>
          </div>
          {selected && (
            <a
              className="badge muted"
              href={`https://pm-amm-devnet.vercel.app/market/${selected.marketId}`}
              target="_blank"
              rel="noreferrer"
            >
              Predict Explorer ↗
            </a>
          )}
        </div>

        {selectedAnalysis?.bs && selectedAnalysis.arb && (
          <div className="quote-box" style={{ borderColor: "rgba(20,241,149,0.35)" }}>
            <div className="quote-line">
              <span className="muted">Perp Mark / Implied Vol</span>
              <span className="mono">
                ${selectedAnalysis.feed?.perpMarkPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })} ·{" "}
                {((selectedAnalysis.feed?.impliedAnnualVol ?? 0) * 100).toFixed(0)}% σ
              </span>
            </div>
            <div className="quote-line">
              <span className="muted">Black-Scholes Digital Fair P(YES)</span>
              <span className="mono pos">{(selectedAnalysis.bs.fairProb * 100).toFixed(2)}%</span>
            </div>
            <div className="quote-line">
              <span className="muted">Binary Delta (per +1% spot move)</span>
              <span className="mono">
                {selectedAnalysis.bs.binaryDeltaPerPctMove >= 0 ? "+" : ""}
                {(selectedAnalysis.bs.binaryDeltaPerPctMove * 100).toFixed(2)}%
              </span>
            </div>
            <div className="quote-line">
              <span className="muted">2% Fee-Adjusted Edge / ¼-Kelly</span>
              <span className={`mono ${selectedAnalysis.arb.action !== "HOLD" ? "pos" : "muted"}`}>
                {selectedAnalysis.arb.action} ({selectedAnalysis.arb.netEdgeBps > 0 ? "+" : ""}
                {selectedAnalysis.arb.netEdgeBps} bps · ${selectedAnalysis.arb.suggestedUsdc})
              </span>
            </div>
            {selectedAnalysis.arb.action !== "HOLD" && (
              <button className="btn sm violet" style={{ marginTop: 4 }} onClick={applyKellyArb}>
                Auto-Fill ¼-Kelly Arb Ticket ({selectedAnalysis.arb.action.replace("_", " ")} $
                {selectedAnalysis.arb.suggestedUsdc})
              </button>
            )}
          </div>
        )}

        <div className="dir-grid">
          <button
            className={`dir-btn ${direction === "usdcToYes" ? "active-yes" : ""}`}
            onClick={() => setDirection("usdcToYes")}
          >
            Buy YES (mUSDC → YES)
          </button>
          <button
            className={`dir-btn ${direction === "usdcToNo" ? "active-no" : ""}`}
            onClick={() => setDirection("usdcToNo")}
          >
            Buy NO (mUSDC → NO)
          </button>
          <button
            className={`dir-btn ${direction === "yesToUsdc" ? "active-yes" : ""}`}
            onClick={() => setDirection("yesToUsdc")}
          >
            Sell YES ({selectedYesBal.toFixed(2)})
          </button>
          <button
            className={`dir-btn ${direction === "noToUsdc" ? "active-no" : ""}`}
            onClick={() => setDirection("noToUsdc")}
          >
            Sell NO ({selectedNoBal.toFixed(2)})
          </button>
          <button
            className={`dir-btn ${direction === "yesToNo" ? "active-free" : ""}`}
            onClick={() => setDirection("yesToNo")}
          >
            Flip YES → NO (0% Fee)
          </button>
          <button
            className={`dir-btn ${direction === "noToYes" ? "active-free" : ""}`}
            onClick={() => setDirection("noToYes")}
          >
            Flip NO → YES (0% Fee)
          </button>
        </div>

        <div className="field">
          <label>
            Input Amount ({direction.startsWith("usdc") ? `mUSDC · Bal ${usdcBalance.toFixed(2)}` : direction.startsWith("yes") ? `YES · Bal ${selectedYesBal.toFixed(2)}` : `NO · Bal ${selectedNoBal.toFixed(2)}`})
          </label>
          <input
            className="input"
            type="number"
            min="0.5"
            step="1"
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
          />
          <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
            {[5, 10, 25, 50].map((v) => (
              <button key={v} className="btn sm" style={{ flex: 1 }} onClick={() => setAmountInput(String(v))}>
                {v}
              </button>
            ))}
          </div>
        </div>

        {quote && (
          <div className="quote-box">
            <div className="quote-line">
              <span className="muted">Est. Curve Output</span>
              <span className="mono pos">
                {quote.estOutUi.toFixed(3)} {quote.outSymbol}
              </span>
            </div>
            <div className="quote-line">
              <span className="muted">Slippage Guard (minOut)</span>
              <span className="mono">{(quote.minOutRaw / 1_000_000).toFixed(3)} {quote.outSymbol}</span>
            </div>
            <div className="quote-line">
              <span className="muted">Protocol Fee</span>
              <span className="mono">{quote.feeLabel}</span>
            </div>
            <div className="quote-line">
              <span className="muted">Post-Trade YES Price</span>
              <span className="mono">{(quote.priceAfter * 100).toFixed(2)}%</span>
            </div>
          </div>
        )}

        {statusMsg && (
          <div className={statusMsg.ok ? "banner-ok" : "banner-err"}>
            {statusMsg.text}{" "}
            {statusMsg.url && (
              <a href={statusMsg.url} target="_blank" rel="noreferrer" style={{ fontWeight: 700 }}>
                View on Solscan ↗
              </a>
            )}
          </div>
        )}

        <button
          className="btn primary"
          style={{ width: "100%" }}
          disabled={busy || !client || !selected || !quote}
          onClick={handleSwap}
        >
          {busy ? "Signing & Confirming on Solana Devnet..." : `Execute Live On-Chain Swap (${direction})`}
        </button>

        {selected && (
          <div className="card-sub" style={{ marginTop: 10 }}>
            Live Pool Value: <span className="mono">${(poolValue(selected.priceYes, selected.lEff) / 1_000_000).toFixed(2)}</span> ·{" "}
            Effective Liquidity <span className="mono">L_eff = ${(selected.lEff / 1_000_000).toFixed(1)}</span>
          </div>
        )}
      </div>
    </div>
  );
};
