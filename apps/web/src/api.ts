import { useEffect } from "react";
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { BackrClient } from "@backr/sdk";

const base = (import.meta.env.VITE_API_URL as string | undefined) ?? window.location.origin;
export const api = new BackrClient(base);

export const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchInterval: 5000, staleTime: 1000, retry: 1 } },
});

/** Server-sent events → invalidate the affected queries (with polling as the fallback). */
export function useLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => {
    let unsub: (() => void) | null = null;
    try {
      unsub = api.subscribe((e) => {
        if (e.type === "market" || e.type === "round" || e.type === "order") {
          void qc.invalidateQueries({ queryKey: ["markets"] });
          if (e.marketId) void qc.invalidateQueries({ queryKey: ["market", e.marketId] });
        }
        if (e.type === "round" || e.type === "order") {
          void qc.invalidateQueries({ queryKey: ["orders"] });
          void qc.invalidateQueries({ queryKey: ["positions"] });
          void qc.invalidateQueries({ queryKey: ["wallet"] });
        }
        if (e.type === "activity") void qc.invalidateQueries({ queryKey: ["activity"] });
      });
    } catch {
      /* polling only */
    }
    return () => unsub?.();
  }, [qc]);
}

export const useConfig = () => useQuery({ queryKey: ["config"], queryFn: () => api.config(), refetchInterval: false, staleTime: Infinity });
export const useAllMarkets = () => useQuery({ queryKey: ["markets", "history"], queryFn: () => api.markets() });
export const useMarket = (id: string) => useQuery({ queryKey: ["market", id], queryFn: () => api.getMarket(id), refetchInterval: 3000 });
export const useCommitmentProofs = (id: string) => useQuery({ queryKey: ["market", id, "proofs"], queryFn: () => api.commitmentProofs(id), enabled: !!id });
export const useCommitmentComments = (id: string) => useQuery({ queryKey: ["market", id, "comments"], queryFn: () => api.commitmentComments(id), enabled: !!id });
export const useMarketEvidence = (id: string, enabled: boolean) => useQuery({ queryKey: ["market", id, "evidence"], queryFn: () => api.evidence(id), enabled });
export const useCreatorProfile = (wallet: string) => useQuery({ queryKey: ["creator", wallet], queryFn: () => api.creatorProfile(wallet), enabled: !!wallet });
export const useRounds = (id: string) => useQuery({ queryKey: ["market", id, "rounds"], queryFn: () => api.rounds(id) });
export const useActivity = (q: { marketNonce?: number; marketId?: string; limit?: number }) =>
  useQuery({ queryKey: ["activity", q], queryFn: () => api.activity(q) });
export const useLeaderboard = () => useQuery({ queryKey: ["leaderboard"], queryFn: () => api.leaderboard() });
export const useAgents = () => useQuery({ queryKey: ["agents"], queryFn: () => api.agents() });
export const useOrders = (wallet?: string, marketId?: string) =>
  useQuery({ queryKey: ["orders", wallet, marketId], queryFn: () => api.orders({ wallet, marketId }), enabled: !!(wallet || marketId) });
export const usePositions = (wallet?: string) =>
  useQuery({ queryKey: ["positions", wallet], queryFn: () => api.positions(wallet!), enabled: !!wallet });
export const useWalletInfo = (wallet?: string) =>
  useQuery({ queryKey: ["wallet", wallet], queryFn: () => api.wallet(wallet!), enabled: !!wallet });
