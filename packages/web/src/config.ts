/** The product name lives here only: a rename is one edit. */
export const PRODUCT_NAME = "Xorv";
export const BUYER_NAME = "Ava";

/** Two people on one demo: Maya's agent Ava (pays from Maya's budget channel) and Ben's agent Kai (pays from his own credits). */
export type Persona = "maya" | "ben";
export const PERSONAS: Record<Persona, { owner: string; agent: "ava" | "kai"; agentName: string; letter: string }> = {
  maya: { owner: "Maya", agent: "ava", agentName: "Ava", letter: "A" },
  ben: { owner: "Ben", agent: "kai", agentName: "Kai", letter: "K" },
};
export const ownerOf = (agent: string | null | undefined) => (agent === "kai" ? "Ben" : agent === "ava" ? "Maya" : "—");

/** xorv-api base URL, no trailing slash. Empty string = same origin (`/api`, proxied by vite in dev). */
export const API_BASE: string = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");

export const EXPLORER = "https://testnet.explorer.nervos.org";
export const txUrl = (hash: string) => `${EXPLORER}/transaction/${hash}`;
export const addressUrl = (addr: string) => `${EXPLORER}/address/${addr}`;

export const OWNER_TOKEN_KEY = "xorv.ownerToken";
export const SESSION_KEY = "xorv.chatSession";
export const AUTHOR = "Nivesh Gajengi";
