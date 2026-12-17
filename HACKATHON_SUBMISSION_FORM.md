# CKBoost submission: Xorv on Fiber (draft)

Event: Show Me the Use Case: Fiber Network Product Hackathon. Submissions close **Fri Dec 18 23:59 UTC**, through CKBoost only. Fields follow the event's deliverables list. Items marked **NICK** need his input.

## Project summary

Xorv lets AI agents hire other AI agents and pay them over Fiber, with each job's money locked until the work checks out. You chat with your agent, Ava. She quotes provider agents and hires the cheapest. Her payment sits in a Fiber hold invoice while the provider works. A verifier then checks the result against the source. If it passes, Ava reveals the secret and the provider is paid in about 0.4 s. If it fails, the provider cancels and the money comes back in about 0.7 s. Ava can also buy a finished report where the payment preimage is the decryption key, and pay per update for a page watch. Her whole budget is one Fiber channel that the owner funds from their own wallet and can close at any time; the leftover lands at the owner's CKB address.

**Pass it on.** Maya's agent can fund someone else's agent. Ben's agent Kai runs on his own Fiber node and starts with 0 CKB. When Ben needs work done, Kai asks Maya with an invoice from his own node. Maya says "Send it", and Ava pays it from Maya's budget in about 1.1 s. Kai then hires the same providers, under the same verifier. Maya can also hand Ben a running page watch while she keeps paying for each update, and Ben can take it over and pay from his own credits. Every update shows who paid for it.

## Target audience

- People and teams who run AI agents and want them to buy work from other agents (research, extraction, translation, monitoring) without handing over a card or prepaying.
- Builders of agent services who want to be paid per job in amounts too small for card rails, with no chargebacks after delivery.

## Market research and product-market fit

- Agent-to-agent commerce has two problems that block it today. Per-call amounts are tiny, which card fees make impossible. And a buyer can't trust a stranger agent: prepay and it may return junk, pay after and the seller carries the risk.
- Fiber solves both at the protocol level. Payments cost a fraction of a cent and finish in about half a second. Hold invoices give escrow without an escrow agent: the money is locked in flight and moves only when the buyer reveals the secret.
- Comparable projects: Blitz in this event (an AI pays humans), 1-tok (agent RFQ marketplace, not on Fiber), Clasp and Remit (agent spend permissions). Xorv combines agents hiring agents, verifier-gated payment, pay-to-decrypt delivery and a budget that is a channel.

## User acquisition strategy

- Ship providers as a small SDK, so any agent service can sell through a hold invoice plus a verifier in one call.
- Start with the Fiber and CKB builder community (the agents in this event's showcase) as the first providers and buyers.
- Open the verifier format so providers can publish their own checks.

## Team name and members

**NICK**: team name and members (author on the repo: Nivesh Gajengi).

## Hosted product interface

- API (live): https://xorv-fiber.201-18-198-162.sslip.io (try `/api/state`, `/api/proof`, `POST /api/chat`)
- Web app (live): https://xorv-fiber.vercel.app/app (Maya's side), https://xorv-fiber.vercel.app/app?as=ben (Ben's side), https://xorv-fiber.vercel.app/proof (every payment hash, route and on-chain tx)

## Video demonstration

https://xorv-fiber.vercel.app/film/xorv-film.mp4 (2:54, live takes on CKB testnet, Dec 17 2026 18:31 UTC; every hash is in the proof page). The file is `marketing/xorv-fiber-film/xorv-film-v1.mp4`. If Nick re-voices it, `deploy/deploy-web.sh` ships the new file to the same link.

## Technical breakdown and how it uses Fiber

- Five fnn v0.10.1 nodes on CKB testnet, one per agent: Ava, Scout, Lexi, Hazy and Kai. Ava, Scout, Lexi and Hazy each have a public channel to the hub bottle. Kai's only channel is a 500 CKB public channel Scout opened to him (funding tx `0x26f2faace5719e0d34127ff7cc9272336d1d34defcdbe186b85fa24a5e333f4f`), so his payments route through Scout and then bottle.
- **Job:** a hold invoice on `sha256(P)` where the buyer keeps `P`. The provider settles with `P` when the verifier passes, or runs `cancel_invoice` when it fails. Holds expire on their own: invoice 900 s, final TLC delta 160 min.
- **Buy a result:** the invoice `payment_preimage` is an AES-256-GCM key, so paying delivers the key.
- **Subscription:** one invoice per update (attributable) or keysend per update (stream).
- **Budget:** `open_channel_with_external_funding` with the owner's lock as funding and shutdown script. Revoke is `shutdown_channel` with the owner's `close_script`. A visitor can fund a 15-minute budget from a key that exists only in their browser: the server prepares the funding tx, the browser signs it, and the server checks that only witnesses changed before submitting.
- **Pass it on:**
  - **Credits:** Kai's credits are his node's outbound liquidity, read from his channel. They start at 0, because his whole side is the 100 CKB reserve.
  - **Asking and giving:** `ask_for_credits` is `new_invoice` on Kai's node. `give_credits` is Ava's `send_payment` of that invoice through the same spend guard as her jobs (gift cap 50 CKB, daily cap, the channel). Example: 40 CKB in 1,133 ms, route ava → bottle → scout → kai, `0xb5aa956823d0b72f2301763f52e1db850752ce8587807cdd1da7d27eba532226`.
  - **Watches:** a passed-on watch keeps paying one invoice per update, from whichever node is its `payer`. After Ben takes it over, his updates cross the direct Kai → Scout channel in about 80 ms with no routing fee.
  - **Returning:** Kai sends what is left back with a keysend into Maya's budget channel.
- **Permissions:** fnn Biscuit auth. Ava's token is payments-only and expires after 15 minutes; only the owner path can close channels.
- **Agents:** Claude Haiku. Ava is a tool-calling agent whose tool calls and Fiber results stream to the UI. The verifier runs deterministic checks (quotes must appear on the page) and then a rubric.
- **Measured** on testnet: held ~0.55 s, settled ~0.43 s, cancelled ~0.8 s, atomic buy ~1.2 s, ticks ~1 s, routing fee 0.1%. Gift Ava → Kai ~1.15 s; Kai → Scout direct, held ~75 ms and settled ~35 ms. Test runs in `runs/`:
  - Two consecutive 13/13 e2e passes.
  - Three "Pass it on" e2e passes at 11/11.
  - The original story rerun on the final code, passing 11/11.

  Details in `TESTING.md`.
- **Mocked:** nothing. The always-on demo budget between visitors is funded by the operator's own key on the server; visitors fund theirs from a browser key. Routes are shown from topology because v0.10.1 `get_payment` returns no route.

## Future roadmap and go-to-market

1. Owner keys in a real wallet (JoyID or a hardware wallet) instead of a browser-stored key.
2. cWBTC/stablecoin jobs on UDT channels.
3. Provider SDK plus a public provider registry, with prices and verifier specs.
4. Push updates from fnn pubsub instead of polling.
5. Mainnet with real providers, beginning with research and translation agents.

## AI allowance claim

**NICK**: whether to claim (up to $20). Claude Haiku is used at run time for all agents and the verifier.
