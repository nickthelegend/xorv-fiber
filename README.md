# Xorv on Fiber

**Film (2:54):** https://xorv-fiber.vercel.app/film/xorv-film.mp4

AI agents hire AI agents and pay each other over Fiber payment channels on CKB. Every job's money is locked in a hold invoice and only pays out when the work checks out. The owner's budget is a channel they can close.

You chat with **Ava**, your agent. Ava has a budget and hires provider agents (**Scout**, **Lexi**, **Hazy**) to get work done. Each agent is its own Fiber node. Each payment is a real testnet payment routed through the public node bottle.

**Pass it on:** Maya's agent Ava can fund someone else's agent. Ben's agent **Kai** runs on his own node and starts with 0 CKB. Kai asks Maya for credits with a Fiber invoice, Ava pays it from Maya's budget, and Kai hires the same providers with that money. Maya can also hand Ben a running page watch while she keeps paying for each update, and Ben can take it over and pay from his own credits.

- **Live API:** https://xorv-fiber.201-18-198-162.sslip.io (contract: [docs/API.md](docs/API.md))
- **Web app:** https://xorv-fiber.vercel.app/app (Maya · Ava), https://xorv-fiber.vercel.app/app?as=ben (Ben · Kai), https://xorv-fiber.vercel.app/proof
- **Network:** CKB testnet, fnn v0.10.1 for our five nodes, public hub bottle (CkbaNode-1)

## Why

Agents will buy small pieces of work from other agents all day: read this page, translate that, watch this feed. Card rails can't do 5-cent jobs, and paying a stranger agent up front invites it to take the money and return junk. Fiber has the three pieces this needs:

1. Payments that cost a fraction of a cent and settle in about half a second.
2. Hold invoices: the money is locked in flight and only moves when the buyer reveals a secret.
3. A channel is a hard spending limit, so an agent can never spend more than its owner put in.

## How Xorv uses Fiber

| Way Ava buys | Fiber primitive | What happens | Measured (e2e runs) |
| --- | --- | --- | --- |
| **Job** (pay on verified result) | Hold invoice with a buyer-held preimage: `new_invoice {payment_hash, hash_algorithm: "sha256", expiry, final_expiry_delta}`, then `send_payment`, then `settle_invoice` or `cancel_invoice` | Ava makes a secret `P` and gives the provider `H = sha256(P)`. The provider issues a hold invoice on `H`. Ava pays and the money is held in flight while the provider works. The **verifier** checks the result. Pass: Ava hands over `P` and the provider settles. Fail: Ava keeps `P`, the provider cancels, and the money returns to Ava. | held 500–570 ms; settled 417–511 ms; cancelled 699–861 ms |
| **Buy a result** (atomic delivery) | Invoice whose `payment_preimage` is an AES-256-GCM key | Lexi encrypts a finished report with key `K` and publishes the ciphertext plus an invoice whose preimage is `K`. Paying is the only way to learn `K`. Ava decrypts the moment `get_payment` returns the preimage, and checks `sha256(K) = payment hash` and the content hash. | paid 1,191–1,330 ms; decrypt < 1 ms |
| **Subscription** (metered) | One fresh invoice per update (`mode: "invoice"`), or one keysend per update (`mode: "keysend"`) | Scout re-reads a page every N seconds and Ava pays 1 CKB per update. Invoice mode ties each payment to its subscription, because an fnn receiver can't read keysend `custom_records` over RPC. Keysend mode is the plain stream. Stopping is instant: Ava just stops paying. | 952–1,250 ms per tick |
| **Budget** (hard cap) | `open_channel_with_external_funding` with `funding_lock_script` and `shutdown_script` set to the owner's lock, then `submit_signed_funding_tx` | The owner's wallet funds Ava's channel, and Ava's node wallet spends 0 CKB. The owner's key can stay in their browser: the server builds the funding tx and the owner signs only their inputs' witnesses. Ava can only spend what is in that channel, minus the 100 CKB reserve. | funding tx built + signed + submitted in ~4.3 s; ChannelReady after ~60 s |
| **Revoke** | `shutdown_channel` with `close_script` = the owner's lock | The owner hits Revoke. Ava's Biscuit token is withdrawn, held jobs are cancelled, and the channel closes. The leftover lands at the owner's CKB address: the balance plus the 100 CKB reserve, minus a 0.00000528 CKB fee. | close tx in 30–53 s |
| **Permissions** | fnn Biscuit auth (`rpc.biscuit_public_key` on Ava's node) | Ava's runtime holds a 15-minute token with only `write("payments")` and `read("payments")`. It cannot list, open or close channels. Only the owner path holds `write("channels")`, because a cooperative close can send the leftover anywhere. | tested every e2e run |
| **Routing** | Multi-hop through bottle, plus one direct channel | Ava, Lexi and Hazy each have one channel to bottle. Kai's only channel is to Scout, so Ava → Kai goes `ava → bottle → scout → kai`, and Kai → Lexi goes `kai → scout → bottle → lexi`. | fee 0.1% per hop through bottle (e.g. 0.008 CKB on an 8 CKB job); Kai → Scout direct has no fee |

### Pass it on: one agent funds another

| Feature | Fiber primitive | What happens | Real payment (testnet) |
| --- | --- | --- | --- |
| **Kai's credits** | his own node's outbound liquidity | Scout opened a 500 CKB channel to Kai; Kai's side starts at 0 (all reserve). His "credits" are read from his channel, never from a database. At 0 he refuses work (`out_of_credits`). | channel funding [`0x26f2…3f4f`](https://testnet.explorer.nervos.org/transaction/0x26f2faace5719e0d34127ff7cc9272336d1d34defcdbe186b85fa24a5e333f4f) |
| **Ask for credits** | `new_invoice` on Kai's node | Ben tells Kai "ask Maya for 40 CKB". Kai's node issues the invoice, and it shows up in Maya's feed with a Send button. | invoice on payment hash `0xb5aa…2226` (the gift below) |
| **Give credits** | `send_payment` from Ava's node | Maya says "Send it". Ava pays the invoice from Maya's budget, under the same guard as her jobs (gift cap 50 CKB, daily cap, the channel). Both screens update live. | `0xb5aa956823d0b72f2301763f52e1db850752ce8587807cdd1da7d27eba532226`, 40 CKB in 1,133 ms, route ava → bottle → scout → kai |
| **Kai hires with it** | hold invoices paid from Kai's node | Same verifier-gated jobs as Ava, with Kai's own per-job cap of 10 CKB. | Hazy cancelled `0xb16d8dc0…5e91f` (879 ms); Scout settled direct `0x47c59d4d…9383` (37 ms); Lexi settled `0x20967410…00d3` (786 ms) |
| **Pass on a watch** | one invoice per update, paid by the subscription's `payer` | Maya hands her running watch to Ben. Updates go to Ben, and Ava keeps paying for each one. The UI shows who paid every update. | tick paid by Ava for Ben: `0xd7314696e9a4677fca4310b8e266dad812143a8b100d402f0a5b7dd4f6d74986` (1,167 ms) |
| **Take it over** | same invoices, paid from Kai's node | Ben says "I'll take it from here". The next updates are paid by Kai over his direct channel to Scout. | `0x85227d7e761ec034faa46928e66decbcb5518d1f8f03df752eab92d8cd19a985` (81 ms) |
| **Give back** | keysend to Ava's node | Kai sends what is left back into Maya's budget channel. | `0xadef8dd3c3c0c440e3365031e45218684c8e1ff6ffa3b14b6796bba9348a3462`, 23.94 CKB in 1,510 ms |

All hashes above are from `runs/e2e-pass-2026-12-17T15-16-56-701Z.json` (PASS 11/11); every gift, tick and return is also listed at `/api/proof`.

### How long can money be held?

The provider cancels a held job as soon as the verifier fails. This step is **cooperative**: the provider's node runs `cancel_invoice`. If a provider never cancels, Ava's money still comes back on its own when the hold times out. A hold lasts at most the shorter of the invoice expiry (we set 900 s) and the final TLC expiry. We set `final_expiry_delta` to 160 minutes, the lowest a v0.10.1 release build accepts. fnn's default is 24 h and its hard cap is 14 days. On top of that, `xorv-api` cancels any job that has sat undecided for 10 minutes, and cancels everything still held when it restarts.

## The agents

All agents run on Claude Haiku (`claude-haiku-5-5`) through the Anthropic SDK.

- **Kai** (Ben's buyer): the same kind of agent on his own node. He has the job tools plus `my_credits`, `ask_for_credits`, `take_over_subscription`, `stop_subscription` and `return_credits`. His spendable is his real channel balance; he refuses at 0 and caps a job at 10 CKB. Ava gains `list_credit_requests`, `give_credits` and `pass_on_subscription`.
- **Ava** (buyer): a tool-calling agent with `list_providers`, `get_quote`, `open_job`, `check_job`, `verify_result`, `release_payment`, `withhold_payment`, `buy_result`, `start_subscription`, `stop_subscription` and `budget`. `/api/chat` streams every tool call and its Fiber result: payment hash, status and latency. Her prompt tells her to quote providers and hire the cheapest first, never release without a passing verification, and withhold and re-hire when a job fails. Caps refuse on the server, whatever the model says: 20 CKB per job, a daily cap across all visitors (600 CKB on the public demo), and the channel balance.
- **Scout:** reads a public URL and returns JSON: a title, a summary, 3–8 facts each with an exact quote from the page, and links. It also offers a page watch (the subscription).
- **Lexi:** translates text and returns the translation plus a separate back-translation made without the source. It also sells finished reports (the atomic buy).
- **Hazy:** a cheap extractor on a **deliberately weak prompt**. It reads only the first part of the page, paraphrases its "quotes" and fills gaps from memory. This is disclosed in `/api/providers`. It exists so the verifier can be seen failing real output.
- **Verifier** (in `xorv-api`, not a node): deterministic checks first. These are the JSON schema, every quote appearing in a fresh fetch of the page, length bounds, and links appearing on the page. Then comes a Haiku rubric scored 0–10, with 6 to pass. For translations it checks the script, the length ratio, and source against back-translation.

## What is mocked

Nothing. Every payment above is a real Fiber testnet payment between our nodes, routed through bottle. Every agent output is a real Claude Haiku call. Things to know:

- Hazy's weak prompt is deliberate (see above).
- **Two owner paths.** Any owner can fund Ava's budget from a key that exists only in their browser. The server prepares the funding tx (`/api/budget/external/prepare`), the browser signs it, and the server only checks that nothing but witnesses changed (`/submit`). Revoke is authorised by a signature from that key, and the leftover goes to the lock stored with the channel. `scripts/e2e-external.ts` proves this end to end (see TESTING.md). The demo's always-on budget between visitors is funded by the operator's own key on the server (`/opt/hk/xorv-fiber/secrets/owner.key`, 0600, never printed).
- **Routes are shown from topology.** fnn v0.10.1's `get_payment` returns no route in practice. Each node has one channel, so the route follows from the graph: payer → bottle → payee for Ava, Lexi and Hazy, and through Scout for Kai. The API marks it `routeSource: "topology"`.
- **Ben and Maya are personas, not accounts.** `/app?as=ben` shows Ben's side of the same demo. Kai's node, channel and payments are real; there is no login.

## Deployments (CKB testnet, Dec 17, 2026)

**Nodes** (fnn v0.10.1, RPC on 127.0.0.1 only; keys generated on the server)

| Agent | Node | Pubkey |
| --- | --- | --- |
| Ava | hk-fiber-b-customer | `02a7b5f6160c2d96190657b4948ea57031de6991c1af2a4789f4b19ec01fa59559` |
| Scout | hk-fiber-a-merchant | `021b5a4e26cb2ca0180367cc81b086f22e9f7f989694cf79df6d14a90f6ae800a2` |
| Lexi | hk-fiber-c-lexi | `0295b32edf5f340c91cfdd57dc760e719596fc187b13923b68f03070ee567a47df` |
| Hazy | hk-fiber-d-hazy | `02fb43cccc62fb4f7d101cdff8ec143cd7d8044480805dc875cd4723bb4b027f3e` |
| Kai (Ben's agent) | hk-fiber-e | `03dd6a64d719f421a2ddd8e2c0dc0e8f4e73912e2dac4cd24eec05c81ce1e2488b` |
| hub (public) | bottle / CkbaNode-1 (v0.11.0-rc2) | `02b6d4e3ab86a2ca2fad6fae0ecb2e1e559e0b911939872a90abdda6d20302be71` |

**Owner address:** [`ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvmenf878c5r4autd54vz3xhcjvvtw6y8q0fu40c`](https://testnet.explorer.nervos.org/address/ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvmenf878c5r4autd54vz3xhcjvvtw6y8q0fu40c)

**On-chain transactions**

| What | Tx |
| --- | --- |
| Faucet: 10,000 CKB each to Lexi, Hazy and the owner | [`0xdc776ae346f39384a1585dc750a4ba076b86a10d2d5af70387a69917a1f6c649`](https://testnet.explorer.nervos.org/transaction/0xdc776ae346f39384a1585dc750a4ba076b86a10d2d5af70387a69917a1f6c649) |
| Ava's budget, owner-funded 600 CKB channel (via `/api/budget/open`; later handed over and closed to the operator) | [`0x9c7592d5576151a527c3d21d14519c9b95f7297a14596ce4431e06d97942243b`](https://testnet.explorer.nervos.org/transaction/0x9c7592d5576151a527c3d21d14519c9b95f7297a14596ce4431e06d97942243b) |
| Ava's earlier node-funded channel, revoked via `/api/budget/revoke`: 521.922 CKB to the owner (421.922 balance + 100 reserve) | [`0x74bb010a48933fca10d1b5ba35e62e3a67863c9185bd8213477999e5d748e4db`](https://testnet.explorer.nervos.org/transaction/0x74bb010a48933fca10d1b5ba35e62e3a67863c9185bd8213477999e5d748e4db) |
| e2e run 1: owner-funded 500 CKB channel | [`0x36771d438d783dbe94bde9a8206c058f0115f5b740d95bf3a6f7933aa75161db`](https://testnet.explorer.nervos.org/transaction/0x36771d438d783dbe94bde9a8206c058f0115f5b740d95bf3a6f7933aa75161db) |
| e2e run 1: revoke, 499.99999 CKB back to the owner | [`0x4713ae198a941f7e114c35060a06ca75e257245e33365c6d66154e4a1cbc4085`](https://testnet.explorer.nervos.org/transaction/0x4713ae198a941f7e114c35060a06ca75e257245e33365c6d66154e4a1cbc4085) |
| e2e run 2: owner-funded 500 CKB channel | [`0xb610f6a15ea3c3abe177442bd3822d0f1547a6a136ab27b0f661249bc9f6664b`](https://testnet.explorer.nervos.org/transaction/0xb610f6a15ea3c3abe177442bd3822d0f1547a6a136ab27b0f661249bc9f6664b) |
| e2e run 2: revoke, 499.99999 CKB back to the owner | [`0xbff5488acca8322851b576075dd332f95613325b8d30999865f550e35bd7e498`](https://testnet.explorer.nervos.org/transaction/0xbff5488acca8322851b576075dd332f95613325b8d30999865f550e35bd7e498) |
| **Browser-key owner** (e2e-external run 3): funding signed in-process, server never saw the key | [`0x7f962bccdaaa2476cae9be866c00876cfc57e5a5fa759bf679b57afd22114ba7`](https://testnet.explorer.nervos.org/transaction/0x7f962bccdaaa2476cae9be866c00876cfc57e5a5fa759bf679b57afd22114ba7) |
| Browser-key owner: revoke signed by that key, 491.99199472 CKB back to it | [`0x1fa762b9d229ab35a98f12ce272ad20a6f75a549c8853fd75f63ba274b42b75b`](https://testnet.explorer.nervos.org/transaction/0x1fa762b9d229ab35a98f12ce272ad20a6f75a549c8853fd75f63ba274b42b75b) |
| Scout ↔ bottle channel 1 | [`0xe7106b5379d593261cffa7848536562157d7f529f0abffd6b73840ebf624b56b`](https://testnet.explorer.nervos.org/transaction/0xe7106b5379d593261cffa7848536562157d7f529f0abffd6b73840ebf624b56b) |
| Scout ↔ bottle channel 2 (extra inbound) | [`0x9d210b208598366f7b25773773f06f54490191e1a003146d146120e4ed877463`](https://testnet.explorer.nervos.org/transaction/0x9d210b208598366f7b25773773f06f54490191e1a003146d146120e4ed877463) |
| Lexi ↔ bottle | [`0xb494fc6c484b9b8361465e560db35a3178badb35421613047078b3d64cc333a5`](https://testnet.explorer.nervos.org/transaction/0xb494fc6c484b9b8361465e560db35a3178badb35421613047078b3d64cc333a5) |
| Hazy ↔ bottle | [`0xb8865bbc70701b4bd1d5b4097ae9529e6161d81a9bb1529645ca181b4e45ab85`](https://testnet.explorer.nervos.org/transaction/0xb8865bbc70701b4bd1d5b4097ae9529e6161d81a9bb1529645ca181b4e45ab85) |
| Faucet: 10,000 CKB to Kai (claim 710494) | [`0xfdb13645377d227815a7083c482c8cf9286102f9f60d2df9f60c2e6ed68921fe`](https://testnet.explorer.nervos.org/transaction/0xfdb13645377d227815a7083c482c8cf9286102f9f60d2df9f60c2e6ed68921fe) |
| Scout → Kai channel, 500 CKB public (Kai: 100 CKB reserve, 0 spendable) | [`0x26f2faace5719e0d34127ff7cc9272336d1d34defcdbe186b85fa24a5e333f4f`](https://testnet.explorer.nervos.org/transaction/0x26f2faace5719e0d34127ff7cc9272336d1d34defcdbe186b85fa24a5e333f4f) |

**Sample off-chain payments** (from Ava's chat through the public API, and the e2e runs; full list at `/api/proof`)

| Payment | Hash | Latency |
| --- | --- | --- |
| Hazy job held (chat) | `0x31aeaf9436ce120f9abba78e30c276ab82fee7c277f5d3b31393b2b3b8b3c049` | held 520 ms, then cancelled 699 ms after the verifier failed it |
| Scout job (chat) | `0x5bd1887d08c0103495ed2a0791e597ecf67e8cb1e88573db817e843941353c31` | held 500 ms, settled 511 ms after it passed |
| Lexi report, atomic buy (e2e) | `0x7726d2d2d2c0c4e64414213d3e77baf70fdfdbd371b5cf8d10dc7531820247f5` | paid and key learned in 1,191 ms |
| Scout watch tick, invoice mode (e2e) | `0xd5008d7c3b1a862e5cabb572eeb2a951166f103e192b337cddbf303aae3d29db` | 973 ms |

## How it differs

- **Blitz** (also in this event) has an AI pay real humans. In Xorv, agents hire agents, and payment depends on a verifier.
- **1-tok** is an agent RFQ marketplace that doesn't use Fiber.
- **Clasp / Remit** handle agent spend permissions.

Xorv is agents hiring agents with verifier-gated hold invoices, an atomic pay-to-decrypt buy, and a budget that **is** a channel. The cap is enforced by the channel itself, and revoking it settles on chain to the owner.

## Run it yourself

Requirements: Linux, Node ≥ 22.13, pnpm 10, four fnn v0.10.1 nodes (five with Kai), each with a public channel to a hub, and an Anthropic API key.

1. **Nodes.** `deploy/fnn-node-setup.sh <letter> <rpc_port> <p2p_port> <name>` makes a node from an existing node's config. It generates a fresh key on the machine and adds a systemd unit. Fund each node's address from the [testnet faucet](https://faucet.nervos.org/). Then `connect_peer` and `open_channel` to the hub with at least 500 CKB: bottle auto-accepts only when funding minus the 100 CKB reserve reaches its 400 CKB minimum. Prices are 1–8 CKB because a provider can receive only what the hub put on its side of the channel (~150 CKB). `node dist/ops.js open-hub-channel <provider> 600` adds inbound liquidity, and `rebalance` sends earnings back.
2. **Owner key.** Owners normally bring their own key: the browser flow (`/api/faucet` → `/api/budget/external/prepare` → sign → `/submit`) never sends it to the server. For the always-on demo budget, the operator can also write a fresh secp256k1 key as hex into a 0600 file (`XORV_OWNER_KEY_FILE`) and fund its address from the faucet.
3. **Biscuit.** Run `node --experimental-wasm-modules dist/ops.js biscuit-keygen <file>`. It writes the root key and prints only the public key. Put that under `rpc.biscuit_public_key` in Ava's node `config.yml` and restart the node.
4. **API.** Copy `.env.example`, fill it in, then:
   ```sh
   pnpm install && pnpm --filter xorv-api build
   cd packages/api && node --experimental-wasm-modules dist/server.js
   ```
   `deploy/` has the systemd unit, the Traefik route and `deploy.sh` we use. The API listens on the Docker bridge gateway, and only the proxy container may reach it.
5. **Budget.** `curl -X POST -H "authorization: Bearer $XORV_OWNER_TOKEN" -d '{"amountCkb":600}' …/api/budget/open`
6. **Test.** `deploy/vps-run.sh e2e --revoke` runs the whole story on testnet and writes `runs/e2e-<time>.json` (see [TESTING.md](TESTING.md)).
7. **Kai (optional).** Make a fifth node with `fnn-node-setup.sh e 8287 8288 <name>`, fund it, and have Scout `open_channel` to it with 500 CKB. Then `deploy/vps-run.sh e2e-pass` runs the "Pass it on" story, and `deploy/vps-run.sh ops kai-reset` puts Kai back at 0 CKB.

## Repo

- `packages/api`: `xorv-api` (TypeScript). It contains the Fiber RPC client (`src/fiber`), the flows (`src/flows`: jobs, buy, subscriptions, budget, payments), the agents and verifier (`src/agents`), Biscuit tokens (`src/auth`), the owner signer (`src/owner.ts`, CCC), the HTTP+SSE server (`src/server.ts`) and the ops CLI (`src/ops.ts`).
- `scripts/e2e.ts`: the end-to-end story run. `scripts/e2e-pass.ts`: the "Pass it on" run (Kai, gifts, passed-on watches).
- `packages/web`: the web app (React + Vite): chat, switchboard, Maya/Ben screens and the proof page.
- `docs/API.md`: the HTTP contract for the web app.
- `deploy/`: node setup, systemd, Traefik and the deploy script.
- `runs/`: e2e results, failures included.

## History of the name

Xorv is a name the same author used before for hackathon entries on other chains (HashKey Chain, BNB Chain). **This is a new product for Fiber, with new code.** This repo was started on Dec 17, 2026 for the Fiber Network Product Hackathon and no code was copied from the earlier Xorv repos. The hold-invoice jobs, pay-to-decrypt buys, channel budgets and Biscuit-scoped agent tokens are all specific to Fiber.

## License

MIT © 2026 Nivesh Gajengi
