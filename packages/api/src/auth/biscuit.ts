// fnn RPC Biscuit auth for Ava's node. Ava's node only accepts RPC calls that carry a token signed by the root key
// (its public key is in the node's config as rpc.biscuit_public_key). Three holders get three scopes:
//   ava         write/read payments only, short TTL, re-issued only while the budget is active. Revoke stops it.
//   owner       channel open/close (budget open + revoke), peers.
//   switchboard read-only view for /api/state.
// Token values never leave this process; /api/state shows scope, expiry and revocation ids only.

import { readFileSync, existsSync } from "node:fs";
import { BiscuitBuilder, KeyPair, PrivateKey, SignatureAlgorithm } from "@biscuit-auth/biscuit-wasm";
import { CONFIG } from "../config.js";

export type Holder = "ava" | "owner" | "switchboard";

const SCOPES: Record<Holder, string[]> = {
  ava: ['write("payments")', 'read("payments")'],
  owner: ['write("channels")', 'read("channels")', 'read("node")', 'read("peers")', 'write("peers")'],
  switchboard: ['read("channels")', 'read("node")', 'read("peers")', 'read("payments")', 'read("graph")'],
};

const TTL_S: Record<Holder, number> = {
  ava: CONFIG.avaTokenTtlS,
  owner: 24 * 3600,
  switchboard: 24 * 3600,
};

interface Issued {
  token: string;
  expiresAt: number; // ms
  revocationIds: string[];
  issuedAt: number;
}

class BiscuitAuth {
  private root: PrivateKey | null = null;
  publicKey: string | null = null;
  private issued = new Map<Holder, Issued>();
  private avaEnabled = false;
  avaRevokedAt: string | null = null;

  constructor() {
    const file = CONFIG.biscuitRootKeyFile;
    if (file && existsSync(file)) {
      const raw = readFileSync(file, "utf8").trim();
      this.root = PrivateKey.fromString(raw);
      this.publicKey = KeyPair.fromPrivateKey(this.root).getPublicKey().toString();
    }
  }

  get enabled(): boolean {
    return this.root !== null;
  }

  private mint(holder: Holder): Issued {
    if (!this.root) throw new Error("biscuit root key not loaded");
    const ttl = TTL_S[holder];
    const expiresAt = Date.now() + ttl * 1000;
    const exp = new Date(expiresAt).toISOString().replace(/\.\d{3}Z$/, "Z");
    const b = new BiscuitBuilder();
    b.addCode(`${SCOPES[holder].join(";\n")};\ncheck if time($time), $time <= ${exp};`);
    const token = b.build(this.root);
    const issued: Issued = {
      token: token.toBase64(),
      expiresAt,
      revocationIds: token.getRevocationIdentifiers().map(String),
      issuedAt: Date.now(),
    };
    this.issued.set(holder, issued);
    return issued;
  }

  /** Token for a holder; re-issued when less than a third of its life is left. Ava gets none while revoked. */
  token(holder: Holder): string | null {
    if (!this.enabled) return null;
    if (holder === "ava" && !this.avaEnabled) return null;
    const cur = this.issued.get(holder);
    const ttlMs = TTL_S[holder] * 1000;
    if (!cur || cur.expiresAt - Date.now() < ttlMs / 3) return this.mint(holder).token;
    return cur.token;
  }

  enableAva(): void {
    this.avaEnabled = true;
    this.avaRevokedAt = null;
  }

  /** Revoke: stop issuing Ava's token and forget the current one. */
  revokeAva(): string {
    this.avaEnabled = false;
    this.issued.delete("ava");
    this.avaRevokedAt = new Date().toISOString();
    return this.avaRevokedAt;
  }

  get avaActive(): boolean {
    return this.enabled && this.avaEnabled;
  }

  describe() {
    const holders: Holder[] = ["ava", "owner", "switchboard"];
    return {
      enabled: this.enabled,
      node: "ava",
      publicKey: this.publicKey,
      tokens: holders.map((h) => {
        const cur = this.issued.get(h);
        const active = h === "ava" ? this.avaActive && !!cur : this.enabled;
        return {
          holder: h,
          scope: SCOPES[h],
          ttlS: TTL_S[h],
          active,
          expiresAt: cur && active ? new Date(cur.expiresAt).toISOString() : null,
          revocationId: cur?.revocationIds[0] ?? null,
          revokedAt: h === "ava" ? this.avaRevokedAt : null,
        };
      }),
    };
  }
}

export const auth = new BiscuitAuth();

/** One-off: a fresh root key pair (used by deploy/biscuit-keygen). */
export function newRootKey(): { privateKey: string; publicKey: string } {
  const kp = new KeyPair(SignatureAlgorithm.Ed25519);
  return { privateKey: kp.getPrivateKey().toString(), publicKey: kp.getPublicKey().toString() };
}
