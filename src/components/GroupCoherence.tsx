import React, { useState } from "react";
import type { PmAmmClient } from "@pm-amm/sdk";
import { mapAnchorError, solscanTxUrl } from "@pm-amm/sdk";
import { estimateSwapOutput, groupDriftPct, sumProbabilities } from "@pm-amm/sdk/math";
import type { EnrichedMarket, TxReceipt } from "./MarketDesk";

export interface EnrichedGroup {
  groupPdaStr: string;
  groupId: string;
  name: string;
  resolved: boolean;
  legs: EnrichedMarket[];
}

interface Props {
  groups: EnrichedGroup[];
  client: PmAmmClient | null;
  onAfterTx: (receipt: TxReceipt) => void;
}

export const GroupCoherence: React.FC<Props> = ({ groups, client, onAfterTx }) => {
  const [busyLeg, setBusyLeg] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; url?: string } | null>(null);

  const rebalanceLeg = async (leg: EnrichedMarket, side: "yes" | "no") => {
    if (!client) return;
    setBusyLeg(leg.pubkeyStr);
    setMsg(null);
    try {
      const amountRaw = 10_000_000; // 10 mUSDC coherence trade
      const dir = side === "yes" ? "usdcToYes" : "usdcToNo";
      const q = estimateSwapOutput(leg.x, leg.y, leg.lEff, amountRaw * 0.98, side);
      const minOut = Math.max(1, Math.floor(q.output * 0.96));
      const sig = await client.send.swap(leg.pubkey, dir, amountRaw, minOut);
      const url = solscanTxUrl(sig, "devnet");
      setMsg({ ok: true, text: `Executed 10 mUSDC coherence leg (${dir}) on ${leg.name}`, url });
      onAfterTx({
        kind: `coherence:${dir}`,
        label: `10 mUSDC ${dir} on ${leg.name.slice(0, 26)}`,
        sig,
        url,
        ts: new Date().toLocaleTimeString(),
      });
    } catch (err) {
      const mapped = mapAnchorError(err);
      setMsg({ ok: false, text: mapped ? `${mapped.name}: ${mapped.msg ?? ""}` : String((err as Error)?.message ?? err) });
    } finally {
      setBusyLeg(null);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title">Multi-Outcome GroupMarket Coherence Scanner (Σ pᵢ vs 100%)</div>
          <div className="card-sub">
            Monitors live on-chain pm-AMM categorical groups; flags Dutch-book mispricings when Σ pᵢ drifts outside [98%, 102%]
          </div>
        </div>
        <span className="badge violet">{groups.length} On-Chain Groups</span>
      </div>

      {msg && (
        <div className={msg.ok ? "banner-ok" : "banner-err"}>
          {msg.text}{" "}
          {msg.url && (
            <a href={msg.url} target="_blank" rel="noreferrer" style={{ fontWeight: 700 }}>
              Solscan ↗
            </a>
          )}
        </div>
      )}

      {groups.length === 0 ? (
        <div className="card-sub" style={{ padding: 18 }}>
          No active multi-outcome GroupMarkets found on Devnet yet — refresh after keeper sync.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {groups.map((g) => {
            const prices = g.legs.map((l) => l.priceYes);
            const sumP = sumProbabilities(prices);
            const drift = groupDriftPct(prices);
            const overPriced = sumP > 1.02;
            const underPriced = sumP < 0.98;
            const statusClass = overPriced ? "rose" : underPriced ? "green" : "muted";
            const statusText = overPriced
              ? `OVERPRICED Σp = ${(sumP * 100).toFixed(1)}% (Buy NO arb)`
              : underPriced
              ? `UNDERPRICED Σp = ${(sumP * 100).toFixed(1)}% (Buy YES arb)`
              : `COHERENT Σp = ${(sumP * 100).toFixed(1)}%`;

            return (
              <div
                key={g.groupPdaStr}
                style={{ background: "#080d17", border: "1px solid #1e2c44", borderRadius: 10, padding: 14 }}
              >
                <div className="card-header" style={{ marginBottom: 10 }}>
                  <div>
                    <div className="card-title">
                      {g.name} <span className="muted mono">#{g.groupId}</span>
                    </div>
                    <div className="card-sub">
                      {g.legs.length} mutually exclusive binary pm-AMM legs · Coherence drift: {drift >= 0 ? "+" : ""}
                      {drift.toFixed(2)}%
                    </div>
                  </div>
                  <span className={`badge ${statusClass}`}>{statusText}</span>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Outcome Leg</th>
                        <th>YES Price</th>
                        <th>Pool Value</th>
                        <th>Coherence Action (10 mUSDC)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.legs.map((leg) => (
                        <tr key={leg.pubkeyStr}>
                          <td className="mono">{leg.name}</td>
                          <td className="mono pos">{(leg.priceYes * 100).toFixed(2)}%</td>
                          <td className="mono">${leg.poolValUsdc.toFixed(1)}</td>
                          <td>
                            <div style={{ display: "flex", gap: 6 }}>
                              <button
                                className="btn sm primary"
                                disabled={busyLeg === leg.pubkeyStr || !client}
                                onClick={() => rebalanceLeg(leg, "yes")}
                              >
                                {busyLeg === leg.pubkeyStr ? "..." : "Buy YES ($10)"}
                              </button>
                              <button
                                className="btn sm danger"
                                disabled={busyLeg === leg.pubkeyStr || !client}
                                onClick={() => rebalanceLeg(leg, "no")}
                              >
                                {busyLeg === leg.pubkeyStr ? "..." : "Buy NO ($10)"}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
