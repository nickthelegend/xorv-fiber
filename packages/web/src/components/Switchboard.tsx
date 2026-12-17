import { useEffect, useId, useMemo, useRef } from "react";
import type { PaymentEvent, State } from "../api/types";
import { agentName, ckb } from "../lib/format";
import { useReducedMotion } from "../hooks/useReducedMotion";

/**
 * The Xorv switchboard: owner → Ava → bottle (public Fiber hub) → Scout / Lexi / Hazy, and Kai (Ben's agent),
 * whose only channel was opened to him by Scout.
 * Lines are the real channels; a payment pulses along its route (payer first).
 * Motion: only the pulse and the status dots, both off under prefers-reduced-motion.
 */

const W = 640;
const H = 400;
const POS = {
  owner: { x: 62, y: 200 },
  ava: { x: 206, y: 200 },
  bottle: { x: 360, y: 200 },
  scout: { x: 560, y: 78 },
  lexi: { x: 560, y: 200 },
  hazy: { x: 560, y: 322 },
  kai: { x: 206, y: 78 },
} as const;
/** Kai ↔ Scout arcs over the top so it never merges with bottle's leg into Scout */
const KAI_CTRL = { x: 400, y: 14 };
const kaiLeg = `M ${POS.kai.x + 30} ${POS.kai.y - 4} Q ${KAI_CTRL.x} ${KAI_CTRL.y} ${POS.scout.x - 19} ${POS.scout.y - 16}`;

type Hop = keyof typeof POS;
const isHop = (x: string): x is Hop => x in POS && x !== "owner";

/** A pulse path through real hops (node centres; the node bodies are drawn on top). null if a hop isn't drawn. */
function hopsPath(hops: string[]): string | null {
  if (hops.length < 2 || !hops.every(isHop)) return null;
  const h = hops as Hop[];
  let d = `M ${POS[h[0]].x} ${POS[h[0]].y}`;
  for (let i = 1; i < h.length; i++) {
    const a = POS[h[i - 1]];
    const b = POS[h[i]];
    const pair = [h[i - 1], h[i]].sort().join("-");
    if (pair === "kai-scout") d += ` Q ${KAI_CTRL.x} ${KAI_CTRL.y} ${b.x} ${b.y}`;
    else if (h[i - 1] === "bottle" || h[i] === "bottle") {
      if (a.y === b.y) d += ` L ${b.x} ${b.y}`;
      else {
        const mid = (a.x + b.x) / 2;
        d += ` C ${mid} ${a.y}, ${mid} ${b.y}, ${b.x} ${b.y}`;
      }
    } else d += ` L ${b.x} ${b.y}`;
  }
  return d;
}
type ProviderId = "scout" | "lexi" | "hazy";
const PROVIDERS: ProviderId[] = ["scout", "lexi", "hazy"];
const R = { ava: 30, provider: 25, hub: 30 };

const SOLO = { x: 540, y: 200 };
const posOf = (p: ProviderId, solo: boolean) => (solo ? SOLO : POS[p]);

const providerLeg = (p: ProviderId, solo = false) => {
  const t = posOf(p, solo);
  const x0 = POS.bottle.x + R.hub + 4;
  const x1 = t.x - R.provider - 4;
  const mid = (x0 + x1) / 2;
  return `M ${x0} ${POS.bottle.y} C ${mid} ${POS.bottle.y}, ${mid} ${t.y}, ${x1} ${t.y}`;
};
const avaLeg = `M ${POS.ava.x + R.ava + 4} ${POS.ava.y} L ${POS.bottle.x - R.hub - 4} ${POS.bottle.y}`;
const ownerLeg = `M ${POS.owner.x + 30} ${POS.owner.y} L ${POS.ava.x - R.ava - 4} ${POS.ava.y}`;

function routePath(to: ProviderId, reverse: boolean, solo = false): string {
  const t = posOf(to, solo);
  const a = POS.ava.x + R.ava + 2;
  const x1 = t.x - R.provider - 2;
  const x0 = POS.bottle.x + R.hub + 4;
  const mid = (x0 + x1) / 2;
  if (!reverse) {
    return `M ${a} ${POS.ava.y} L ${POS.bottle.x} ${POS.bottle.y} L ${x0} ${POS.bottle.y} C ${mid} ${POS.bottle.y}, ${mid} ${t.y}, ${x1} ${t.y}`;
  }
  return `M ${x1} ${t.y} C ${mid} ${t.y}, ${mid} ${POS.bottle.y}, ${x0} ${POS.bottle.y} L ${POS.bottle.x} ${POS.bottle.y} L ${a} ${POS.ava.y}`;
}

const isProvider = (id: string | null | undefined): id is ProviderId => id === "scout" || id === "lexi" || id === "hazy";

export interface SwitchboardProps {
  state: State | null;
  pulse: PaymentEvent | null;
  /** replay the pulse every few seconds (landing hero) */
  loop?: boolean;
  compact?: boolean;
  title?: string;
  /** owner → Ava funding leg; false when the panel is about one job only */
  showOwner?: boolean;
  /** draw only this provider's leg (job detail) */
  only?: ProviderId;
  /** draw Kai (Ben's agent) and his channel to Scout when the API reports his node */
  showKai?: boolean;
  /** Kai's credits from the freshest source (the credits feed), instead of the cached state snapshot */
  kaiCreditsCkb?: number | null;
}

export function Switchboard({ state, pulse, loop = false, compact = false, title, showOwner = true, only, showKai = true, kaiCreditsCkb }: SwitchboardProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const reduced = useReducedMotion();
  const motionRef = useRef<SVGAnimateMotionElement | null>(null);
  const haloRef = useRef<SVGAnimateMotionElement | null>(null);

  const nodes = useMemo(() => {
    const m = new Map<string, State["nodes"][number]>();
    state?.nodes.forEach((n) => m.set(n.id, n));
    return m;
  }, [state]);

  const solo = !!only;
  const hasKai = showKai && !solo && nodes.has("kai");
  const reverse = pulse?.kind === "cancelled" || pulse?.kind === "failed";
  // a payment that touches Kai follows its real hops (Kai → Scout → bottle → …, or Ava → bottle → Scout → Kai)
  const kaiHops = hasKai && pulse && (pulse.from === "kai" || pulse.to === "kai") ? (pulse.route?.length ? pulse.route.map((h) => h.node) : null) : null;
  const kaiPath = kaiHops ? hopsPath(reverse ? [...kaiHops].reverse() : kaiHops) : null;
  const target = kaiPath
    ? (pulse!.to as string)
    : pulse && isProvider(pulse.to)
      ? pulse.to
      : pulse && isProvider(pulse.from)
        ? pulse.from
        : null;
  const path = kaiPath ?? (target && isProvider(target) ? routePath(target, reverse, solo) : null);
  const providers = only ? [only] : PROVIDERS;
  const onKaiRoute = !!kaiHops;

  useEffect(() => {
    if (!path || reduced) return;
    const fire = () => {
      try {
        motionRef.current?.beginElement();
        haloRef.current?.beginElement();
      } catch {
        /* SMIL unsupported: the static route highlight still shows */
      }
    };
    fire();
    if (!loop) return;
    const id = window.setInterval(() => document.visibilityState === "visible" && fire(), 3600);
    return () => window.clearInterval(id);
  }, [path, reduced, loop, pulse?.id]);

  const budget = state?.budget;
  const restoring = !!budget?.restore && (budget.restore.state === "restoring" || budget.restore.state === "waiting_funds");
  const opening = restoring && budget?.status !== "active";
  const ownerCkb = state?.owner.onchainCkb;
  const kindClass = pulse ? `k-${pulse.kind}` : "";
  const label = (id: string) => nodes.get(id)?.name ?? agentName(id);
  const online = (id: string) => nodes.get(id)?.online;
  const inbound = (id: string) => {
    const n = nodes.get(id);
    if (!n) return null;
    return n.channels.filter((c) => c.state === "ChannelReady").reduce((s, c) => s + (c.remoteCkb || 0), 0);
  };

  const kaiNode = nodes.get("kai");
  const kaiCkb = kaiCreditsCkb != null ? kaiCreditsCkb : kaiNode ? kaiNode.channels.filter((c) => c.state === "ChannelReady").reduce((s, c) => s + (c.localCkb || 0), 0) : null;
  const avaSub = opening
    ? "restoring…"
    : budget?.status === "active" && budget.spendableCkb != null
      ? `${ckb(budget.spendableCkb, 2)} CKB`
      : budget
        ? budget.status === "none"
          ? "no budget"
          : budget.status
        : "…";

  return (
    <svg
      className={`switchboard ${compact ? "is-compact" : ""} ${kindClass}`}
      viewBox={solo ? `${POS.ava.x - 96} 120 ${SOLO.x + 96 - (POS.ava.x - 96)} 170` : showOwner ? `0 0 ${W} ${H}` : `${POS.ava.x - 60} 0 ${W - POS.ava.x + 60} ${H}`}
      role="img"
      aria-label={
        title ??
        (pulse
          ? `Switchboard. Last payment: ${pulse.kind} ${ckb(pulse.amountCkb)} CKB from ${label(pulse.from)} via bottle to ${label(pulse.to)}.`
          : `Switchboard: owner, Ava, the public hub bottle and the provider agents Scout, Lexi and Hazy${hasKai ? ", and Kai, whose channel Scout opened" : ""}.`)
      }
    >
      <defs>
        <linearGradient id={`beam-${uid}`} x1="0" y1="0" x2={W} y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0.2" stopColor="#8f72ff" />
          <stop offset="0.95" stopColor="#3ddcff" />
        </linearGradient>
        <radialGradient id={`pulse-${uid}`}>
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.45" stopColor="#b9a8ff" />
          <stop offset="1" stopColor="#8f72ff" stopOpacity="0" />
        </radialGradient>
        <pattern id={`grid-${uid}`} width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--sb-grid)" strokeWidth="1" />
        </pattern>
      </defs>

      {!compact && <rect x="-100" y="0" width={W + 200} height={H} fill={`url(#grid-${uid})`} />}

      {/* owner → Ava: the owner's wallet funds the budget channel on chain; revoke returns the rest */}
      {showOwner && (
        <g className={`leg leg-owner ${restoring ? "is-restoring" : ""}`}>
          <path d={ownerLeg} className="leg-line dashed" />
          {(!compact || restoring) && (
            <text x={(POS.owner.x + POS.ava.x) / 2 + 2} y={POS.owner.y - 12} className="leg-label" textAnchor="middle">
              {restoring ? "restoring" : "funds"}
            </text>
          )}
        </g>
      )}

      {/* Ava ↔ bottle: Ava's budget channel */}
      <g className={`leg ${target && (!kaiHops || kaiHops.includes("ava")) ? "is-active" : ""} ${opening ? "is-opening" : ""}`}>
        <path d={avaLeg} className="leg-line" stroke={`url(#beam-${uid})`} />
        {!compact && (
          <text x={(POS.ava.x + POS.bottle.x) / 2 - 3} y={POS.ava.y + 20} className="leg-label leg-label-sm" textAnchor="middle">
            budget channel
          </text>
        )}
      </g>

      {/* bottle ↔ providers */}
      {providers.map((p) => (
        <g key={p} className={`leg ${target === p ? "is-active" : ""}`}>
          <path d={providerLeg(p, solo)} className="leg-line" stroke={`url(#beam-${uid})`} />
        </g>
      ))}

      {/* Kai ↔ Scout: the channel Scout opened to Kai (Kai's credits are his side of it) */}
      {hasKai && (
        <g className={`leg ${onKaiRoute ? "is-active" : ""}`}>
          <path d={kaiLeg} className="leg-line" stroke={`url(#beam-${uid})`} />
          {!compact && (
            <text x={KAI_CTRL.x - 6} y={POS.kai.y - 28} className="leg-label leg-label-sm" textAnchor="middle">
              Scout's channel to Kai
            </text>
          )}
        </g>
      )}

      {/* the active route, drawn brighter on top */}
      {target && path && <path d={path} className="route-hi" stroke={`url(#beam-${uid})`} />}

      {/* nodes */}
      {showOwner && (
        <g className="node node-owner">
          <rect x={POS.owner.x - 26} y={POS.owner.y - 26} width="52" height="52" rx="14" className="node-body" />
          <path
            d={`M ${POS.owner.x - 11} ${POS.owner.y - 5} h 22 v 14 h -22 z M ${POS.owner.x - 11} ${POS.owner.y - 5} l 16 -7 v 7`}
            className="node-glyph"
          />
          <text x={POS.owner.x} y={POS.owner.y + 46} className="node-name" textAnchor="middle">
            Owner
          </text>
          {!compact && (
            <text x={POS.owner.x} y={POS.owner.y + 62} className="node-sub" textAnchor="middle">
              {ownerCkb != null ? `${ckb(ownerCkb, 0)} CKB` : "on chain"}
            </text>
          )}
        </g>
      )}

      <g className={`node node-ava ${online("ava") === false ? "is-off" : ""}`}>
        <circle cx={POS.ava.x} cy={POS.ava.y} r={R.ava} className="node-body buyer" />
        <text x={POS.ava.x} y={POS.ava.y + 6} className="node-letter" textAnchor="middle">
          A
        </text>
        <StatusDot x={POS.ava.x + 22} y={POS.ava.y - 22} on={online("ava")} />
        <text x={POS.ava.x} y={POS.ava.y + 50} className="node-name" textAnchor="middle">
          Ava
        </text>
        <text x={POS.ava.x} y={POS.ava.y + 66} className="node-sub" textAnchor="middle">
          {compact ? avaSub : `${avaSub}${budget?.status === "active" ? " spendable" : ""}`}
        </text>
      </g>

      {hasKai && (
        <g className={`node node-ava node-kai ${online("kai") === false ? "is-off" : ""} ${target === "kai" ? `is-target ${kindClass}` : ""}`}>
          {target === "kai" && <circle cx={POS.kai.x} cy={POS.kai.y} r={R.ava + 7} className="target-ring" />}
          <circle cx={POS.kai.x} cy={POS.kai.y} r={R.ava} className="node-body buyer kai" />
          <text x={POS.kai.x} y={POS.kai.y + 6} className="node-letter" textAnchor="middle">
            K
          </text>
          <StatusDot x={POS.kai.x + 22} y={POS.kai.y - 22} on={online("kai")} />
          <text x={POS.kai.x} y={POS.kai.y + 50} className="node-name" textAnchor="middle">
            Kai
          </text>
          <text x={POS.kai.x} y={POS.kai.y + 66} className="node-sub" textAnchor="middle">
            {kaiCkb != null ? `${ckb(kaiCkb, 2)} CKB${compact ? "" : " credits"}` : "…"}
          </text>
        </g>
      )}

      <g className="node node-hub">
        <circle cx={POS.bottle.x} cy={POS.bottle.y} r={R.hub + 6} className="hub-ring" />
        <circle cx={POS.bottle.x} cy={POS.bottle.y} r={R.hub - 6} className="node-body hub" />
        <path
          d={`M ${POS.bottle.x - 8} ${POS.bottle.y} h 16 M ${POS.bottle.x} ${POS.bottle.y - 8} v 16`}
          className="node-glyph"
        />
        <text x={POS.bottle.x} y={POS.bottle.y + 54} className="node-name" textAnchor="middle">
          bottle
        </text>
        <text x={POS.bottle.x} y={POS.bottle.y + 70} className="node-sub" textAnchor="middle">
          public hub
        </text>
      </g>

      {providers.map((p) => {
        const pos = posOf(p, solo);
        const inb = inbound(p);
        const isTarget = target === p;
        return (
          <g key={p} className={`node node-provider ${online(p) === false ? "is-off" : ""} ${isTarget ? `is-target ${kindClass}` : ""}`}>
            {isTarget && <circle cx={pos.x} cy={pos.y} r={R.provider + 7} className="target-ring" />}
            <circle cx={pos.x} cy={pos.y} r={R.provider} className="node-body" />
            <text x={pos.x} y={pos.y + 6} className="node-letter" textAnchor="middle">
              {label(p).charAt(0)}
            </text>
            <StatusDot x={pos.x + 18} y={pos.y - 18} on={online(p)} />
            <text x={pos.x} y={pos.y + 44} className="node-name" textAnchor="middle">
              {label(p)}
            </text>
            {!compact && (
              <text x={pos.x} y={pos.y + 59} className="node-sub" textAnchor="middle">
                {inb != null ? `in ${ckb(inb, 0)} CKB` : ""}
              </text>
            )}
          </g>
        );
      })}

      {/* the pulse */}
      {path && (
        <g className="pulse" key={`${pulse?.id}-${reduced}`}>
          {reduced ? (
            <circle
              r="6"
              cx={kaiPath ? endOf(kaiHops!, reverse).x : reverse ? POS.ava.x + R.ava + 2 : posOf(target as ProviderId, solo).x - R.provider - 2}
              cy={kaiPath ? endOf(kaiHops!, reverse).y : reverse ? POS.ava.y : posOf(target as ProviderId, solo).y}
              fill="#fff"
              className="pulse-dot"
            />
          ) : (
            <>
              <circle r="15" fill={`url(#pulse-${uid})`} opacity="0" className="pulse-halo">
                <animateMotion ref={haloRef} dur="1.3s" begin="indefinite" fill="freeze" path={path} calcMode="spline" keyTimes="0;1" keySplines="0.4 0 0.2 1" />
                <animate attributeName="opacity" values="0;0.9;0.9;0" keyTimes="0;0.1;0.85;1" dur="1.3s" begin={`pm-${uid}.begin`} fill="freeze" />
              </circle>
              <circle r="4.5" fill="#fff" opacity="0" className="pulse-dot">
                <animateMotion id={`pm-${uid}`} ref={motionRef} dur="1.3s" begin="indefinite" fill="freeze" path={path} calcMode="spline" keyTimes="0;1" keySplines="0.4 0 0.2 1" />
                <animate attributeName="opacity" values="0;1;1;0.0" keyTimes="0;0.08;0.9;1" dur="1.3s" begin={`pm-${uid}.begin`} fill="freeze" />
              </circle>
            </>
          )}
        </g>
      )}
    </svg>
  );
}

/** Where a reduced-motion pulse rests: the payment's last hop (its first, for a refund). */
function endOf(hops: string[], reverse: boolean): { x: number; y: number } {
  const id = reverse ? hops[0] : hops[hops.length - 1];
  return isHop(id) ? POS[id] : POS.bottle;
}

function StatusDot({ x, y, on }: { x: number; y: number; on: boolean | undefined }) {
  const cls = on === undefined ? "unknown" : on ? "on" : "off";
  return (
    <g className={`sdot ${cls}`}>
      <circle cx={x} cy={y} r="5.5" className="sdot-core" />
      {on && <circle cx={x} cy={y} r="5.5" className="sdot-ping" />}
    </g>
  );
}
