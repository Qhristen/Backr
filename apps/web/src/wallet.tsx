/**
 * Wallets: a one-click devnet browser wallet (default; stored in localStorage and Telegram CloudStorage —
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
  /** a browser wallet is saved on this device (it may be behind a connected external wallet) */
  hasBurner: boolean;
  createBurner(): Promise<void>;
  /** restore a browser wallet from a base58 private key (Phantom export) or a JSON byte array */
  importBurner(secret: string): void;
  forgetBurner(): void;
  /** base58 private key of the browser wallet; importable in Phantom and Solflare */
  burnerSecret(): string | null;
  /** disconnect the external wallet; the browser wallet, if any, takes over */
  disconnectExternal(): Promise<void>;
}

const Ctx = createContext<WalletCtx | null>(null);

/** Faucet and wallet errors in plain words. */
export function walletErrorText(e: unknown): string {
  const m = (e as Error)?.message ?? String(e);
  if (/1000\+ test USDC|Faucet limit/i.test(m)) return "You already have 1000+ test USDC, the faucet limit.";
  if (/insufficient lamports|Simulation failed|HTTP 5\d\d/i.test(m)) return "The test USDC faucet is busy. Try again in a minute.";
  if (/failed to fetch|network/i.test(m)) return "Can't reach Backr right now. Check your connection and try again.";
  return m.split("\n")[0];
}

export function BackrWalletProvider({ children }: { children: ReactNode }) {
  const adapter = useWallet();
  const { success } = useToast();
  const [burner, setBurner] = useState<KeypairSigner | null>(null);
  const lastExternal = useRef<string | null>(null);

  useEffect(() => {
    const address = adapter.connected ? adapter.publicKey?.toBase58() ?? null : null;
    if (address && address !== lastExternal.current) success("Wallet connected.");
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

  const save = useCallback((s: KeypairSigner) => {
    const raw = JSON.stringify(s.secretKey());
    localStorage.setItem(KEY, raw);
    cloudSet(KEY, raw);
    setBurner(s);
  }, []);

  const createBurner = useCallback(async () => {
    const s = KeypairSigner.generate();
    save(s);
    try {
      await api.faucet(s.address);
      success("Wallet created with 100 test USDC.");
    } catch (e) {
      success(`Wallet created. ${walletErrorText(e)}`);
    }
    await linkTelegram(s);
  }, [linkTelegram, save, success]);

  const importBurner = useCallback(
    (secret: string) => {
      save(KeypairSigner.fromString(secret));
      success("Wallet restored on this device.");
    },
    [save, success],
  );

  const forgetBurner = useCallback(() => {
    localStorage.removeItem(KEY);
    localStorage.removeItem(PREVIOUS_KEY);
    cloudSet(KEY, "");
    cloudSet(PREVIOUS_KEY, "");
    setBurner(null);
    success("Browser wallet removed from this device.");
  }, [success]);

  const disconnectExternal = useCallback(async () => {
    await adapter.disconnect().catch(() => undefined);
    success("Wallet disconnected.");
  }, [adapter, success]);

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
    hasBurner: !!burner,
    createBurner,
    importBurner,
    forgetBurner,
    burnerSecret: () => burner?.secretBase58() ?? null,
    disconnectExternal,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBackrWallet(): WalletCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("BackrWalletProvider missing");
  return c;
}
