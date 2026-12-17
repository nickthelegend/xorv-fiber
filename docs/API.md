# xorv-api: HTTP contract

Base URL (hosted): `https://xorv-fiber.201-18-198-162.sslip.io`
Local dev: `http://127.0.0.1:8790` (the API must run next to the fnn nodes; their RPC is 127.0.0.1-only).

Everything is JSON over HTTPS. Streams are Server-Sent Events (`text/event-stream`). Every payment in every response is a
real Fiber testnet payment; nothing is simulated. When something fails, the API says so (`error` field / `error` event);
it never reports success it did not see on a node.

Conventions:

- **Amounts:** every amount is given twice: `…Ckb` (JSON number, CKB, may have decimals) and `…Shannons` (decimal string,
  1 CKB = 100,000,000 shannons). Fees are usually 0.1% of the amount (one hop through the public node bottle).
- **Times:** ISO 8601 UTC strings (`at`, `createdAt`). Durations are integer milliseconds (`…Ms`), measured on the server.
- **Hashes:** `0x`-prefixed hex. Off-chain payments have no explorer page; their proof is the hash (`paymentHash`) and the
  node state. On-chain transactions come with an explorer link (`…Url`, `https://testnet.explorer.nervos.org/transaction/0x…`).
- **Agent ids:** `ava` (Maya's buyer agent), `kai` (Ben's buyer agent, own node, see "Pass it on"), `scout`, `lexi`, `hazy`
  (providers), `bottle` (public testnet routing node, not ours).
- **Errors:** non-2xx with `{"error": "human readable message", "code": "snake_case_code"}`.
- **CORS:** `Access-Control-Allow-Origin` echoes the request origin for `http://localhost:*`, `http://127.0.0.1:*`,
  `https://*.vercel.app` and the API's own host, on every route including the SSE streams (`/api/chat`, `/api/events`)
  and `OPTIONS` preflights. Allowed headers: `content-type`, `authorization`. Other origins get no CORS headers.
- **Rate limits (public demo):** `POST /api/chat` 12 messages per IP per 10 min and a global daily message cap;
  all other routes 120 requests per IP per minute. Over the limit: `429` with `{"error", "code": "rate_limited", "retryAfterS"}`.
  Spending is capped too: a per-job cap (soft, Ava's own rule) and a daily spend cap across all visitors; over the cap
  Ava's tools refuse with a readable reason (shown in chat as a failed `tool_result`).

## Shared shapes

### `Node`

```jsonc
{
  "id": "ava",                       // ava | scout | lexi | hazy
  "name": "Ava",
  "role": "buyer",                   // buyer | provider
  "nodeName": "hk-fiber-b-customer", // fnn announced name
  "pubkey": "02a7b5f6…",
  "address": "ckt1qzda…",            // the node's own CKB wallet (pays channel opens; not the owner's money)
  "addressUrl": "https://testnet.explorer.nervos.org/address/ckt1…",
  "version": "0.10.1",
  "online": true,                    // RPC answered within 3 s
  "peers": 3,
  "channels": [Channel]
}
```

### `Channel`

```jsonc
{
  "channelId": "0x8e89…",
  "node": "ava",                     // our side
  "peer": { "pubkey": "02b6d4e3…", "name": "bottle" },
  "state": "ChannelReady",           // NegotiatingFunding | CollaboratingFundingTx | SigningCommitment | AwaitingTxSignatures | AwaitingChannelReady | ChannelReady | ShuttingDown | Closed
  "public": true,
  "localCkb": 490.99, "localShannons": "49099000000",     // what our side can send now
  "remoteCkb": 159.01, "remoteShannons": "15901000000",   // what our side can still receive
  "capacityCkb": 850, "capacityShannons": "85000000000",  // total locked in the channel cell (null if unknown)
  "inFlightCkb": 0,                  // offered + received TLCs not yet settled
  "pendingTlcs": 0,
  "fundingTx": "0xcbdb…", "fundingTxUrl": "https://testnet.explorer.nervos.org/transaction/0xcbdb…",
  "closeTx": null, "closeTxUrl": null,
  "fundedBy": "node",                // node | owner (owner = externally funded from the owner's address)
  "isBudget": true,                  // this is Ava's budget channel
  "createdAt": "2026-12-17T04:58:53.000Z"
}
```

### `PaymentEvent`

One object per money movement. Sent on `GET /api/events`, inside `POST /api/chat` streams (`payment` events) and stored
for `GET /api/proof`.

```jsonc
{
  "id": 42,                          // server sequence number (monotonic)
  "kind": "held",                    // invoice | held | settled | cancelled | paid | keysend | failed
  "flow": "job",                     // job | buy | subscription | gift (Ava → Kai credits) | return (Kai → Ava keysend)
  "paymentHash": "0x9203…",
  "from": "ava", "to": "scout",
  "amountCkb": 8, "amountShannons": "800000000",
  "feeCkb": 0.008, "feeShannons": "800000",          // routing fee Ava paid (0 for cancelled)
  "route": [                                          // hops, payer first
    { "node": "ava", "pubkey": "02a7…" },
    { "node": "bottle", "pubkey": "02b6…" },
    { "node": "scout", "pubkey": "021b…" }
  ],
  "routeSource": "topology",         // topology = derived from both ends' only channels (fnn 0.10.1 get_payment has no route)
  "latencyMs": 558,                  // see table below
  "jobId": "job_k3…",                // or null
  "subscriptionId": null,
  "itemId": null,
  "requestId": null,                 // credit request id (cr_…) for flow "gift"
  "status": "Inflight",              // payer-side fnn status at that moment: Created | Inflight | Success | Failed
  "error": null,                     // fnn failed_error when kind = failed / cancelled ("InvoiceCancelled")
  "at": "2026-12-17T06:01:02.345Z"
}
```

| kind | meaning | `latencyMs` measures |
| --- | --- | --- |
| `invoice` | provider issued an invoice (hold invoice for jobs) | `new_invoice` RPC round trip |
| `held` | Ava paid a hold invoice; the provider's node shows it `Received`, Ava's shows `Inflight`: money locked in flight | `send_payment` → provider invoice `Received` |
| `settled` | verifier passed, Ava released the preimage, provider called `settle_invoice` | `settle_invoice` → Ava's payment `Success` |
| `cancelled` | verifier failed, provider called `cancel_invoice`, money back to Ava | `cancel_invoice` → Ava's payment `Failed` |
| `paid` | atomic buy: plain invoice whose preimage is the AES key | `send_payment` → `Success` |
| `paid` | subscription tick (mode `invoice`: a fresh Scout invoice per update) | `send_payment` → `Success` |
| `keysend` | subscription tick (mode `keysend`: spontaneous payment, no invoice) | `send_payment` → `Success` |
| `failed` | a payment that failed for another reason (no route, liquidity…) | `send_payment` → `Failed` |

### `Job`

```jsonc
{
  "id": "job_k3x9…",
  "sessionId": "s_…",                // chat session that opened it (null for scripts)
  "buyer": "ava",                    // ava | kai: whose node paid the hold invoice
  "provider": "hazy",
  "service": "extract",              // extract (Scout/Hazy: URL → key facts JSON) | translate (Lexi)
  "input": { "url": "https://…", "instructions": "key facts" },   // translate: { "text": "…", "targetLanguage": "Spanish" }
  "priceCkb": 3, "priceShannons": "300000000",
  "status": "cancelled",             // held | working | delivered | verifying | passed | failed_verification | settled | cancelled | error
  "paymentHash": "0xbef6…",          // H = sha256(P); Ava made P
  "hashAlgorithm": "sha256",
  "invoice": "fibt1…",
  "preimage": null,                  // P, published only after settlement (null while held, and forever if cancelled)
  "feeCkb": 0.003,
  "result": { … },                   // provider output once delivered (see Results below), else null
  "verification": Verification | null,
  "timeline": [                      // every step, in order, with the server time it happened
    { "step": "invoice_created", "at": "…", "ms": 3, "detail": "hold invoice on H, expiry 600 s" },
    { "step": "payment_sent", "at": "…", "ms": 12 },
    { "step": "held", "at": "…", "ms": 558 },
    { "step": "work_started", "at": "…" },
    { "step": "delivered", "at": "…", "ms": 6120 },
    { "step": "verified", "at": "…", "ms": 2400, "detail": "fail: 3 of 5 quotes not on the page" },
    { "step": "cancelled", "at": "…", "ms": 722, "detail": "InvoiceCancelled; 3 CKB back to Ava" }
  ],
  "timings": { "invoiceMs": 3, "heldMs": 558, "workMs": 6120, "verifyMs": 2400, "settleMs": null, "cancelMs": 722 },
  "error": null,
  "createdAt": "…", "updatedAt": "…"
}
```

### `Verification`

```jsonc
{
  "pass": false,
  "checks": [                        // deterministic checks first, in this order
    { "name": "schema", "pass": true, "detail": "title, summary, 5 facts, 2 links" },
    { "name": "quotes_on_page", "pass": false, "detail": "3 of 5 quotes not found in the fetched page",
      "missing": ["…quote text…"] },
    { "name": "bounds", "pass": true, "detail": "5 facts (3–8), quotes 12–300 chars" },
    { "name": "links_on_page", "pass": true, "detail": "2 of 2 links appear on the page" }
  ],
  "rubric": { "ran": false, "score": null, "reasons": [], "model": "claude-haiku-5-5" },  // runs only if every deterministic check passed
  "reasons": ["3 of 5 quotes are not on the page"],
  "ms": 2400
}
```

### Results

- `extract` (Scout, Hazy): `{ "title": "…", "summary": "…", "facts": [{ "fact": "…", "quote": "exact words from the page" }], "links": [{ "text": "…", "url": "…" }], "pageBytes": 48123, "pageHash": "0x…" }`
- `translate` (Lexi): `{ "targetLanguage": "Spanish", "translation": "…", "backTranslation": "…", "notes": "…" }`

## Routes

### `GET /api/health`

`{ "ok": true, "nodes": { "ava": true, "scout": true, "lexi": true, "hazy": true }, "version": "0.1.0", "commit": "abc1234" }`

### `GET /api/state`

The switchboard: every node and channel, the owner and the budget. A stale-while-revalidate snapshot: answered at
once from the last snapshot (`updatedAt` = when it was built, `ageMs` = its age now, `refreshing` = a background refresh
is running; one starts when the snapshot is 3 s old). A node that did not answer the last refresh within 1.5 s keeps its
previous view with `"stale": true, "staleSince": "…", "error": "…"`; the top-level `"stale"` is true if any node or the
budget is stale. `/api/proof` works the same way (`updatedAt`, `ageMs`, `refreshing`).

```jsonc
{
  "network": "testnet",
  "updatedAt": "…",
  "explorer": "https://testnet.explorer.nervos.org",
  "hub": { "id": "bottle", "name": "bottle", "pubkey": "02b6d4e3…", "label": "CkbaNode-1, public Fiber testnet node" },
  "nodes": [Node, Node, Node, Node],             // ava, scout, lexi, hazy
  "owner": {                                     // the owner of Ava's CURRENT budget channel
    "kind": "browser",                           // browser (key only in the owner's browser) | server (operator key on the server)
    "address": "ckt1…",                          // that owner's CKB address: funded the budget, receives the leftover on revoke
    "addressUrl": "https://testnet.explorer.nervos.org/address/ckt1…",
    "onchainCkb": 9599.99                        // live cell capacity at that address (null if the CKB RPC is down)
  },
  "budget": Budget,
  "auth": {                                      // fnn RPC Biscuit auth on Ava's node (no secret values)
    "enabled": true,
    "publicKey": "ed25519/…",                    // the node verifies tokens with this
    "tokens": [
      { "holder": "ava", "scope": ["write(\"payments\")", "read(\"payments\")"],
        "expiresAt": "…", "ttlS": 900, "active": true, "revocationId": "…" },
      { "holder": "owner", "scope": ["write(\"channels\")", "read(\"channels\")", "read(\"node\")", "read(\"peers\")"], "expiresAt": "…", "active": true },
      { "holder": "switchboard", "scope": ["read(\"channels\")", "read(\"node\")", "read(\"peers\")", "read(\"payments\")", "read(\"graph\")"], "expiresAt": "…", "active": true }
    ]
  },
  "limits": { "perJobCapCkb": 20, "dailyCapCkb": 150, "ceiling": { "perJobCapCkb": 20, "dailyCapCkb": 150 }, "spentTodayCkb": 11.0, "chatPerIpPer10Min": 12 }
}
```

### `Budget`

```jsonc
{
  "status": "active",                // none | opening | active | closing | revoked | failed
  "channelId": "0x…",
  "fundedBy": "owner",               // owner (external funding from the owner's address) | node
  "openedReason": "auto_restore",    // owner_open | auto_restore | browser_fund | null (adopted at first start)
  "fundingAmountCkb": 400,
  "spendableCkb": 298.5,             // Ava's local balance in the budget channel = the hard cap
  "inFlightCkb": 3,                  // held in hold invoices right now
  "perJobCapCkb": 20,                // Ava refuses a single job above this (soft cap, in the app)
  "dailyCapCkb": 150, "spentTodayCkb": 11.0,
  "fundingTx": "0x…", "fundingTxUrl": "…",
  "closeTx": null, "closeTxUrl": null,               // set after revoke
  "closeTo": "ckt1…",                // where the leftover goes on close: the lock this channel was opened with (stored per channel)
  "ownerKind": "browser",            // browser | server | null
  "pendingExternal": null,           // or { channelId, ownerAddress, amountCkb, expiresAt } while a browser owner is signing
  // per-budget facts of the current budget (the same fields as BudgetFacts below):
  "openedAt": "…", "readyAt": "…" | null, "expiresAt": "…" | null, "revokedAt": "…" | null,
  "revokeReason": null, "closedAt": null, "jobsPaid": { "count": 1, "totalCkb": 8, "lastPaymentHash": "0x…", "lastKind": "settled", "lastAt": "…" },
  "browserBudgetMinutes": 15,        // how long a visitor's browser-funded budget lasts
  "restore": Restore,                // the automatic operator-budget restore (below)
  "avaToken": { "active": true, "expiresAt": "…" },  // Ava's payment token; revoke stops it
  "history": [ BudgetFacts, … ]      // newest first, 20 at most
}
```

### `BudgetFacts`

Everything a reloaded UI needs to redraw one budget's stepper. In `Budget.history[]` and from `GET /api/budget/:channelId`.

```jsonc
{
  "channelId": "0x…",
  "status": "revoked",               // opening | active | closing | revoked | failed
  "isCurrent": false,                // true = Ava's budget right now
  "fundedBy": "owner",
  "ownerKind": "browser",            // browser | server
  "openedReason": "browser_fund",    // owner_open | auto_restore | browser_fund | null
  "closeTo": "ckt1…",                // the owner lock stored with the channel; revoke and expiry close to it
  "fundingAmountCkb": 500,
  "fundingTx": "0x…", "fundingTxUrl": "…",
  "openedAt": "…",                   // funding tx submitted
  "readyAt": "…" | null,             // ChannelReady: Ava could pay from it from here
  "expiresAt": "…" | null,           // browser budgets only: openedAt + 15 min; the server closes it to the owner then
  "revokedAt": "…" | null,           // the close was asked for
  "revokeReason": "browser_revoke",  // owner_revoke | browser_revoke | expired | handover | closed | null
  "closeTx": "0x…" | null, "closeTxUrl": "…" | null,
  "closedAt": "…" | null,            // channel Closed on chain
  "jobsPaid": {                      // payments Ava made while this channel was her budget (job settles, buys, keysends)
    "count": 1, "totalCkb": 8, "lastPaymentHash": "0x…", "lastKind": "settled", "lastAt": "…" }
}
```

`revokeReason`: `owner_revoke` (operator token), `browser_revoke` (key proof), `expired` (the 15-minute box ran out),
`handover` (a newer budget took over), `closed` (closed some other way, e.g. by the hub).

### `Restore`

Ava is never left without a budget. When the live budget ends (any revoke, a visitor budget expiring, or the channel
closing for any reason) and no visitor's channel is about to take over, the server opens a new operator-funded budget
(600 CKB) by itself. `budget` events on `/api/events` carry each step.

```jsonc
{
  "state": "restoring",              // idle | restoring | ready | waiting_funds | failed | off
  "message": "Restoring Ava's budget…",   // a ready-made banner line, null when idle
  "reason": "browser_revoke",        // why the last budget ended (a revokeReason, or no_budget / open_failed / restart)
  "channelId": "0x…" | null,         // the operator channel being opened (null in the first second)
  "fundingTx": "0x…" | null,
  "amountCkb": 600,
  "startedAt": "…", "readyAt": "…" | null,
  "error": null, "nextAttemptAt": null,   // set when failed / waiting_funds
  "topUp": null,                     // { claimId, at } when the operator wallet was topped up from the faucet
  "enabled": true
}
```

UI: show `message` while `state` is `restoring` (≈ 60–90 s: funding tx, then ChannelReady), then `ready`.
`waiting_funds`: the operator wallet was low; a faucet claim went out and the restore retries every 30 s.
`failed`: retried with backoff (1, 2, 4 … 30 min); at most 6 automatic restores per hour. `off`: the operator revoked
with `restore: false`. Restores are not started while a visitor's funded channel is still opening (it takes over instead).

### `GET /api/budget`

`Budget` (same as `state.budget`, uncached).

### `GET /api/budget/:channelId`

`BudgetFacts` for one budget channel (current, waiting to take over, or long closed), with its live status, plus
`spendableCkb` and `restore`. Keep the `channelId` from submit in `localStorage` and call this after a reload.
`404 not_found` for a channel that was never one of Ava's budgets.

### `POST /api/budget/revoke` (owner token OR owner key proof)

Two ways to authorise it:

1. Operator: header `Authorization: Bearer <XORV_OWNER_TOKEN>`. Body optional: `{ "channelId": "0x…", "restore": false }`.
   `restore: false` (operator only) switches the automatic restore off until the operator next calls `/api/budget/open`.
2. Browser owner (no token): prove you hold the key the channel was funded from.
   ```jsonc
   { "channelId": "0x…",                                   // optional, defaults to the current budget channel
     "proof": {
       "message": "xorv:revoke:<channelId lowercase>:<unix seconds>",   // exactly this; within 10 minutes of server time
       "signature": "0x…",                                  // CKB secp256k1 message signature, 65 bytes:
                                                            //   await signer.signMessageRaw(message)   (CCC SignerCkbPrivateKey)
       "publicKey": "0x02…"                                 // signer.publicKey (33-byte compressed)
     } }
   ```
   The server checks the signature (`ccc.verifyMessageCkbSecp256k1`) and that `blake160(publicKey)` equals the args of the
   lock stored with that channel. Otherwise `401 bad_proof`. With neither a token nor a proof you get `401 unauthorized`.

What it does, in order: stops issuing Ava's payment token and drops the current one (Ava can no longer call
`send_payment` on her node), cancels held jobs and stops subscriptions, then `shutdown_channel` with `close_script` = the
lock **stored with that channel at open time** (never a server default), so the leftover lands at that owner's address
on chain. Waits up to 60 s for the close transaction hash.

`200`:
```jsonc
{ "channelId": "0x…", "status": "closing",
  "reason": "browser_revoke",        // owner_revoke | browser_revoke
  "revokedAt": "…",
  "closeTo": "ckt1…", "closeTx": "0x…" | null, "closeTxUrl": "…" | null,
  "leftoverCkb": 287.5, "toOwnerCkb": 387.49999472 | null, "tokenRevokedAt": "…", "shutdownMs": 1830, "closeTxMs": 41200 | null,
  "autoRestore": true }              // the server will reopen an operator budget (see Restore)
```

`closeTx` is `null` when the hub takes more than 60 s to co-sign the close (it happens with bottle). The close tx
then arrives in a `budget` event and in `GET /api/budget/:channelId` (`closeTx`, then `status: "revoked"`).

`409 budget_closing` if that channel is already closing or closed; `409 budget_opening` if it is not ready yet.

`leftoverCkb` is Ava's spendable channel balance at close. `toOwnerCkb` is what the close tx actually pays to the owner's lock: that balance plus Ava's side's 100 CKB reserve, minus the close fee. It is read from the close tx, or `null` if the tx isn't readable yet.

`401` without the token. Follow-up: a `budget` event on `/api/events` when the close tx is seen and when it is committed.

### `POST /api/budget/limits` (owner only)

Header as above. Body: `{ "perJobCapCkb": 5 }` and/or `{ "dailyCapCkb": 50 }`. The owner can lower a cap, or raise it back, at run time. The server config is the ceiling (20 CKB per job and 150 CKB per day on the public demo). `200 { "perJobCapCkb", "dailyCapCkb", "ceiling": { "perJobCapCkb", "dailyCapCkb" } }`, and a `budget` event goes out. Out-of-range values → `400 bad_limit`. A job above the per-job cap is refused by `get_quote`/`open_job` with `over_job_cap`, before any invoice exists.

### `POST /api/budget/open` (owner only)

Header as above. Body: `{ "amountCkb": 600 }` (100–1000, and at least the hub's auto-accept minimum + 100 CKB reserve: 500 for bottle today; below that → 400 `below_hub_minimum`). The owner funds the channel from the owner's address
(`open_channel_with_external_funding` → owner signs → `submit_signed_funding_tx`); Ava's node never holds that money
outside the channel, and the channel's `shutdown_script` is the owner's lock.

`202`: `{ "channelId": "0x…", "status": "opening", "fundingTx": "0x…", "fundingTxUrl": "…", "openMs": 2300 }`
The channel becomes `ChannelReady` about 60 s later (a `budget` event says so); Ava's token is reissued then.

### Browser-held owner key (the server never sees it)

The owner funds Ava's budget from a key that exists only in their browser. Flow:

```
new key in the browser (CCC)  →  POST /api/faucet {address}  →  poll GET /api/balance?address=…  (≈ 1–3 min)
→ POST /api/budget/external/prepare {ownerLock, amountCkb}   →  sign in the browser
→ POST /api/budget/external/submit {channelId, signedTx}      →  watch /api/events `budget` (≈ 60 s to ChannelReady)
→ the new channel becomes Ava's budget; the previous budget channel is closed to its own owner
→ revoke any time with a key proof (above): the leftover lands at the browser key's address
```

Browser sketch (CCC, `@ckb-ccc/core`):

```ts
const client = new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(client, ccc.hexFrom(crypto.getRandomValues(new Uint8Array(32))));
const { script } = await signer.getRecommendedAddressObj();
const address = await signer.getRecommendedAddress();
const ownerLock = { code_hash: script.codeHash, hash_type: script.hashType, args: script.args };
const prep = await post("/api/budget/external/prepare", { ownerLock, amountCkb: 500 });
const signed = await signer.signOnlyTransaction(ccc.Transaction.from(prep.unsignedTxCcc));
await post("/api/budget/external/submit", { channelId: prep.channelId, signedTx: { witnesses: signed.witnesses.map(w => ccc.hexFrom(w)) } });
```

#### `POST /api/faucet`

Body `{ "address": "ckt1…" }` (a testnet default-lock address). Claims 10,000 testnet CKB from the public Nervos faucet
for it. Limits: 1 claim per address per hour, 3 per IP per hour, 30 per day for the whole demo.

`200 { "address": "ckt1…", "amountCkb": 10000, "claimId": "710401" | null, "status": "pending" | null, "note": "…" }`
Errors: `400 bad_address`, `429 rate_limited` (with `retryAfterS` for the IP limit), `429 faucet_daily_cap`, `502 faucet_error`.

#### `GET /api/balance?address=ckt1…`

`200 { "address": "ckt1…", "onchainCkb": 10000, "lock": { "code_hash", "hash_type", "args" } }` (live cell capacity, cached 5 s).

#### `POST /api/budget/external/prepare`

No token. Body: `{ "ownerLock": { "code_hash": "0x9bd7e06f…3cce8", "hash_type": "type", "args": "0x<20 bytes>" }, "amountCkb": 500 }`
(camelCase `codeHash`/`hashType` also accepted, or `{ "ownerAddress": "ckt1…" }` instead of `ownerLock`).
`amountCkb` 100–1000 and at least bottle's minimum + reserve (500 today). The owner address needs `amountCkb + 62` CKB.

Ava's node calls `open_channel_with_external_funding` with `funding_lock_script` = `shutdown_script` = `ownerLock`.
Only one owner can be signing at a time; a prepared tx expires after 280 s (fnn aborts at 300 s).

`200`:
```jsonc
{
  "channelId": "0x…",
  "amountCkb": 500,
  "ownerLock": { "code_hash": "0x9bd7…", "hash_type": "type", "args": "0x…" },
  "ownerAddress": "ckt1…",
  "expiresAt": "…", "expiresInS": 280,
  "txHash": "0x…",                       // must not change: only witnesses may be filled in
  "unsignedTx": { /* fnn snake_case CKB tx, owner's 65-byte witness placeholder already in place */ },
  "unsignedTxCcc": { /* the same tx as CCC TransactionLike (camelCase); ccc.Transaction.from(unsignedTxCcc) */ },
  "sign": {
    "scheme": "secp256k1_blake160_sighash_all",
    "message": "0x…",                    // the 32-byte sighash; sign it directly (no extra hashing) for a raw signature
    "witnessIndex": 0,                   // put the 65-byte r|s|v signature into WitnessArgs.lock of witnesses[witnessIndex]
    "ownerInputs": [0],                  // inputs locked by ownerLock
    "howTo": "…"
  },
  "prepareMs": 3900
}
```
Errors: `400 bad_owner_lock` (not a secp256k1_blake160 lock: fnn accepts only that as a close script), `400 bad_amount`,
`400 below_hub_minimum`, `400 insufficient_funds`, `409 prepare_pending` (someone else is signing), `409 budget_opening`,
`429 rate_limited` (6 per IP per 10 min).

#### `POST /api/budget/external/submit`

Body: `{ "channelId": "0x…", "signedTx": { "witnesses": ["0x…", …] } }`. `signedTx` may also be the whole signed tx
(CCC camelCase or fnn snake_case); then its hash must equal `txHash` from prepare. The server takes the prepared tx and
fills in only the witnesses, checks that `witnesses[witnessIndex]` carries a non-zero 65-byte lock, and calls
`submit_signed_funding_tx`. It stores `ownerLock` with the channel; revoke will close to it.

```jsonc
{ "channelId": "0x…", "status": "opening", "ownerAddress": "ckt1…", "fundingTx": "0x…", "fundingTxUrl": "…", "submitMs": 120,
  "openedAt": "…",
  "expiresAt": "…",                  // openedAt + 15 min: the server closes this budget back to your key then
  "budgetMinutes": 15,
  "note": "…" }                      // says the above in one sentence for the UI
```

A visitor's budget is a 15-minute demo budget. Revoke any time before `expiresAt`; otherwise at `expiresAt` the server
closes it to the visitor's key (`revokeReason: "expired"`, leftover on chain at that address) and then restores the
operator's budget (`Restore`), so the next visitor finds Ava with money. `prepare` also returns `budgetMinutes` and a
`budgetNote` line so the UI can say this before the visitor signs.

Errors: `410 prepare_expired`, `400 wrong_channel`, `400 tx_changed` (anything but witnesses differs), `400 unsigned`.

When the channel reaches `ChannelReady` (about 60 s; a `budget` event goes out), it becomes Ava's budget
(`ownerKind: "browser"`, `closeTo` = the browser address), Ava's payment token is reissued, and the previous budget
channel is closed to its own stored owner lock.

### `GET /api/providers`

```jsonc
{ "providers": [
  { "id": "scout", "name": "Scout", "tagline": "Reads a page, returns key facts with exact quotes",
    "pubkey": "021b…", "online": true, "inboundCkb": 141.0,      // how much more this provider can receive right now
    "disclosure": null,
    "services": [
      { "id": "extract", "kind": "job", "priceCkb": 8, "unit": "job", "description": "URL → title, summary, 3–8 facts each with an exact quote, links" },
      { "id": "watch", "kind": "subscription", "priceCkb": 1, "unit": "update", "description": "Re-reads a URL every N seconds; pays per update (one invoice per update, or keysend)" } ],
    "catalog": [] },
  { "id": "lexi", "name": "Lexi", "services": [ { "id": "translate", "kind": "job", "priceCkb": 5, … } ],
    "catalog": [ { "itemId": "lexi-channels-es", "title": "Payment channels explained (Spanish)", "priceCkb": 4,
                   "kind": "result", "bytes": 2210, "contentHash": "0x8f1c…" } ], … },
  { "id": "hazy", "name": "Hazy", "disclosure": "Hazy runs on a deliberately weak, corner-cutting prompt so the verifier can be seen failing real output.", … }
] }
```

### `POST /api/chat` (SSE)

Body: `{ "message": "Get me the key facts from https://… , verified.", "sessionId": "s_…", "agent": "ava" }` (`sessionId` optional; the
first event returns one; send it back to continue the conversation; sessions live 2 h in memory). `agent` is `ava`
(default, Maya's agent) or `kai` (Ben's agent); sessions are per agent, and each stream only carries that agent's payments.

Response: `text/event-stream`. Each event is `event: <type>` + `data: <json>`:

| event | data | when |
| --- | --- | --- |
| `session` | `{ "sessionId": "s_…" }` | first |
| `text` | `{ "delta": "…" }` | Ava's words, streamed |
| `tool_call` | `{ "id": "toolu_…", "name": "open_job", "input": { … } }` | Ava calls a tool |
| `tool_result` | `{ "id": "toolu_…", "name": "open_job", "ok": true, "ms": 640, "result": { … }, "error": null }` | the tool returns (RPC results inside: payment hash, status, latency) |
| `payment` | `PaymentEvent` | a payment moved during this turn |
| `job` | `Job` (without `timeline` detail trimmed) | a job changed status during this turn |
| `error` | `{ "error": "…", "code": "…" }` | something failed (the stream still ends with `done`) |
| `done` | `{ "sessionId": "s_…", "stopReason": "end_turn", "usage": { "inputTokens": 1234, "outputTokens": 456 } }` | last |

Ava's tools (names as they appear in `tool_call`):

| tool | input | result (main fields) |
| --- | --- | --- |
| `list_providers` | `{}` | providers with services, prices, catalog |
| `get_quote` | `{ provider, service, input }` | `{ provider, service, priceCkb, feeEstimateCkb, routeOk, withinCaps, reasons }` (uses `send_payment dry_run`) |
| `open_job` | `{ provider, service, input, maxPriceCkb }` | `Job` with `status: "held"`, `paymentHash`, `timings.heldMs` |
| `check_job` | `{ jobId }` | `Job` (waits up to 60 s for delivery) |
| `verify_result` | `{ jobId }` | `Verification` |
| `release_payment` | `{ jobId }` | `{ jobId, status: "settled", paymentHash, preimage, settleMs, feeCkb }` (refuses unless verification passed) |
| `withhold_payment` | `{ jobId, reason }` | `{ jobId, status: "cancelled", paymentHash, cancelMs, refundedCkb, failedError: "InvoiceCancelled" }` |
| `buy_result` | `{ provider, itemId }` | `{ itemId, paymentHash, ciphertext, iv, tag, key (= preimage), plaintext, paidMs, feeCkb }` |
| `start_subscription` | `{ provider, url, intervalS?, maxUpdates?, mode?: "invoice" \| "keysend" }` (interval 10–120 s, 1–10 updates, default `invoice`) | `{ subscriptionId, status: "running", mode, firstUpdate }` |
| `stop_subscription` | `{ subscriptionId }` | `{ subscriptionId, status: "stopped", updates, paidCkb }` |
| `budget` | `{}` | `Budget` |
| `list_credit_requests` | `{}` | open and recent requests from Ben (`CreditRequest`) |
| `give_credits` | `{ requestId? , amountCkb?, note? }` (latest open request if both omitted) | `{ requestId, status: "paid", paymentHash, amountCkb, feeCkb, ms, route: "ava → bottle → scout → kai", kaiCreditsCkb }`. Pays Kai's invoice from Maya's budget through the same guard as jobs: gift cap 50 CKB, daily cap, channel balance |
| `pass_on_subscription` | `{ subscriptionId?, to: "kai", payer?: "ava" \| "kai" }` (newest running watch if omitted; payer defaults to `ava`) | the `Subscription` with `recipient: "kai"`, `payer`, `passedAt` |

Kai's tools (`agent: "kai"`): the job tools above (`list_providers`, `get_quote`, `open_job`, `check_job`,
`verify_result`, `release_payment`, `withhold_payment`), paid from **Kai's own node**, plus:

| tool | input | result (main fields) |
| --- | --- | --- |
| `my_credits` | `{}` | `{ spendableCkb, canReceiveCkb, inFlightCkb, perJobCapCkb (10), watchesPassedToBen, … }`; `spendableCkb` is Kai's real channel balance |
| `ask_for_credits` | `{ amountCkb (1–50), note? }` | `CreditRequest` with `status: "open"`: a Fiber invoice created **on Kai's node** (expiry 1 h, at most 5 open requests) |
| `take_over_subscription` | `{ subscriptionId? }` (the watch passed to Ben if omitted) | the `Subscription` with `payer: "kai"`, `takenOverAt`; the next updates are paid from Kai's node |
| `stop_subscription` | `{ subscriptionId }` | as for Ava (only a watch Ben receives) |
| `return_credits` | `{ amountCkb? }` (everything left if omitted) | `{ paymentHash, returnedCkb, feeCkb, ms, route: "kai → scout → bottle → ava", kaiCreditsCkb }`: keysend back to Ava's budget channel |

Kai at 0 CKB refuses jobs with `code: "out_of_credits"`; a job over 10 CKB refuses with `over_job_cap`.

### `GET /api/events` (SSE)

Live feed for the switchboard. Events:

| event | data |
| --- | --- |
| `hello` | `{ "serverTime": "…", "lastId": 41 }` |
| `payment` | `PaymentEvent` |
| `job` | `Job` |
| `subscription` | `{ "subscriptionId", "provider", "url", "status": "running" \| "stopped", "updates", "paidCkb", "lastUpdate": { "tick", "changed", "title", "pageHash", "at" } }` |
| `budget` | `Budget` (on open, ready, revoke, expiry, close tx seen, close tx committed, and each `restore.state` change) |
| `credits` | `CreditsState` (see `GET /api/credits`): on a request, a gift, a return, and shortly after any payment to or from Kai |

A comment line (`: ping`) every 20 s keeps proxies open. Query `?since=<id>` replays stored payment events after that id.

### `GET /api/jobs`

`{ "jobs": [Job] }`, newest first, at most 50 (`?limit=` up to 200). `timeline` is included. `?buyer=ava|kai` keeps one
buyer's jobs.

### `GET /api/jobs/:id`

`Job`, or `404 { "error": "no such job", "code": "not_found" }`.

### `GET /api/subscriptions`

`{ "subscriptions": [ { "subscriptionId", "provider", "url", "status", "mode", "intervalS", "maxUpdates", "priceCkb", "updates", "paidCkb", "payments": ["0x…"], "lastUpdate", "error", "createdAt", "payer", "recipient", "payerOwner", "recipientOwner", "passedAt", "takenOverAt", "ticks" } ] }`

`payer` is the agent whose node pays the next update (`ava` or `kai`); `recipient` is who gets the updates. A watch Maya
passes on keeps `payer: "ava"` and gets `recipient: "kai"`; after Ben takes it over, `payer` is `kai`. `ticks` records
who paid each update: `[{ "tick": 2, "payer": "ava", "recipient": "kai", "paymentHash": "0x…", "ms": 1053, "feeCkb": 0.001, "at": "…" }]`.

`mode: "invoice"` (default) makes every update attributable: Scout issues a fresh invoice per update, so the receiving node knows which subscription each payment is for (fnn does not expose keysend `custom_records` to the receiver over RPC). `mode: "keysend"` is the streaming variant: Ava pushes a spontaneous payment per update.

### `GET /api/credits`

"Pass it on" state: Kai's real channel, Ben's requests, Maya's gifts and the watches passed on.

```jsonc
{
  "updatedAt": "…",
  "owners": { "ava": "Maya", "kai": "Ben" },
  "kai": {
    "agent": "kai", "owner": "Ben", "pubkey": "03dd…", "address": "ckt1…", "addressUrl": "…",
    "spendableCkb": 40, "spendableShannons": "4000000000",   // Kai's local balance on his channel minus in-flight
    "canReceiveCkb": 360, "inFlightCkb": 0, "perJobCapCkb": 10,
    "channelState": "ChannelReady",
    "channel": Channel                                        // Scout → Kai, funding tx 0x26f2…3f4f
  },
  "kaiError": null,                                           // readable error if Kai's node did not answer
  "limits": { "giftCapCkb": 50, "kaiPerJobCapCkb": 10 },
  "requests": [ CreditRequest ],                              // newest first
  "gifts": [ PaymentEvent ],                                  // flow "gift", kind "paid"
  "returns": [ PaymentEvent ],                                // flow "return", kind "keysend"
  "totals": { "gifts": 7, "giftedCkb": 280 },
  "passedSubscriptions": [ Subscription ]                     // watches with passedAt, with ticks
}
```

`CreditRequest`:

```jsonc
{
  "requestId": "cr_rWowN1SF", "askedBy": "kai", "kind": "asked",
  "from": "kai", "fromOwner": "Ben", "toOwner": "Maya",
  "amountCkb": 40, "note": "Lightning facts in Hindi",
  "invoice": "fibt400…",            // issued by Kai's node
  "paymentHash": "0x986c…",
  "expiresAt": "…", "status": "paid",                         // open | paid | expired | failed
  "paidAt": "…", "latencyMs": 1160, "feeCkb": 0.08004, "error": null, "createdAt": "…"
}
```

### `GET /api/payments`

`?since=<id>` returns every payment event after that id (ascending); without it, the latest 200. `{ "payments": [PaymentEvent] }`

### `GET /api/proof`

Everything a judge needs to check on their own.

```jsonc
{
  "network": "testnet",
  "generatedAt": "…",
  "nodes": [ { "id": "ava", "name": "Ava", "pubkey": "02a7…", "address": "ckt1…", "addressUrl": "…" }, … ],
  "owner": { "address": "ckt1…", "addressUrl": "…" },
  "channels": [ { "node": "ava", "channelId": "0x…", "peer": "bottle", "state": "ChannelReady",
                  "fundedBy": "owner", "fundingTx": "0x…", "fundingTxUrl": "…", "closeTx": null, "closeTxUrl": null } ],
  "onchain": [ { "label": "faucet claim for lexi", "txHash": "0x…", "url": "…" },
               { "label": "budget channel funding (owner)", "txHash": "0x…", "url": "…" },
               { "label": "budget channel close → owner", "txHash": "0x…", "url": "…" } ],
  "payments": [ { "paymentHash": "0x…", "kind": "settled", "flow": "job", "from": "ava", "to": "scout",
                  "amountCkb": 8, "feeCkb": 0.008, "latencyMs": 417, "jobId": "job_…", "requestId": null,
                  "route": ["ava", "bottle", "scout"], "at": "…" } ],
  "passedOn": [ { "subscriptionId": "sub_…", "provider": "scout", "url": "…", "status": "stopped", "priceCkb": 1,
                  "passedAt": "…", "takenOverAt": "…", "payer": "kai", "recipient": "kai",
                  "ticks": [ { "tick": 2, "payer": "ava", "recipient": "kai", "paymentHash": "0x…", "ms": 1053, "feeCkb": 0.001, "at": "…" } ] } ],
  "totals": { "payments": 138, "settled": 23, "cancelled": 11, "paid": 54, "keysend": 16, "gifts": 6, "returns": 4,
              "movedCkb": 594.7, "feesCkb": 0.94 }
}
```

`route` is the node ids from payer to payee. With Kai in the graph it is no longer always `payer → bottle → payee`:
Ava → Kai is `ava → bottle → scout → kai`, Kai → Scout is direct, and Kai → Lexi/Hazy/Ava goes `kai → scout → bottle → …`.

## Ops (on the server)

`deploy/vps-run.sh ops kai-reset`: Kai returns his credits to Ava (keysend), then sends the routing-fee dust left over
to Scout over their direct channel (no fee), and fails loudly unless Kai ends at exactly 0 CKB. Run it before a demo.

## Owner token

`XORV_OWNER_TOKEN` lives in the server's root-only env file. It is never printed by the server. Nick reads it on the VPS
(`/opt/hk/xorv-fiber/.env`) and pastes it into the owner panel once (keep it in `localStorage`, send it only to this API).
