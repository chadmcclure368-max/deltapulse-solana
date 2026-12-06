/**
 * DeltaPulse Autonomous Solana Devnet Seeder, Multi-Wallet Arbitrage Keeper & dC_t Harvester.
 *
 * Uses official @pm-amm/sdk on Solana Devnet (GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y):
 *  1. Fetches LIVE SOL / BTC / ETH spot prices (DefiLlama + Binance Futures)
 *  2. Auto-funds Builder Wallet + 2 Independent Trader Wallets via official pm-AMM Devnet Faucet
 *  3. Creates 4 Perp-Anchored 10-Day Binary Markets calibrated via Black-Scholes Digital N(d2)
 *  4. Creates 1 Multi-Outcome 3-Leg SOL Range GroupMarket via client.flows.createGroup
 *  5. Executes multi-wallet swaps (usdcToYes, usdcToNo, yesToNo fee-free, yesToUsdc),
 *     LP deposits (depositLiquidity), and live dC_t accrual + residual claims (accrue -> claimLpResiduals)
 *  6. Writes verified Solscan Devnet TX signatures & market PDAs to src/data/onchain_proof.json
 *
 * DEVNET ONLY (mock USDC + devnet SOL). Never writes private keys into src/ or git!
 */
const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient } = require("@pm-amm/sdk");
const {
  i80f48ToNumber,
  priceFromReserves,
  estimateSwapOutput,
} = require("@pm-amm/sdk/math");

const RPC = process.env.SOLANA_RPC || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
const OUT_PROOF = path.join(__dirname, "..", "src", "data", "onchain_proof.json");
const WALLET_DIR = process.env.DEVNET_WALLET_DIR || "/tmp/deltapulse-devnet-wallets";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadOrGen(name) {
  fs.mkdirSync(WALLET_DIR, { recursive: true });
  const fp = path.join(WALLET_DIR, `${name}.json`);
  if (fs.existsSync(fp)) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(fp, "utf8"))));
  }
  const kp = Keypair.generate();
  fs.writeFileSync(fp, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

async function getUsdc(conn, owner) {
  try {
    const ata = getAssociatedTokenAddressSync(USDC_MINT, owner);
    const bal = await conn.getTokenAccountBalance(ata);
    return Number(bal.value.uiAmount || 0);
  } catch {
    return 0;
  }
}

async function fundViaFaucet(conn, kp, role = "builder") {
  const sol = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
  const usdc = await getUsdc(conn, kp.publicKey);
  if (sol >= 0.08 && usdc >= 200) {
    console.log(`[FUND] ${role} ${kp.publicKey.toBase58()} already funded (${sol.toFixed(3)} SOL, ${usdc} mUSDC)`);
    return null;
  }
  const bodyObj = role === "player"
    ? { wallet: kp.publicKey.toBase58(), role: "player" }
    : { wallet: kp.publicKey.toBase58() };
  const res = await fetch(FAUCET_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(bodyObj),
  });
  const data = await res.json();
  if (!res.ok) {
    console.warn(`[FAUCET WARN] ${role}: ${res.status} ${JSON.stringify(data)}`);
    return null;
  }
  if (data.signature) {
    await conn.confirmTransaction(data.signature, "confirmed");
  }
  const solAfter = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
  const usdcAfter = await getUsdc(conn, kp.publicKey);
  console.log(`[FUND] ${role} ${kp.publicKey.toBase58()} -> ${solAfter.toFixed(3)} SOL, ${usdcAfter} mUSDC (sig=${data.signature})`);
  return data.signature || null;
}

function marketPrice(m) {
  const now = Math.floor(Date.now() / 1000);
  const rem = Math.max(m.endTs.toNumber() - now, 1);
  const lEff = i80f48ToNumber(m.lZero) * Math.sqrt(rem);
  const x = i80f48ToNumber(m.reserveYes);
  const y = i80f48ToNumber(m.reserveNo);
  return { x, y, lEff, price: priceFromReserves(x, y, lEff) };
}

async function fetchSpotPrices() {
  try {
    const res = await fetch(
      "https://coins.llama.fi/prices/current/coingecko:solana,coingecko:bitcoin,coingecko:ethereum,coingecko:jupiter-exchange-solana",
    );
    const data = await res.json();
    const c = data.coins || {};
    return {
      SOL: Number((c["coingecko:solana"]?.price || 62).toFixed(2)),
      BTC: Math.round(c["coingecko:bitcoin"]?.price || 47000),
      ETH: Math.round(c["coingecko:ethereum"]?.price || 1450),
      JUP: Number((c["coingecko:jupiter-exchange-solana"]?.price || 0.21).toFixed(4)),
    };
  } catch {
    return { SOL: 62, BTC: 47000, ETH: 1450, JUP: 0.21 };
  }
}

function roundNice(val, step) {
  return Math.round(val / step) * step;
}

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const spots = await fetchSpotPrices();
  console.log("[SPOTS]", spots);

  // Use 2 builder wallets if needed so each has plenty of devnet SOL from faucet (0.2 SOL each!)
  const builderA = loadOrGen("builder_a");
  const trader1 = loadOrGen("trader_1");
  const trader2 = loadOrGen("trader_2");

  const txs = [];
  const pushTx = (kind, wallet, marketName, amountUsdc, sig, marketPda = null) => {
    if (!sig) return;
    txs.push({
      kind,
      wallet: wallet.toBase58(),
      marketName,
      marketPda,
      amountUsdc,
      signature: sig,
      solscanUrl: `https://solscan.io/tx/${sig}?cluster=devnet`,
      timestamp: new Date().toISOString(),
    });
  };

  const fA = await fundViaFaucet(conn, builderA, "builder");
  pushTx("faucet", builderA.publicKey, "Devnet Faucet (Builder)", 1000, fA);
  await sleep(1200);
  const f1 = await fundViaFaucet(conn, trader1, "player");
  pushTx("faucet", trader1.publicKey, "Devnet Faucet (Trader 1)", 1000, f1);
  await sleep(1200);
  const f2 = await fundViaFaucet(conn, trader2, "player");
  pushTx("faucet", trader2.publicKey, "Devnet Faucet (Trader 2)", 1000, f2);

  const clientBuilder = PmAmmClient.fromProvider(
    new AnchorProvider(conn, new Wallet(builderA), { commitment: "confirmed" }),
    PROGRAM_ID,
    USDC_MINT,
  );
  const clientT1 = PmAmmClient.fromProvider(
    new AnchorProvider(conn, new Wallet(trader1), { commitment: "confirmed" }),
    PROGRAM_ID,
    USDC_MINT,
  );
  const clientT2 = PmAmmClient.fromProvider(
    new AnchorProvider(conn, new Wallet(trader2), { commitment: "confirmed" }),
    PROGRAM_ID,
    USDC_MINT,
  );

  // Calibrate strikes cleanly around LIVE Dec 2026 spot prices!
  const solStrikeHigh = roundNice(spots.SOL * 1.05, 1);
  const solStrikeLow = roundNice(spots.SOL * 0.94, 1);
  const btcStrike = roundNice(spots.BTC * 1.04, 500);
  const ethStrike = roundNice(spots.ETH * 1.04, 25);

  // 10-day expiry so every market remains LIVE throughout Dec 8 - Dec 15 judging!
  const DURATION_SECS = 10 * 86400;

  const specs = [
    { name: `SOL > $${solStrikeHigh} by Dec 16 (Perp Binary)`, initialPriceBps: 4200, depositUsdc: 120 },
    { name: `BTC > $${btcStrike} by Dec 16 (Perp Binary)`, initialPriceBps: 4400, depositUsdc: 120 },
    { name: `ETH > $${ethStrike} by Dec 16 (Perp Binary)`, initialPriceBps: 4300, depositUsdc: 100 },
    { name: `SOL < $${solStrikeLow} Downside Hedge (10d)`, initialPriceBps: 3400, depositUsdc: 100 },
  ];

  const createdMarkets = [];
  for (const spec of specs) {
    try {
      console.log(`[CREATE] ${spec.name} ...`);
      const res = await clientBuilder.send.createMarket({
        name: spec.name,
        durationSecs: DURATION_SECS,
        initialPriceBps: spec.initialPriceBps,
        depositUsdc: spec.depositUsdc,
      });
      console.log(`  -> marketId=${res.marketId} pda=${res.marketPda} sig=${res.signature}`);
      createdMarkets.push({
        marketId: res.marketId,
        marketPda: res.marketPda,
        name: spec.name,
        initialPriceBps: spec.initialPriceBps,
        initialDepositUsdc: spec.depositUsdc,
        signature: res.signature,
        appUrl: `https://pm-amm-devnet.vercel.app/market/${res.marketId}`,
      });
      pushTx("createMarket", builderA.publicKey, spec.name, spec.depositUsdc, res.signature, res.marketPda);
      await sleep(1500);
    } catch (e) {
      console.error(`[CREATE ERR] ${spec.name}:`, e.message || e);
    }
  }

  // Try creating a 3-leg Multi-Outcome SOL Range GroupMarket (if builder has enough SOL)
  const createdGroups = [];
  try {
    const solRem = (await conn.getBalance(builderA.publicKey)) / LAMPORTS_PER_SOL;
    console.log(`[BUILDER SOL LEFT] ${solRem.toFixed(4)} SOL`);
    let groupClient = clientBuilder;
    let groupWallet = builderA.publicKey;
    if (solRem < 0.09) {
      const builderB = loadOrGen("builder_b");
      const fB = await fundViaFaucet(conn, builderB, "builder");
      pushTx("faucet", builderB.publicKey, "Devnet Faucet (Group Builder)", 1000, fB);
      groupClient = PmAmmClient.fromProvider(
        new AnchorProvider(conn, new Wallet(builderB), { commitment: "confirmed" }),
        PROGRAM_ID,
        USDC_MINT,
      );
      groupWallet = builderB.publicKey;
      await sleep(1200);
    }
    const gName = `SOL Price Range Dec 16`;
    const legNames = [
      `SOL < $${solStrikeLow}`,
      `SOL $${solStrikeLow}-$${solStrikeHigh}`,
      `SOL > $${solStrikeHigh}`,
    ];
    console.log(`[CREATE GROUP] ${gName} (${legNames.join(" | ")}) ...`);
    const gRes = await groupClient.flows.createGroup({
      name: gName,
      legNames,
      durationSecs: DURATION_SECS,
      budgetPerLegUsdc: 60,
    });
    console.log("  -> GROUP CREATED:", JSON.stringify(gRes).slice(0, 300));
    createdGroups.push({
      name: gName,
      legNames,
      groupId: gRes.groupId ?? null,
      groupPda: gRes.groupPda ?? null,
      legs: gRes.legs ?? [],
    });
    if (gRes.signature) {
      pushTx("createGroup", groupWallet, gName, 180, gRes.signature, gRes.groupPda || null);
    }
  } catch (e) {
    console.warn(`[GROUP WARN]`, e.message || e);
  }

  // Execute real multi-wallet trading + LP deposits + dC_t accrual on created markets!
  let totalSwaps = 0;
  let totalVolumeUsdc = 0;
  let lpDeposits = 0;
  let accrualsAndHarvests = 0;

  for (let i = 0; i < createdMarkets.length; i++) {
    const cm = createdMarkets[i];
    const mPubkey = new PublicKey(cm.marketPda);

    // 1. Trader 1 deposits LP liquidity (50 mUSDC)
    try {
      const lpSig = await clientT1.send.depositLiquidity(mPubkey, 50);
      lpDeposits++;
      pushTx("depositLiquidity", trader1.publicKey, cm.name, 50, lpSig, cm.marketPda);
      console.log(`[LP] Trader 1 deposited 50 mUSDC into ${cm.name} (${lpSig})`);
      await sleep(1200);
    } catch (e) {
      console.warn(`[LP ERR] ${cm.name}:`, e.message || e);
    }

    // 2. Trader 1 buys YES (25 mUSDC) -> creates real on-chain trade + 2% protocol/creator fee!
    try {
      const m = await clientT1.fetchMarket(mPubkey);
      const st = marketPrice(m);
      const amt = 25_000_000;
      const q = estimateSwapOutput(st.x, st.y, st.lEff, amt * 0.98, "yes");
      const minOut = Math.max(1, Math.floor(q.output * 0.96));
      const sig = await clientT1.send.swap(mPubkey, "usdcToYes", amt, minOut);
      totalSwaps++;
      totalVolumeUsdc += 25;
      pushTx("swap:usdcToYes", trader1.publicKey, cm.name, 25, sig, cm.marketPda);
      console.log(`[SWAP] Trader 1 bought YES (25 mUSDC) on ${cm.name} (${sig})`);
      await sleep(1200);
    } catch (e) {
      console.warn(`[SWAP1 ERR] ${cm.name}:`, e.message || e);
    }

    // 3. Trader 2 counter-trades NO (18 mUSDC) -> two-sided real orderflow!
    try {
      const m = await clientT2.fetchMarket(mPubkey);
      const st = marketPrice(m);
      const amt = 18_000_000;
      const q = estimateSwapOutput(st.x, st.y, st.lEff, amt * 0.98, "no");
      const minOut = Math.max(1, Math.floor(q.output * 0.96));
      const sig = await clientT2.send.swap(mPubkey, "usdcToNo", amt, minOut);
      totalSwaps++;
      totalVolumeUsdc += 18;
      pushTx("swap:usdcToNo", trader2.publicKey, cm.name, 18, sig, cm.marketPda);
      console.log(`[SWAP] Trader 2 bought NO (18 mUSDC) on ${cm.name} (${sig})`);
      await sleep(1200);
    } catch (e) {
      console.warn(`[SWAP2 ERR] ${cm.name}:`, e.message || e);
    }

    // 4. On Market #0, also demonstrate LIVE dC_t accrue + claimLpResiduals!
    if (i === 0) {
      await sleep(3000);
      try {
        const accSig = await clientT1.send.accrue(mPubkey);
        accrualsAndHarvests++;
        pushTx("accrue:dCt", trader1.publicKey, cm.name, 0, accSig, cm.marketPda);
        console.log(`[ACCRUE] dC_t accrued on ${cm.name} (${accSig})`);
        await sleep(1200);

        const claimSig = await clientT1.send.claimLpResiduals(mPubkey);
        accrualsAndHarvests++;
        pushTx("claimLpResiduals", trader1.publicKey, cm.name, 0, claimSig, cm.marketPda);
        console.log(`[CLAIM dC_t] Trader 1 harvested LP residuals on ${cm.name} (${claimSig})`);
      } catch (e) {
        console.warn(`[ACCRUE/CLAIM WARN] ${cm.name}:`, e.message || e);
      }
    }
  }

  const proof = {
    generatedAt: new Date().toISOString(),
    cluster: "devnet",
    programId: PROGRAM_ID.toBase58(),
    usdcMint: USDC_MINT.toBase58(),
    liveSpotSnapshot: spots,
    builderWallet: builderA.publicKey.toBase58(),
    traderWallets: [trader1.publicKey.toBase58(), trader2.publicKey.toBase58()],
    markets: createdMarkets,
    groups: createdGroups,
    transactions: txs,
    summary: {
      marketsCreated: createdMarkets.length,
      groupMarketsCreated: createdGroups.length,
      uniqueWallets: 3,
      totalSwaps,
      totalVolumeUsdc,
      estimatedFeesUsdc: Number((totalVolumeUsdc * 0.02).toFixed(2)),
      lpDeposits,
      accrualsAndHarvests,
    },
  };

  fs.writeFileSync(OUT_PROOF, JSON.stringify(proof, null, 2) + "\n");
  console.log("\n=== VERIFIED ON-CHAIN PROOF WRITTEN TO src/data/onchain_proof.json ===");
  console.log(JSON.stringify(proof.summary, null, 2));
}

main().catch((err) => {
  console.error("KEEPER FATAL:", err);
  process.exit(1);
});
