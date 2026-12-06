import { useCallback, useEffect, useMemo, useState } from "react";
import { Connection, Keypair } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import {
  DEVNET,
  type Balances,
  createBurnerClient,
  ensureFunded,
  exportBurner,
  fundBurner,
  getBalances,
  loadOrCreateBurner,
  resetBurner,
} from "./burner";

export type BurnerStatus = "loading" | "funding" | "ready" | "error";

export function useBurnerWallet(opts: { storageKey?: string; rpc?: string } = {}) {
  const { storageKey, rpc = DEVNET.rpc } = opts;
  const connection = useMemo(() => new Connection(rpc, "confirmed"), [rpc]);
  const [keypair, setKeypair] = useState<Keypair | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [status, setStatus] = useState<BurnerStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [lastFundSig, setLastFundSig] = useState<string | null>(null);

  useEffect(() => {
    setKeypair(loadOrCreateBurner(storageKey));
  }, [storageKey]);

  const client: PmAmmClient | null = useMemo(
    () => (keypair ? createBurnerClient(connection, keypair) : null),
    [connection, keypair],
  );

  useEffect(() => {
    if (!keypair) return;
    let cancelled = false;
    setStatus("funding");
    ensureFunded(connection, keypair.publicKey).then(({ balances: b, fund }) => {
      if (cancelled) return;
      setBalances(b);
      if (fund?.funded && fund.signature) setLastFundSig(fund.signature);
      const empty = b.sol === 0 || b.usdc === 0;
      if (fund && !fund.funded && empty) {
        setError(fund.reason);
        setStatus("error");
      } else {
        setError(null);
        setStatus("ready");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [connection, keypair]);

  const refresh = useCallback(async () => {
    if (keypair) {
      setBalances(await getBalances(connection, keypair.publicKey));
    }
  }, [connection, keypair]);

  const requestFaucet = useCallback(async () => {
    if (!keypair) return null;
    setStatus("funding");
    const res = await fundBurner(connection, keypair.publicKey);
    const b = await getBalances(connection, keypair.publicKey);
    setBalances(b);
    if (res.funded) {
      setLastFundSig(res.signature);
      setError(null);
    } else {
      setError(res.reason);
    }
    setStatus("ready");
    return res;
  }, [connection, keypair]);

  const publicKey = useMemo(() => keypair?.publicKey ?? null, [keypair]);

  return {
    publicKey,
    client,
    connection,
    balances,
    status,
    error,
    lastFundSig,
    refresh,
    requestFaucet,
    exportKey: () => exportBurner(storageKey),
    reset: () => {
      resetBurner(storageKey);
      setKeypair(loadOrCreateBurner(storageKey));
    },
  };
}
