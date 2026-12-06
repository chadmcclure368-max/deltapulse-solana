import React, { useMemo, useState } from "react";
import { computeAmmLvrComparison } from "../lib/quant";

export const LvrComparisonChart: React.FC = () => {
  const [remainingDays, setRemainingDays] = useState<number>(3.0);
  const [inspectIdx, setInspectIdx] = useState<number>(19); // p = 50%

  const data = useMemo(() => computeAmmLvrComparison(remainingDays, 39), [remainingDays]);
  const pt = data[Math.min(inspectIdx, data.length - 1)] ?? data[0];

  // SVG coordinate system
  const W = 720;
  const H = 260;
  const padL = 52;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxY = useMemo(() => {
    const peak = Math.max(...data.map((d) => Math.max(d.pmAmmLvrRate, d.lmsrLvrRate, Math.min(d.cpmmLvrRate, 180))));
    return Math.max(25, Math.ceil(peak / 10) * 10);
  }, [data]);

  const toX = (p: number) => padL + ((p - 0.04) / 0.92) * plotW;
  const toY = (val: number) => padT + plotH - (Math.min(val, maxY) / maxY) * plotH;

  const pathD = (getter: (d: (typeof data)[0]) => number) =>
    data
      .map((d, i) => `${i === 0 ? "M" : "L"}${toX(d.price).toFixed(1)},${toY(getter(d)).toFixed(1)}`)
      .join(" ");

  const pmAreaD = useMemo(() => {
    const line = pathD((d) => d.pmAmmLvrRate);
    const lastX = toX(data[data.length - 1].price).toFixed(1);
    const firstX = toX(data[0].price).toFixed(1);
    const baseY = (padT + plotH).toFixed(1);
    return `${line} L${lastX},${baseY} L${firstX},${baseY} Z`;
  }, [data, maxY]);

  const pmStd = useMemo(() => {
    const vals = data.map((d) => d.pmAmmLvrRate);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const v = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
    return Math.sqrt(v);
  }, [data]);

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="card-title">
            Why Dynamic pm-AMM Beats Uniswap v2 CPMM &amp; LMSR for Outcome Tokens
          </div>
          <div className="card-sub">
            Exact Moallemi &amp; Robinson (Paradigm) Gaussian-score LVR rate: β(P) = ½·(−V&quot;(P)/V(P))·σ²(P, τ)
          </div>
        </div>
        <span className="badge green">pm-AMM LVR Std: {pmStd.toFixed(4)}%</span>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="metric-label">Dynamic pm-AMM LVR / day</div>
          <div className="kpi-num pos">{pt.pmAmmLvrRate.toFixed(2)}%</div>
          <div className="card-sub">Flat = 1 / (2τ) at ALL prices</div>
        </div>
        <div className="kpi-card">
          <div className="metric-label">Uniswap v2 CPMM LVR / day</div>
          <div className="kpi-num neg">{pt.cpmmLvrRate.toFixed(2)}%</div>
          <div className="card-sub">
            {(pt.cpmmLvrRate / Math.max(pt.pmAmmLvrRate, 1e-6)).toFixed(2)}× vs pm-AMM at {(pt.price * 100).toFixed(0)}%
          </div>
        </div>
        <div className="kpi-card">
          <div className="metric-label">Hanson LMSR LVR / day</div>
          <div className="kpi-num warn-text">{pt.lmsrLvrRate.toFixed(2)}%</div>
          <div className="card-sub">Bleeds asymmetrically in tails</div>
        </div>
        <div className="kpi-card">
          <div className="metric-label">Pool Value V(P) / V(0.5)</div>
          <div className="kpi-num mono">{(pt.pmAmmPoolValueNorm * 100).toFixed(1)}%</div>
          <div className="card-sub">L_eff decays as L₀·√(T − t)</div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 12 }}>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>
            Time Remaining τ = T − t: <strong className="mono">{remainingDays.toFixed(2)} days</strong>
          </label>
          <input
            type="range"
            min={0.5}
            max={15}
            step={0.25}
            value={remainingDays}
            onChange={(e) => setRemainingDays(Number(e.target.value))}
          />
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>
            Inspect Outcome Price P: <strong className="mono">{(pt.price * 100).toFixed(1)}%</strong>
          </label>
          <input
            type="range"
            min={0}
            max={data.length - 1}
            step={1}
            value={inspectIdx}
            onChange={(e) => setInspectIdx(Number(e.target.value))}
          />
        </div>
      </div>

      <svg
        width="100%"
        height="260"
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: 260, display: "block", background: "#080d17", borderRadius: 10, border: "1px solid #1e2c44" }}
      >
        <defs>
          <linearGradient id="pmFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#14f195" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#14f195" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = padT + plotH * (1 - f);
          const lbl = `${(maxY * f).toFixed(0)}%`;
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#1a263b" strokeDasharray="3 3" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fill="#8a9bb5" fontSize="10" fontFamily="JetBrains Mono">
                {lbl}
              </text>
            </g>
          );
        })}

        {/* X axis labels */}
        {[0.1, 0.25, 0.5, 0.75, 0.9].map((p) => (
          <text
            key={p}
            x={toX(p)}
            y={H - 10}
            textAnchor="middle"
            fill="#8a9bb5"
            fontSize="10"
            fontFamily="JetBrains Mono"
          >
            {(p * 100).toFixed(0)}%
          </text>
        ))}

        {/* Curves */}
        <path d={pmAreaD} fill="url(#pmFill)" />
        <path d={pathD((d) => d.cpmmLvrRate)} fill="none" stroke="#ff4d6d" strokeWidth="2.2" />
        <path d={pathD((d) => d.lmsrLvrRate)} fill="none" stroke="#f5b942" strokeWidth="2.2" strokeDasharray="6 3" />
        <path d={pathD((d) => d.pmAmmLvrRate)} fill="none" stroke="#14f195" strokeWidth="2.8" />

        {/* Crosshair */}
        <line x1={toX(pt.price)} y1={padT} x2={toX(pt.price)} y2={padT + plotH} stroke="#38bdf8" strokeDasharray="3 3" />
        <circle cx={toX(pt.price)} cy={toY(pt.pmAmmLvrRate)} r="5" fill="#14f195" />
        <circle cx={toX(pt.price)} cy={toY(pt.lmsrLvrRate)} r="4" fill="#f5b942" />
        <circle cx={toX(pt.price)} cy={toY(pt.cpmmLvrRate)} r="4" fill="#ff4d6d" />

        {/* Legend */}
        <g transform={`translate(${padL + 12}, ${padT + 12})`}>
          <rect x="0" y="0" width="335" height="24" rx="6" fill="rgba(13,20,33,0.9)" stroke="#1e2c44" />
          <line x1="10" y1="12" x2="26" y2="12" stroke="#14f195" strokeWidth="3" />
          <text x="32" y="16" fill="#e6edf7" fontSize="10.5" fontFamily="Inter">Dynamic pm-AMM</text>
          <line x1="142" y1="12" x2="158" y2="12" stroke="#f5b942" strokeWidth="2.2" strokeDasharray="4 2" />
          <text x="164" y="16" fill="#e6edf7" fontSize="10.5" fontFamily="Inter">LMSR</text>
          <line x1="212" y1="12" x2="228" y2="12" stroke="#ff4d6d" strokeWidth="2.2" />
          <text x="234" y="16" fill="#e6edf7" fontSize="10.5" fontFamily="Inter">Uniswap v2 CPMM</text>
        </g>
      </svg>

      <div className="card-sub" style={{ marginTop: 10 }}>
        Because <span className="mono">L_eff = L₀·√(T − t)</span> shrinks continuously on-chain, the Solana pm-AMM releases
        YES+NO liquidity to LPs via <span className="mono">dC_t</span> accumulators so expected LP terminal wealth stays at{" "}
        <span className="mono pos">E[W_T] = W₀ / 2</span> instead of collapsing to zero at expiry. Sub-second Solana finality
        and ~$0.0002 fees make frequent <span className="mono">accrue → claimLpResiduals → redeemPair</span> harvesting viable
        even for small LPs.
      </div>
    </div>
  );
};
