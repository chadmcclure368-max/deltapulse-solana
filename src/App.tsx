import React, { useCallback, useEffect, useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { i80f48ToNumber, poolValue, priceFromReserves } from "@pm-amm/sdk/math";
import { solscanAccountUrl } from "@pm-amm/sdk";
import { useBurnerWallet } from "./lib/useBurnerWallet";
import { getTokenUiBalance } from "./lib/burner";
import { fetchLivePerpFeeds, type AssetPerpFeed, type AssetSymbol } from "./lib/feeds";
import { decodeAccountName } from "./lib/quant";
import { MarketDesk, type EnrichedMarket, type TxReceipt } from "./components/MarketDesk";
import { LpHarvester, type LpPositionView } from "./components/LpHarvester";
import { GroupCoherence, type EnrichedGroup } from "./components/GroupCoherence";
import { LvrComparisonChart } from "./components/LvrComparisonChart";
import { MainnetTelemetry } from "./components/MainnetTelemetry";
import { ONCHAIN_PROOF } from "./lib/proofTypes";

type TabId = "desk" | "lp" | "groups" | "lvr" | "telemetry";

const SEEDED_PDAS = new Set(ONCHAIN_PROOF.markets.map((m) => m.marketPda));

export default function App() {
  const { publicKey, client, connection, balances, status, error, refresh, requestFaucet, reset } =
    useBurnerWallet();

  const [tab, setTab] = useState<TabId>("desk");
  const [feeds, setFeeds] = useState<Record<AssetSymbol, AssetPerpFeed> | null>(null);
  const [markets, setMarkets] = useState<EnrichedMarket[]>([]);
  const [groups, setGroups] = useState<EnrichedGroup[]>([]);
  const [selectedPda, setSelectedPda] = useState<string | null>(null);
  const [selectedYesBal, setSelectedYesBal] = useState<number>(0);
  const [selectedNoBal, setSelectedNoBal] = useState<number>(0);
  const [lpPos, setLpPos] = useState<LpPositionView | null>(null);
  const [loadingChain, setLoadingChain] = useState<boolean>(false);
  const [txHistory, setTxHistory] = useState<TxReceipt[]>([]);

  // 1. Live Perp & Spot Feeds (refresh every 20s)
  const loadFeeds = useCallback(async () => {
    const f = await fetchLivePerpFeeds();
    setFeeds(f);
  }, []);

  useEffect(() => {
    loadFeeds();
    const id = setInterval(loadFeeds, 20_000);
    return () => clearInterval(id);
  }, [loadFeeds]);

  // 2. Load live Solana Devnet pm-AMM binary markets + groups
  const loadChain = useCallback(async () => {
    if (!client) return;
    setLoadingChain(true);
    try {
      const nowSecs = Math.floor(Date.now() / 1000);
      const [rawMarkets, rawGroups] = await Promise.all([
        client.fetchAllMarkets(443),
        client.fetchAllGroups().catch(() => []),
      ]);

      const activeList: EnrichedMarket[] = [];
      const expiredList: EnrichedMarket[] = [];
      const byPda = new Map<string, EnrichedMarket>();

      for (const { publicKey: pk, account: m } of rawMarkets) {
        try {
          const endTs = Number(m.endTs.toString());
          const marketId = String(m.marketId.toString());
          const isSeeded = SEEDED_PDAS.has(pk.toBase58());
          const isExpired = Boolean(m.resolved) || endTs <= nowSecs;
          const lZero = i80f48ToNumber(m.lZero);
          const rem = Math.max(endTs - nowSecs, 1);
          const lEff = lZero * Math.sqrt(rem);
          const x = i80f48ToNumber(m.reserveYes);
          const y = i80f48ToNumber(m.reserveNo);
          const priceYes = priceFromReserves(x, y, lEff);
          const pVal = poolValue(priceYes, lEff) / 1_000_000;
          const totalLpShares = i80f48ToNumber(m.totalLpShares);
          const item: EnrichedMarket = {
            pubkey: pk,
            pubkeyStr: pk.toBase58(),
            marketId,
            name: decodeAccountName(m.name) || `Market #${marketId.slice(-6)}`,
            endTs,
            resolved: Boolean(m.resolved),
            winningSide: Number(m.winningSide ?? 0),
            x,
            y,
            lZero,
            lEff,
            priceYes: Number.isFinite(priceYes) ? priceYes : 0.5,
            poolValUsdc: Number.isFinite(pVal) ? pVal : 0,
            totalLpShares: Number.isFinite(totalLpShares) ? totalLpShares : 0,
            isSeededByDeltaPulse: isSeeded,
            isExpired,
          };
          byPda.set(item.pubkeyStr, item);
          if (!isExpired || isSeeded) activeList.push(item);
          else expiredList.push(item);
        } catch {
          // Skip malformed or legacy-layout accounts cleanly
        }
      }

      const sortFn = (a: EnrichedMarket, b: EnrichedMarket) => {
        if (a.isSeededByDeltaPulse !== b.isSeededByDeltaPulse) {
          return a.isSeededByDeltaPulse ? -1 : 1;
        }
        return b.poolValUsdc - a.poolValUsdc;
      };
      activeList.sort(sortFn);
      expiredList.sort((a, b) => b.endTs - a.endTs);

      // Show all active live markets (or top 25 most recent if none currently live)
      const parsed = activeList.length > 0 ? activeList.slice(0, 40) : expiredList.slice(0, 25);

      setMarkets(parsed);
      setSelectedPda((prev) => (prev && byPda.has(prev) ? prev : parsed[0]?.pubkeyStr ?? null));

      // Build multi-outcome groups safely (u64 groupId -> string)
      const gList: EnrichedGroup[] = [];
      for (const { publicKey: gpk, account: g } of rawGroups) {
        try {
          const legCount = Number(g.legCount ?? 0);
          const legKeys: PublicKey[] = (g.legs || []).slice(0, legCount);
          const legs = legKeys
            .map((lk) => byPda.get(lk.toBase58()))
            .filter((x): x is EnrichedMarket => Boolean(x));
          if (legs.length >= 2) {
            const gId = String(g.groupId.toString());
            gList.push({
              groupPdaStr: gpk.toBase58(),
              groupId: gId,
              name: decodeAccountName(g.name) || `Group #${gId.slice(-6)}`,
              resolved: Boolean(g.resolved),
              legs,
            });
          }
        } catch {
          // Skip malformed group accounts
        }
      }
      gList.sort((a, b) => {
        const va = a.legs.reduce((s, l) => s + l.poolValUsdc, 0);
        const vb = b.legs.reduce((s, l) => s + l.poolValUsdc, 0);
        return vb - va;
      });
      setGroups(gList);
    } catch (e) {
      console.error("Failed to fetch Solana Devnet markets:", e);
    } finally {
      setLoadingChain(false);
    }
  }, [client]);

  useEffect(() => {
    if (client) loadChain();
  }, [client, loadChain]);

  const selectedMarket = useMemo(
    () => markets.find((m) => m.pubkeyStr === selectedPda) ?? markets[0] ?? null,
    [markets, selectedPda],
  );

  // 3. Refresh selected market YES/NO token balances + LpPosition
  const loadUserPosition = useCallback(async () => {
    if (!client || !publicKey || !selectedMarket) return;
    try {
      const [yesBal, noBal, rawLp] = await Promise.all([
        getTokenUiBalance(connection, client.yesMint(selectedMarket.pubkey), publicKey),
        getTokenUiBalance(connection, client.noMint(selectedMarket.pubkey), publicKey),
        client.fetchLpPosition(selectedMarket.pubkey, publicKey).catch(() => null),
      ]);
      setSelectedYesBal(yesBal);
      setSelectedNoBal(noBal);
      if (rawLp) {
        const sharesUi = i80f48ToNumber(rawLp.shares);
        const depositedUsdc = Number(rawLp.collateralDeposited.toString()) / 1_000_000;
        const poolSharePct =
          selectedMarket.totalLpShares > 0 ? (sharesUi / selectedMarket.totalLpShares) * 100 : 0;
        setLpPos({ sharesUi, depositedUsdc, poolSharePct });
      } else {
        setLpPos(null);
      }
    } catch {
      setLpPos(null);
    }
  }, [client, connection, publicKey, selectedMarket]);

  useEffect(() => {
    loadUserPosition();
  }, [loadUserPosition]);

  const handleAfterTx = useCallback(
    async (receipt: TxReceipt) => {
      setTxHistory((prev) => [receipt, ...prev].slice(0, 20));
      await Promise.all([refresh(), loadChain(), loadUserPosition()]);
    },
    [refresh, loadChain, loadUserPosition],
  );

  return (
    <div className="shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">ΔP</div>
          <div>
            <h1>DeltaPulse · Solana Perps × Dynamic pm-AMM</h1>
            <div className="brand-sub">
              Perp-Anchored Binary Mispricing, Multi-Outcome Coherence &amp; dC_t LP Harvester on{" "}
              <span className="mono">GV1FM...N16y</span>
            </div>
          </div>
        </div>

        <div className="wallet-pill">
          <span className={`dot ${status === "ready" ? "" : status === "error" ? "err" : "warn"}`} />
          <span className="mono">
            {publicKey ? (
              <a href={solscanAccountUrl(publicKey.toBase58(), "devnet")} target="_blank" rel="noreferrer">
                {publicKey.toBase58().slice(0, 5)}...{publicKey.toBase58().slice(-4)}
              </a>
            ) : (
              "Initializing..."
            )}
          </span>
          <span className="badge green">{(balances?.usdc ?? 0).toFixed(1)} mUSDC</span>
          <span className="badge muted">{(balances?.sol ?? 0).toFixed(3)} SOL</span>
          <button className="btn sm" onClick={requestFaucet} disabled={status === "funding"}>
            {status === "funding" ? "Funding..." : "+ Faucet"}
          </button>
          <button className="btn sm" onClick={() => { loadChain(); refresh(); }} disabled={loadingChain}>
            {loadingChain ? "Syncing..." : "Refresh"}
          </button>
          <button className="btn sm" onClick={reset} title="Generate fresh Devnet burner wallet">
            New Burner
          </button>
        </div>
      </header>

      {error && (
        <div className="banner-err">
          Burner Wallet Faucet Note: {error} — Click &quot;+ Faucet&quot; or &quot;New Burner&quot; to top up Devnet mUSDC + SOL.
        </div>
      )}

      {/* Live Perp & Spot Telemetry Ticker */}
      <section className="ticker-strip">
        {(["SOL", "BTC", "ETH", "JUP"] as AssetSymbol[]).map((sym) => {
          const f = feeds?.[sym];
          return (
            <div className="ticker-card" key={sym}>
              <div className="ticker-row">
                <span className="ticker-sym mono">{sym}-PERP</span>
                <span className="ticker-price mono">
                  {f && f.perpMarkPrice > 0
                    ? `$${f.perpMarkPrice.toLocaleString(undefined, { maximumFractionDigits: sym === "JUP" ? 4 : 2 })}`
                    : "Loading..."}
                </span>
              </div>
              <div className="ticker-meta mono">
                <span className={f && f.change24hPct >= 0 ? "pos" : "neg"}>
                  24h {f ? `${f.change24hPct >= 0 ? "+" : ""}${f.change24hPct}%` : "—"}
                </span>
                <span>
                  8h Fund {f ? `${(f.fundingRate8h * 100).toFixed(4)}%` : "—"} · σ {f ? `${(f.impliedAnnualVol * 100).toFixed(0)}%` : "—"}
                </span>
              </div>
            </div>
          );
        })}
      </section>

      {/* Navigation Tabs */}
      <nav className="tabs">
        <button className={`tab-btn ${tab === "desk" ? "active" : ""}`} onClick={() => setTab("desk")}>
          1. Perp Binary Desk ({markets.length})
        </button>
        <button className={`tab-btn ${tab === "lp" ? "active" : ""}`} onClick={() => setTab("lp")}>
          2. LP &amp; dC_t Harvester
        </button>
        <button className={`tab-btn ${tab === "groups" ? "active" : ""}`} onClick={() => setTab("groups")}>
          3. Multi-Outcome Coherence ({groups.length})
        </button>
        <button className={`tab-btn ${tab === "lvr" ? "active" : ""}`} onClick={() => setTab("lvr")}>
          4. Uniform LVR Proof (pm-AMM vs CPMM/LMSR)
        </button>
        <button className={`tab-btn ${tab === "telemetry" ? "active" : ""}`} onClick={() => setTab("telemetry")}>
          5. Mainnet &amp; Verified On-Chain Proof ({ONCHAIN_PROOF.transactions.length} TXs)
        </button>
      </nav>

      {/* Main Content */}
      {tab === "desk" && (
        <MarketDesk
          markets={markets}
          selectedPda={selectedPda}
          onSelect={setSelectedPda}
          feeds={feeds}
          client={client}
          usdcBalance={balances?.usdc ?? 0}
          solBalance={balances?.sol ?? 0}
          selectedYesBal={selectedYesBal}
          selectedNoBal={selectedNoBal}
          onAfterTx={handleAfterTx}
        />
      )}

      {tab === "lp" && (
        <LpHarvester
          market={selectedMarket}
          client={client}
          lpPosition={lpPos}
          yesBal={selectedYesBal}
          noBal={selectedNoBal}
          usdcBalance={balances?.usdc ?? 0}
          onAfterTx={handleAfterTx}
        />
      )}

      {tab === "groups" && <GroupCoherence groups={groups} client={client} onAfterTx={handleAfterTx} />}

      {tab === "lvr" && <LvrComparisonChart />}

      {tab === "telemetry" && <MainnetTelemetry />}

      {/* Live Session Solscan TX Log */}
      {txHistory.length > 0 && (
        <section className="card" style={{ marginTop: 18 }}>
          <div className="card-header" style={{ marginBottom: 8 }}>
            <div className="card-title">Your Live Session Solana Devnet Receipts ({txHistory.length})</div>
            <span className="badge green">Confirmed On-Chain</span>
          </div>
          <div className="tx-log">
            {txHistory.map((tx) => (
              <div className="tx-item" key={tx.sig}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="badge violet">{tx.kind}</span>
                  <span>{tx.label}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span className="muted mono">{tx.ts}</span>
                  <a className="mono" href={tx.url} target="_blank" rel="noreferrer">
                    {tx.sig.slice(0, 10)}... ↗
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
