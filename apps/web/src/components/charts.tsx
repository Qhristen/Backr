/**
 * Hand-rolled SVG charts (dataviz method: thin marks, recessive axes, hover layer, selective direct
 * labels, legend for ≥2 series, validated categorical slots 1–2 for YES/NO; text in text inks).
 */
import { useMemo, useRef, useState } from "react";
import { type RoundDto, clearRound, demandCurves, formatShares } from "@backr/sdk";

const W = 640;
const H = 220;
const PAD = { l: 40, r: 16, t: 16, b: 28 };
const iw = W - PAD.l - PAD.r;
const ih = H - PAD.t - PAD.b;

function usePointer(onMove: (xFrac: number) => void) {
  const ref = useRef<SVGSVGElement>(null);
  const handler = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const x = ((e.clientX - r.left) / r.width) * W;
    onMove(Math.min(1, Math.max(0, (x - PAD.l) / iw)));
  };
  return { ref, handler };
}

/** Clearing price per round (YES ¢) with the opening reference as a dashed line. */
export function PriceChart({ rounds, fairTick }: { rounds: RoundDto[]; fairTick: number }) {
  const pts = useMemo(() => rounds.filter((r) => r.status === "cleared" && r.volume > 0).sort((a, b) => a.round - b.round), [rounds]);
  const [hover, setHover] = useState<number | null>(null);
  const { ref, handler } = usePointer((f) => setHover(pts.length ? Math.round(f * Math.max(0, pts.length - 1)) : null));
  const x = (i: number) => PAD.l + (pts.length <= 1 ? iw / 2 : (i / (pts.length - 1)) * iw);
  const y = (c: number) => PAD.t + ih - (c / 100) * ih;
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.price).toFixed(1)}`).join("");
  const last = pts[pts.length - 1];
  const hp = hover != null ? pts[hover] : null;

  return (
    <figure className="viz">
      <figcaption className="viz-title">Clearing price by round (YES ¢)</figcaption>
      {pts.length === 0 ? (
        <p className="muted small">No matched rounds yet. The opening reference is {fairTick}¢.</p>
      ) : (
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="viz-svg" onPointerMove={handler} onPointerLeave={() => setHover(null)} role="img" aria-label={`Clearing price line; last ${last?.price}¢, opening reference ${fairTick}¢`}>
          {[0, 25, 50, 75, 100].map((g) => (
            <g key={g}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(g)} y2={y(g)} className="grid" />
              <text x={PAD.l - 6} y={y(g) + 4} className="tick" textAnchor="end">{g}¢</text>
            </g>
          ))}
          <line x1={PAD.l} x2={W - PAD.r} y1={y(fairTick)} y2={y(fairTick)} className="ref" />
          <text x={W - PAD.r} y={y(fairTick) - 6} className="ref-label" textAnchor="end">Opening {fairTick}¢</text>
          <path d={path} className="line yes" />
          {pts.map((p, i) => (
            <circle key={p.round} cx={x(i)} cy={y(p.price)} r={4} className="dot yes" />
          ))}
          {last && (
            <text x={x(pts.length - 1) + (pts.length > 1 ? -8 : 10)} y={y(last.price) - 10} className="label" textAnchor={pts.length > 1 ? "end" : "start"}>
              {last.price}¢
            </text>
          )}
          {hp && hover != null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={PAD.t + ih} className="crosshair" />
              <circle cx={x(hover)} cy={y(hp.price)} r={6} className="dot yes ring" />
            </g>
          )}
          <text x={PAD.l} y={H - 6} className="tick">round {pts[0]!.round + 1}</text>
          <text x={W - PAD.r} y={H - 6} className="tick" textAnchor="end">round {last!.round + 1}</text>
        </svg>
      )}
      {hp && (
        <div className="tooltip">
          Round {hp.round + 1}: <b>{hp.price}¢</b> YES · {100 - hp.price}¢ NO · {formatShares(hp.volume)} shares matched
        </div>
      )}
    </figure>
  );
}

/**
 * This round's book as cumulative demand on the YES-price axis: YES buyers willing to pay ≥ P and
 * NO buyers willing to pay ≥ 100−P. The curves cross where the round will clear.
 */
export function BookDepth({ yes, no, lastPrice }: { yes: number[]; no: number[]; lastPrice: number | null }) {
  const { dy, dn } = useMemo(() => demandCurves(yes, no), [yes, no]);
  const preview = useMemo(() => clearRound(yes, no, lastPrice ?? 0), [yes, no, lastPrice]);
  const max = Math.max(1, ...dy, ...dn);
  const [hover, setHover] = useState<number | null>(null);
  const { ref, handler } = usePointer((f) => setHover(Math.max(1, Math.min(99, Math.round(1 + f * 98)))));
  const x = (p: number) => PAD.l + ((p - 1) / 98) * iw;
  const y = (v: number) => PAD.t + ih - (v / max) * ih;
  const step = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const empty = dy[0] === 0 && dn[98] === 0;
  const hv = hover != null ? { p: hover, y: dy[hover - 1]!, n: dn[hover - 1]! } : null;

  return (
    <figure className="viz">
      <figcaption className="viz-title">This round's book: where it will clear</figcaption>
      <div className="legend">
        <span><i className="sw yes" /> YES buyers at ≥ price</span>
        <span><i className="sw no" /> NO buyers at ≥ (100 − price)</span>
      </div>
      {empty ? (
        <p className="muted small">No orders in this round yet. The first order starts the round clock.</p>
      ) : (
        <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="viz-svg" onPointerMove={handler} onPointerLeave={() => setHover(null)} role="img" aria-label="Cumulative YES and NO demand by YES price">
          {[0, 0.5, 1].map((g) => (
            <g key={g}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(g * max)} y2={y(g * max)} className="grid" />
              <text x={PAD.l - 6} y={y(g * max) + 4} className="tick" textAnchor="end">{formatShares(Math.round(g * max))}</text>
            </g>
          ))}
          {[1, 25, 50, 75, 99].map((t) => (
            <text key={t} x={x(t)} y={H - 6} className="tick" textAnchor="middle">{t}¢</text>
          ))}
          <path d={step(dy)} className="line yes" />
          <path d={step(dn)} className="line no" />
          {preview.volume > 0 && (
            <g>
              <line x1={x(preview.price)} x2={x(preview.price)} y1={PAD.t} y2={PAD.t + ih} className="ref" />
              <circle cx={x(preview.price)} cy={y(preview.volume)} r={5} className="dot match" />
              <text x={x(preview.price) + 8} y={PAD.t + 12} className="label">
                clears ~{preview.price}¢ · {formatShares(preview.volume)} sh
              </text>
            </g>
          )}
          {hv && (
            <g pointerEvents="none">
              <line x1={x(hv.p)} x2={x(hv.p)} y1={PAD.t} y2={PAD.t + ih} className="crosshair" />
              <circle cx={x(hv.p)} cy={y(hv.y)} r={5} className="dot yes ring" />
              <circle cx={x(hv.p)} cy={y(hv.n)} r={5} className="dot no ring" />
            </g>
          )}
        </svg>
      )}
      {hv && !empty && (
        <div className="tooltip">
          At <b>{hv.p}¢</b> YES / {100 - hv.p}¢ NO: {formatShares(hv.y)} YES vs {formatShares(hv.n)} NO shares → {formatShares(Math.min(hv.y, hv.n))} would match
        </div>
      )}
    </figure>
  );
}
