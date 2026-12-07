import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { GroupStandingDto } from "@backr/sdk";
import { api } from "../api";
import { signedUsd } from "../components/ui";
import { useGroup } from "../group";
import { useBackrWallet } from "../wallet";

function Table({ rows, me }: { rows: GroupStandingDto[]; me: string | null }) {
  if (!rows.length) return <div className="card empty-panel"><p>No settled calls yet. Results appear after market review.</p></div>;
  return (
    <div className="card table-panel">
    <table className="table">
      <thead>
        <tr>
          <th>#</th>
          <th>Player</th>
          <th>Called right</th>
          <th>P&amp;L</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.wallet} className={r.wallet === me ? "me" : ""}>
            <td>{i + 1}</td>
            <td>
              {r.name}
              {r.wallet === me ? " (you)" : ""}
            </td>
            <td>
              {r.correct} for {r.calls}
            </td>
            <td className={r.pnl >= 0 ? "ok" : "err"}>{signedUsd(r.pnl)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

export function GroupPage() {
  const group = useGroup();
  const { address } = useBackrWallet();
  const { data, error } = useQuery({
    queryKey: ["group", group?.code],
    queryFn: () => api.groupLeaderboard(group!.code),
    enabled: !!group,
  });
  if (!group)
    return (
      <div className="page prose">
        <div className="page-title"><span className="eyebrow">Community</span><h1>Your group</h1></div>
        <section className="card">
        <p>
          Add the bot to your Telegram group to share commitment markets and trade links. Group members can compare settled calls here.
        </p>
        <p className="muted">Open a market from the group chat to join its table.</p>
        </section>
      </div>
    );
  if (error) return <div className="page err">{(error as Error).message}</div>;
  return (
    <div className="page">
      <div className="page-title"><span className="eyebrow">Community</span><h1>{data?.title ?? group.title ?? "Your group"}</h1>
      <p className="muted small">
        {data ? `${data.members} player${data.members === 1 ? "" : "s"}` : "…"} · a call is the side you hold when a market settles. Ranked by
        calls right, then P&amp;L.
      </p></div>
      <h2>{data ? data.periodLabel[0]!.toUpperCase() + data.periodLabel.slice(1) : "Last 7 days"}</h2>
      <Table rows={data?.period ?? []} me={address} />
      <h2>All time</h2>
      <Table rows={data?.allTime ?? []} me={address} />
      <p className="small">
        <Link to="/">See open markets →</Link>
      </p>
    </div>
  );
}
