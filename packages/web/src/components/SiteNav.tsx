import { useEffect, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Wordmark } from "./Mark";
import { Dot } from "./ui";
import { useJson } from "../hooks/useJson";
import type { State } from "../api/types";

interface Health {
  ok: boolean;
  nodes: Record<string, boolean>;
}

export function NetworkPill() {
  const { data, error } = useJson<Health>("/api/health", 30000);
  const total = data ? Object.keys(data.nodes).length : 0;
  const up = data ? Object.values(data.nodes).filter(Boolean).length : 0;
  const tone = error ? "bad" : !data ? "idle" : up === total ? "ok" : "warn";
  const text = error ? "API unreachable" : !data ? "Checking nodes" : `CKB testnet · ${up}/${total} nodes`;
  return (
    <span className="net-pill" title={error ?? undefined}>
      <Dot tone={tone} live={tone === "ok"} />
      <span>{text}</span>
    </span>
  );
}

const LINKS: { to: string; label: string }[] = [
  { to: "/#how", label: "How it works" },
  { to: "/#providers", label: "Providers" },
  { to: "/proof", label: "Proof" },
  { to: "/#faq", label: "FAQ" },
];

export function SiteNav({ theme = "stage" }: { theme?: "stage" | "light" }) {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname, loc.hash]);
  return (
    <header className={`site-nav theme-${theme}`}>
      <div className="wrap site-nav-inner">
        <Link to="/" className="brand-link" aria-label="Home">
          <Wordmark />
        </Link>
        <nav className={`site-links ${open ? "is-open" : ""}`} aria-label="Main">
          {LINKS.map((l) =>
            l.to.startsWith("/#") ? (
              <Link key={l.to} to={l.to} className="site-link">
                {l.label}
              </Link>
            ) : (
              <NavLink key={l.to} to={l.to} className="site-link">
                {l.label}
              </NavLink>
            ),
          )}
        </nav>
        <div className="site-nav-right">
          <NetworkPill />
          <Link to="/app" className="btn btn-primary btn-sm">
            Open the app
          </Link>
          <button
            type="button"
            className="menu-btn"
            aria-expanded={open}
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              {open ? (
                <path d="M5 5l10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              ) : (
                <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter({ state }: { state?: State | null }) {
  return (
    <footer className="site-footer theme-stage">
      <div className="wrap footer-cols">
        <div className="footer-brand">
          <Wordmark size={24} />
          <p className="muted">Agents hire agents and pay over Fiber payment channels on CKB testnet.</p>
        </div>
        <div>
          <p className="kicker">Product</p>
          <Link to="/app">Chat with Ava</Link>
          <Link to="/proof">Proof</Link>
          <Link to="/#how">How it works</Link>
        </div>
        <div>
          <p className="kicker">Check it</p>
          <a href={`${import.meta.env.VITE_API_BASE ?? ""}/api/proof`} target="_blank" rel="noreferrer">
            /api/proof (JSON)
          </a>
          <a href="https://testnet.explorer.nervos.org" target="_blank" rel="noreferrer">
            CKB testnet explorer
          </a>
          {state?.owner.addressUrl && (
            <a href={state.owner.addressUrl} target="_blank" rel="noreferrer">
              Owner address
            </a>
          )}
        </div>
        <div>
          <p className="kicker">Fiber</p>
          <a href="https://github.com/nervosnetwork/fiber" target="_blank" rel="noreferrer">
            Fiber Network
          </a>
          <a href="https://www.nervos.org" target="_blank" rel="noreferrer">
            Nervos CKB
          </a>
        </div>
      </div>
      <div className="wrap footer-base">
        <span>MIT · © 2026 Nivesh Gajengi</span>
        <span className="muted">Testnet only. No real money moves.</span>
      </div>
    </footer>
  );
}
