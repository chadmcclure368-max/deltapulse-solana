import rawProof from "../data/onchain_proof.json";

export interface ProofMarket {
  marketId: number;
  marketPda: string;
  name: string;
  initialPriceBps: number;
  initialDepositUsdc: number;
  signature: string;
  appUrl: string;
}

export interface ProofTransaction {
  kind: string;
  wallet: string;
  marketName: string;
  marketPda: string | null;
  amountUsdc: number;
  signature: string;
  solscanUrl: string;
  timestamp: string;
}

export interface OnchainProofData {
  generatedAt: string | null;
  cluster: string;
  programId: string;
  usdcMint: string;
  builderWallet: string | null;
  traderWallets: string[];
  markets: ProofMarket[];
  groups: unknown[];
  transactions: ProofTransaction[];
  summary: {
    marketsCreated: number;
    groupMarketsCreated: number;
    uniqueWallets: number;
    totalSwaps: number;
    totalVolumeUsdc: number;
    estimatedFeesUsdc: number;
    lpDeposits: number;
    accrualsAndHarvests: number;
  };
}

export const ONCHAIN_PROOF: OnchainProofData = rawProof as unknown as OnchainProofData;
