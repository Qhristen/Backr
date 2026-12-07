/**
 * Wallets: a one-click devnet burner (default; stored in localStorage and Telegram CloudStorage —
 * devnet only, never reuse for mainnet) or an external wallet via Wallet Adapter (Phantom, Solflare).
 * The keeper pays fees, so users need no SOL.
 */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { AdapterSigner, KeypairSigner, type BackrSigner } from "@backr/sdk";
import { api } from "./api";
import { cloudGet, cloudSet, inTelegram, tg } from "./telegram";
import { useToast } from "./toast";

const KEY = "backr.burner.v1";
const PREVIOUS_KEY = "nutmeg.burner.v1";

interface WalletCtx {
  signer: BackrSigner | null;
  address: string | null;
  kind: "burner" | "external" | null;
  createBurner(): Promise<void>;
  forgetBurner(): void;
  burnerSecret(): string | null;
}

const Ctx = createContext<WalletCtx | null>(null);

export function BackrWalletProvider({ children }: { children: ReactNode }) {
  const adapter = useWallet();
  const { success } = useToast();
  const [burner, setBurner] = useState<KeypairSigner | null>(null);
  const lastExternal = useRef<string | null>(null);

  useEffect(() => {
    const address = adapter.connected ? adapter.publicKey?.toBase58() ?? null : null;
    if (address && address !== lastExternal.current) success("External wallet connected.");
    lastExternal.current = address;
  }, [adapter.connected, adapter.publicKey, success]);

  useEffect(() => {
    void (async () => {
      const raw = localStorage.getItem(KEY) ?? (await cloudGet(KEY)) ?? localStorage.getItem(PREVIOUS_KEY) ?? (await cloudGet(PREVIOUS_KEY));
      if (raw) {
        try {
          const s = KeypairSigner.fromSecret(JSON.parse(raw));
          localStorage.setItem(KEY, raw);
          cloudSet(KEY, raw);
          setBurner(s);
        } catch {
          /* ignore corrupt */
        }
      }
    })();
  }, []);

  const linkTelegram = useCallback(async (s: BackrSigner) => {
    if (!inTelegram || !tg) return;
    await api.linkTelegram(s, tg.initData).catch(() => undefined);
  }, []);

  const createBurner = useCallback(async () => {
    const s = KeypairSigner.generate();
    const raw = JSON.stringify(s.secretKey());
    localStorage.setItem(KEY, raw);
    cloudSet(KEY, raw);
    setBurner(s);
    success("Devnet wallet created.");
    await api.faucet(s.address).catch(() => undefined);
    await linkTelegram(s);
  }, [linkTelegram, success]);

  const forgetBurner = useCallback(() => {
    localStorage.removeItem(KEY);
    localStorage.removeItem(PREVIOUS_KEY);
    cloudSet(KEY, "");
    cloudSet(PREVIOUS_KEY, "");
    setBurner(null);
    success("Browser wallet removed from this device.");
  }, [success]);

  const external = useMemo(
    () => (adapter.connected && adapter.publicKey ? new AdapterSigner(adapter as any) : null),
    [adapter.connected, adapter.publicKey, adapter],
  );

  useEffect(() => {
    if (burner) void linkTelegram(burner);
  }, [burner, linkTelegram]);

  const signer: BackrSigner | null = external ?? burner;
  const value: WalletCtx = {
    signer,
    address: signer?.address ?? null,
    kind: external ? "external" : burner ? "burner" : null,
    createBurner,
    forgetBurner,
    burnerSecret: () => (burner ? JSON.stringify(burner.secretKey()) : null),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBackrWallet(): WalletCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("BackrWalletProvider missing");
  return c;
}
