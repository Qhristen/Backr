/**
 * The Telegram group a player arrived from. Group posts link to `/l/<code>`; the code names the market
 * and the group. Once the player has a wallet, they are added to that group's leaderboard (signed).
 */
import { useEffect, useState } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useBackrWallet } from "./wallet";
import { useToast } from "./toast";

const KEY = "backr.group.v1";
const JOINED = "backr.group.joined.v1";
const JOINING = new Set<string>();

export interface StoredGroup {
  code: string;
  title: string | null;
}

export function getGroup(): StoredGroup | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

function setGroup(g: StoredGroup) {
  localStorage.setItem(KEY, JSON.stringify(g));
  window.dispatchEvent(new Event("backr-group"));
}

export function useGroup(): StoredGroup | null {
  const [g, setG] = useState(getGroup);
  useEffect(() => {
    const on = () => setG(getGroup());
    window.addEventListener("backr-group", on);
    return () => window.removeEventListener("backr-group", on);
  }, []);
  return g;
}

/** `/l/:code?side=YES` → remember the group, then open the market with a one-tap order. */
export function LinkRedirect() {
  const { code = "" } = useParams();
  const [sp] = useSearchParams();
  const { data, error } = useQuery({ queryKey: ["link", code], queryFn: () => api.link(code), staleTime: Infinity, retry: 1 });
  useEffect(() => {
    if (data?.group) setGroup({ code, title: data.group.title });
  }, [data, code]);
  if (error) return <Navigate to="/markets" replace />;
  if (!data) return <div className="page muted">Opening…</div>;
  const side = sp.get("side");
  if (!data.marketId) return <Navigate to={data.group ? "/group" : "/markets"} replace />;
  return <Navigate to={`/m/${encodeURIComponent(data.marketId)}${side ? `?side=${side}&oneTap=1` : ""}`} replace />;
}

/** Joins the remembered group once per wallet (no UI). */
export function GroupJoiner() {
  const { signer, address } = useBackrWallet();
  const { success } = useToast();
  const group = useGroup();
  useEffect(() => {
    if (!signer || !address || !group) return;
    const key = `${group.code}:${address}`;
    const done: string[] = JSON.parse(localStorage.getItem(JOINED) ?? "[]");
    if (done.includes(key) || JOINING.has(key)) return;
    JOINING.add(key);
    void api
      .joinGroup(signer, group.code)
      .then(() => {
        localStorage.setItem(JOINED, JSON.stringify([...done, key]));
        success("Joined the group leaderboard.");
      })
      .catch(() => undefined)
      .finally(() => JOINING.delete(key));
  }, [signer, address, group, success]);
  return null;
}
