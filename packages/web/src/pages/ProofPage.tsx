import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getJson } from "../api/client";
import type { Proof, ProofPayment, State } from "../api/types";
import { SiteFooter, SiteNav } from "../components/SiteNav";
import { Hash, KindBadge, Skeleton, StateBox } from "../components/ui";
import { API_BASE, ownerOf, txUrl } from "../config";
import { useJson } from "../hooks/useJson";
import { agentName, ckb, dateTime, int, median, ms } from "../lib/format";

const FILTERS: { id: string; label: string; match: (x: ProofPayment, passed: Set<string>) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "settled", label: "Settled", match: (x) => x.kind === "settled" },
  { id: "held", label: "Held", match: (x) => x.kind === "held" },
  { id: "cancelled", label: "Refunded", match: (x) => x.kind === "cancelled" },
  { id: "paid", label: "Paid", match: (x) => x.kind === "paid" || x.kind === "keysend" },
  { id: "gift", label: "Gifts", match: (x) => x.flow === "gift" || x.flow === "return" },
  { id: "passed", label: "Passed on", match: (x, passed) => !!x.subscriptionId && passed.has(x.subscriptionId) },
  { id: "failed", label: "Failed", match: (x) => x.kind === "failed" },
];

const routeText = (x: ProofPayment) => (x.route?.length ? x.route.map(agentName).join(" → ") : `${agentName(x.from)} → bottle → ${agentName(x.to)}`);
const flowText = (x: ProofPayment, passed: Set<string>) =>
  x.flow === "gift" ? "gift · Maya → Ben" : x.flow === "return" ? "return · Ben → Maya" : x.subscriptionId && passed.has(x.subscriptionId) ? "subscription · passed on" : x.flow;

export default function ProofPage() {
  const proof = useJson<Proof>("/api/proof", 30000);
  const state = useJson<State>("/api/state", 0);
  const [filter, setFilter] = useState("all");
  const [downloading, setDownloading] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);
  const navigate = useNavigate();
  const p = proof.data;

  const passed = useMemo(() => new Set((p?.passedOn ?? []).map((x) => x.subscriptionId)), [p]);

  const rows = useMemo(() => {
    if (!p) return [];
    const f = FILTERS.find((x) => x.id === filter) ?? FILTERS[0];
    return [...p.payments].filter((x) => f.match(x, passed)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }, [p, filter, passed]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const f of FILTERS) c[f.id] = p ? p.payments.filter((x) => f.match(x, passed)).length : 0;
    return c;
  }, [p, passed]);

  const download = async () => {
    setDownloading(true);
    setDlError(null);
    try {
      const fresh = await getJson<Proof>("/api/proof");
      const blob = new Blob([JSON.stringify(fresh, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `xorv-fiber-proof-${fresh.generatedAt.replace(/[:.]/g, "-")}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      setDlError(e instanceof Error ? e.message : String(e));
    } finally {
      setDownloading(false);
    }
  };

  const held = p ? median(p.payments.filter((x) => x.kind === "held").map((x) => x.latencyMs)) : null;
  const settled = p ? median(p.payments.filter((x) => x.kind === "settled").map((x) => x.latencyMs)) : null;
  const cancelled = p ? median(p.payments.filter((x) => x.kind === "cancelled").map((x) => x.latencyMs)) : null;

  return (
    <div className="doc-page">
      <SiteNav />
      <main id="main" className="theme-light doc-main">
        <div className="wrap">
          <header className="proof-head">
            <div>
              <p className="kicker">Proof · CKB testnet</p>
              <h1>Every payment, checkable.</h1>
              <p className="section-lede">
                Off-chain Fiber payments have no explorer page: their proof is the payment hash and the node state. Channel funding and closing are on-chain
                transactions with explorer links.
              </p>
            </div>
            <div className="proof-actions">
              <button type="button" className="btn btn-primary" onClick={() => void download()} disabled={downloading || !p}>
                {downloading ? "Preparing…" : "Download JSON"}
              </button>
              <a className="btn btn-ghost" href={`${API_BASE}/api/proof`} target="_blank" rel="noreferrer">
                Raw /api/proof
              </a>
            </div>
          </header>
          {dlError && (
            <StateBox kind="error" title="Download failed">
              {dlError}
            </StateBox>
          )}

          {proof.error && !p ? (
            <StateBox kind="error" title="Proof unavailable" action={<button className="btn btn-ghost btn-sm" onClick={proof.refresh}>Try again</button>}>
              {proof.error}
            </StateBox>
          ) : (
            <>
              <dl className="strip-grid proof-kpis">
                {(
                  [
                    ["Payments", p ? int(p.totals.payments) : null, ""],
                    ["Settled", p ? int(p.totals.settled) : null, "ok"],
                    ["Refunded", p ? int(p.totals.cancelled) : null, "refund"],
                    ["Paid + keysend", p ? int(p.totals.paid + p.totals.keysend) : null, ""],
                    ["Moved", p ? `${ckb(p.totals.movedCkb, 2)}` : null, "money", "CKB"],
                    ["Fees", p ? `${ckb(p.totals.feesCkb, 3)}` : null, "", "CKB"],
                  ] as [string, string | null, string, string?][]
                ).map(([k, v, tone, unit]) => (
                  <div className="stat" key={k}>
                    <dt>{k}</dt>
                    <dd className={`num ${tone ? `t-${tone}` : ""}`}>
                      {v ?? <Skeleton h={30} w={80} />}
                      {v && unit && <span className="unit">{unit}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="muted proof-medians">
                {p ? (
                  <>
                    Median latency measured on the server: held <span className="mono">{ms(held)}</span> · settled <span className="mono">{ms(settled)}</span> · refunded{" "}
                    <span className="mono">{ms(cancelled)}</span> · generated {dateTime(p.generatedAt)}
                  </>
                ) : (
                  "Loading…"
                )}
              </p>

              <section className="panel proof-section" aria-labelledby="pay-title">
                <div className="panel-head">
                  <h2 className="panel-title" id="pay-title">
                    Payments
                  </h2>
                  <span className="muted small">Fiber, off-chain · each route as the payer's node built it</span>
                </div>
                <div className="tabs proof-tabs" role="tablist" aria-label="Filter payments">
                  {FILTERS.map((f) => (
                    <button key={f.id} role="tab" type="button" className="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>
                      {f.label}
                      <span className="count">{counts[f.id]}</span>
                    </button>
                  ))}
                </div>
                {!p ? (
                  <div className="panel-body">
                    <StateBox kind="loading" title="Loading payments…" />
                  </div>
                ) : rows.length === 0 ? (
                  <div className="panel-body">
                    <StateBox kind="empty" title="No payments in this view" />
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="table rtable pay-table">
                      <thead>
                        <tr>
                          <th className="right">Amount</th>
                          <th>Status</th>
                          <th>Flow</th>
                          <th>Route</th>
                          <th>Payment hash</th>
                          <th className="right">Latency</th>
                          <th className="right">Fee</th>
                          <th>Time (UTC)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((x, i) => (
                          <tr
                            key={`${x.paymentHash}-${x.kind}-${i}`}
                            className={x.jobId ? "is-link" : undefined}
                            onClick={(e) => {
                              if (!x.jobId || (e.target as HTMLElement).closest("a,button")) return;
                              navigate(`/jobs/${x.jobId}`);
                            }}
                          >
                            <td className="right amount c-amt" data-label="Amount">
                              {ckb(x.amountCkb)}
                              <span className="unit">CKB</span>
                            </td>
                            <td data-label="Status" className="c-status">
                              <KindBadge kind={x.kind} />
                            </td>
                            <td data-label="Flow" className="c-flow">
                              {x.jobId ? (
                                <Link className="row-link" to={`/jobs/${x.jobId}`}>
                                  {x.flow} · <span className="mono">{x.jobId}</span>
                                </Link>
                              ) : (
                                flowText(x, passed)
                              )}
                            </td>
                            <td data-label="Route" className="c-route">
                              {routeText(x)}
                            </td>
                            <td data-label="Hash" className="c-hash">
                              <Hash value={x.paymentHash} head={8} tail={6} />
                            </td>
                            <td className="right mono c-lat" data-label="Latency">
                              {x.latencyMs != null ? ms(x.latencyMs) : "—"}
                            </td>
                            <td className="right mono c-fee" data-label="Fee">
                              {ckb(x.feeCkb)}
                            </td>
                            <td data-label="Time" className="c-time">{dateTime(x.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {(p?.passedOn?.length ?? 0) > 0 && (
                <section className="panel proof-section" aria-labelledby="passed-title">
                  <div className="panel-head">
                    <h2 className="panel-title" id="passed-title">
                      Passed on: who paid each update
                    </h2>
                    <span className="muted small">Maya's watches given to Ben · each update is its own Fiber payment</span>
                  </div>
                  <div className="table-wrap">
                    <table className="table rtable pay-table">
                      <thead>
                        <tr>
                          <th>Watch</th>
                          <th>Update</th>
                          <th>Paid by</th>
                          <th>Received by</th>
                          <th>Payment hash</th>
                          <th className="right">Latency</th>
                          <th>Time (UTC)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p!.passedOn!.slice(0, 8).flatMap((w) =>
                          [...w.ticks].reverse().map((t) => (
                            <tr key={`${w.subscriptionId}-${t.tick}`}>
                              <td data-label="Watch" className="mono">
                                {w.subscriptionId}
                              </td>
                              <td data-label="Update" className="mono">
                                #{t.tick}
                              </td>
                              <td data-label="Paid by">
                                <span className={`badge tone-${t.payer === "kai" ? "refund" : "neutral"}`}>
                                  {ownerOf(t.payer)} · {agentName(t.payer)}
                                </span>
                              </td>
                              <td data-label="Received by">{ownerOf(t.recipient)}</td>
                              <td data-label="Hash">
                                <Hash value={t.paymentHash} head={8} tail={6} />
                              </td>
                              <td className="right mono" data-label="Latency">
                                {ms(t.ms)}
                              </td>
                              <td data-label="Time">{dateTime(t.at)}</td>
                            </tr>
                          )),
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              <section className="panel proof-section" aria-labelledby="chain-title">
                <div className="panel-head">
                  <h2 className="panel-title" id="chain-title">
                    On-chain transactions
                  </h2>
                  <span className="muted small">open on the CKB testnet explorer</span>
                </div>
                {!p ? (
                  <div className="panel-body">
                    <Skeleton h={120} />
                  </div>
                ) : p.onchain.length === 0 ? (
                  <div className="panel-body">
                    <StateBox kind="empty" title="No on-chain transactions recorded" />
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="table rtable">
                      <thead>
                        <tr>
                          <th>What</th>
                          <th>Transaction</th>
                          <th>Time (UTC)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...p.onchain]
                          .sort((a, b) => Date.parse(b.at ?? "") - Date.parse(a.at ?? ""))
                          .map((o) => (
                            <tr key={o.txHash + o.label}>
                              <td data-label="What" className="wrap-cell">
                                {o.label}
                              </td>
                              <td data-label="Tx">
                                <Hash value={o.txHash} head={10} tail={8} href={o.url || txUrl(o.txHash)} />
                              </td>
                              <td data-label="Time">{o.at ? dateTime(o.at) : "—"}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="panel proof-section" aria-labelledby="ch-title">
                <div className="panel-head">
                  <h2 className="panel-title" id="ch-title">
                    Channels
                  </h2>
                  <span className="muted small">each agent's channels to the hub</span>
                </div>
                {!p ? (
                  <div className="panel-body">
                    <Skeleton h={120} />
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="table rtable">
                      <thead>
                        <tr>
                          <th>Agent</th>
                          <th>Channel</th>
                          <th>State</th>
                          <th>Funded by</th>
                          <th>Funding tx</th>
                          <th>Close tx</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.channels.map((c) => (
                          <tr key={`${c.node}-${c.channelId}`}>
                            <td data-label="Agent">
                              {agentName(c.node)} ↔ {c.peer}
                            </td>
                            <td data-label="Channel">
                              <Hash value={c.channelId} head={8} tail={6} />
                            </td>
                            <td data-label="State">
                              <span className={`badge ${c.state === "ChannelReady" ? "tone-ok" : c.state === "Closed" ? "" : "tone-held"}`}>{c.state}</span>
                            </td>
                            <td data-label="Funded by">{c.fundedBy}</td>
                            <td data-label="Funding">{c.fundingTx ? <Hash value={c.fundingTx} head={8} tail={6} href={c.fundingTxUrl ?? txUrl(c.fundingTx)} /> : "—"}</td>
                            <td data-label="Close">{c.closeTx ? <Hash value={c.closeTx} head={8} tail={6} href={c.closeTxUrl ?? txUrl(c.closeTx)} /> : <span className="muted">—</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="panel proof-section" aria-labelledby="nodes-title">
                <div className="panel-head">
                  <h2 className="panel-title" id="nodes-title">
                    Nodes and addresses
                  </h2>
                  <span className="muted small">fnn v0.10.1 · keys made on the server</span>
                </div>
                {!p ? (
                  <div className="panel-body">
                    <Skeleton h={120} />
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="table rtable">
                      <thead>
                        <tr>
                          <th>Agent</th>
                          <th>Node pubkey</th>
                          <th>CKB address</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.nodes.map((n) => (
                          <tr key={n.id}>
                            <td data-label="Agent">{n.name}</td>
                            <td data-label="Pubkey">
                              <Hash value={n.pubkey} head={10} tail={6} />
                            </td>
                            <td data-label="Address">
                              <Hash value={n.address} head={12} tail={6} href={n.addressUrl} />
                            </td>
                          </tr>
                        ))}
                        <tr>
                          <td data-label="Agent">Owner{state.data?.owner.kind ? ` (${state.data.owner.kind} key)` : ""}</td>
                          <td data-label="Pubkey" className="muted">
                            funds the budget, gets the rest on revoke
                          </td>
                          <td data-label="Address">
                            <Hash value={p.owner.address} head={12} tail={6} href={p.owner.addressUrl} />
                          </td>
                        </tr>
                        {state.data?.hub && (
                          <tr>
                            <td data-label="Agent">bottle (public hub)</td>
                            <td data-label="Pubkey">
                              <Hash value={state.data.hub.pubkey} head={10} tail={6} />
                            </td>
                            <td data-label="Address" className="muted">
                              {state.data.hub.label}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </main>
      <SiteFooter state={state.data} />
    </div>
  );
}
