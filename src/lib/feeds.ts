/**
 * Live CORS-clean crypto spot & perpetual futures telemetry feeds.
 * Sources: Binance Futures PremiumIndex (mark/index/8h funding) + DefiLlama Coins + CoinGecko.
 */

export type AssetSymbol = "SOL" | "BTC" | "ETH" | "JUP";

export interface AssetPerpFeed {
  symbol: AssetSymbol;
  spotPrice: number;
  perpMarkPrice: number;
  perpIndexPrice: number;
  basisBps: number; // (mark - index) / index * 10000
  fundingRate8h: number; // e.g. 0.0001 = 0.01% per 8h
  annualizedFundingPct: number; // fundingRate8h * 3 * 365 * 100
  change24hPct: number;
  impliedAnnualVol: number; // calibrated from 24h realized move + baseline asset vol
  source: string;
  updatedAt: number;
}

const DEFAULT_BASE_VOL: Record<AssetSymbol, number> = {
  SOL: 0.78,
  BTC: 0.52,
  ETH: 0.64,
  JUP: 0.92,
};

const BINANCE_SYMBOLS: Record<AssetSymbol, string> = {
  SOL: "SOLUSDT",
  BTC: "BTCUSDT",
  ETH: "ETHUSDT",
  JUP: "JUPUSDT",
};

const LLAMA_IDS: Record<AssetSymbol, string> = {
  SOL: "coingecko:solana",
  BTC: "coingecko:bitcoin",
  ETH: "coingecko:ethereum",
  JUP: "coingecko:jupiter-exchange-solana",
};

const CG_IDS: Record<AssetSymbol, string> = {
  SOL: "solana",
  BTC: "bitcoin",
  ETH: "ethereum",
  JUP: "jupiter-exchange-solana",
};

async function safeJson<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(id);
  }
}

export async function fetchLivePerpFeeds(): Promise<Record<AssetSymbol, AssetPerpFeed>> {
  const [llamaRaw, cgRaw, ...binanceRaw] = await Promise.all([
    safeJson<{ coins?: Record<string, { price: number; timestamp: number }> }>(
      `https://coins.llama.fi/prices/current/${Object.values(LLAMA_IDS).join(",")}`,
    ),
    safeJson<Record<string, { usd?: number; usd_24h_change?: number }>>(
      `https://api.coingecko.com/api/v3/simple/price?ids=${Object.values(CG_IDS).join(",")}&vs_currencies=usd&include_24hr_change=true`,
    ),
    ...(["SOL", "BTC", "ETH", "JUP"] as AssetSymbol[]).map((sym) =>
      safeJson<{
        symbol: string;
        markPrice: string;
        indexPrice: string;
        lastFundingRate: string;
      }>(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${BINANCE_SYMBOLS[sym]}`),
    ),
  ]);

  const now = Date.now();
  const binMap = new Map<AssetSymbol, { mark: number; index: number; funding: number }>();
  (["SOL", "BTC", "ETH", "JUP"] as AssetSymbol[]).forEach((sym, i) => {
    const item = binanceRaw[i];
    if (item && Number(item.markPrice) > 0) {
      binMap.set(sym, {
        mark: Number(item.markPrice),
        index: Number(item.indexPrice) || Number(item.markPrice),
        funding: Number(item.lastFundingRate) || 0,
      });
    }
  });

  const out = {} as Record<AssetSymbol, AssetPerpFeed>;
  for (const sym of ["SOL", "BTC", "ETH", "JUP"] as AssetSymbol[]) {
    const llamaPrice = llamaRaw?.coins?.[LLAMA_IDS[sym]]?.price ?? 0;
    const cg = cgRaw?.[CG_IDS[sym]];
    const bin = binMap.get(sym);

    const spotPrice = bin?.index || llamaPrice || cg?.usd || 0;
    const perpMarkPrice = bin?.mark || spotPrice;
    const perpIndexPrice = bin?.index || spotPrice;
    const fundingRate8h = bin?.funding ?? 0;
    const change24hPct = cg?.usd_24h_change ?? 0;
    const basisBps =
      perpIndexPrice > 0 ? Math.round(((perpMarkPrice - perpIndexPrice) / perpIndexPrice) * 10_000) : 0;

    // Blend baseline crypto implied vol with realized 24h move (annualized = |r_1d| * sqrt(365))
    const realized1d = Math.abs(change24hPct) / 100;
    const realizedAnn = realized1d * Math.sqrt(365);
    const impliedAnnualVol = Number(
      Math.min(1.8, Math.max(0.28, 0.7 * DEFAULT_BASE_VOL[sym] + 0.3 * Math.min(1.6, realizedAnn))).toFixed(3),
    );

    const sources: string[] = [];
    if (bin) sources.push("Binance Perp");
    if (llamaPrice > 0) sources.push("DefiLlama");
    if (cg?.usd) sources.push("CoinGecko");

    out[sym] = {
      symbol: sym,
      spotPrice,
      perpMarkPrice,
      perpIndexPrice,
      basisBps,
      fundingRate8h,
      annualizedFundingPct: Number((fundingRate8h * 3 * 365 * 100).toFixed(2)),
      change24hPct: Number(change24hPct.toFixed(2)),
      impliedAnnualVol,
      source: sources.join(" + ") || "Offline",
      updatedAt: now,
    };
  }
  return out;
}
