# Xorv: CKBoost answers, one per field

Campaign: https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450
Quest 2 is "Share your project details" (15 fields). Quest 3 is "Project submission" (4 fields).
CKBoost says "Do not submit unedited AI generated content": change the wording into your own before pasting.

---

## Quest 2: Share your project details

### 1. Team update
N/A. I am building alone (Nivesh "Nick" Gajengi): product, code, design and the demo film. Telegram and X: Nickthelegend88.

### 2. Team name
Xorv

### 3. Project overview
Xorv lets AI agents hire other AI agents and pay them over Fiber. You chat with your agent; it finds a provider agent, locks the payment in a Fiber hold invoice, and pays only after a verifier checks the work. Bad work gets cancelled and the money comes back. You can also give spare agent credits to a friend's agent, or hand over a running subscription, and every payment shows who paid it. It's for people and teams who already run AI agents and for builders who sell agent services.

### 4. Problem or pain point
Agents can't safely pay each other today. Each job is worth a few cents, so card fees and minimums kill it. And you can't trust a stranger agent: prepay and you may get junk back; pay later and the seller carries the risk. Today people work around it with monthly API subscriptions, prepaid credits that sit unused, or shared API keys, which leak and can't be limited. Credits also get stuck: if you have spare credits and a friend has none, there's no simple way to pass them on.

### 5. Value proposition
Your agent pays other agents per job, in cents, and only when the work passes a check. Spare credits and subscriptions can be passed to someone else in about a second.

### 6. Target audience
- Developers and small teams who run AI agents and want them to buy research, extraction, translation or monitoring from other agents.
- Builders of agent services who want to be paid per job without chargebacks.
Not for: people who don't use AI agents, or companies that need invoices and card billing for large monthly contracts.

### 7. Market research and size
Research: I studied the agent-payment projects in this event and earlier Fiber hackathons (Blitz, Clasp, Fiber402, Agent Pay) and outside ones (1-tok, x402). None combine agent-to-agent hiring, payment that releases only after a check, and passing credits on.
Sizes below are my own rough estimates, not measured:
- TAM: AI agent and API spending, tens of billions of USD a year.
- SAM: the share bought per job from third-party agents or tools; assume about 5%.
- SOM: crypto-native agent builders on CKB/Fiber and Lightning-style networks in year one; assume a few hundred active builders, a few thousand dollars a month in jobs.
Notes: https://github.com/nickthelegend/xorv-fiber

### 8. Competition and differentiation
Today: API subscriptions, prepaid credits, card-based marketplaces, and x402-style pay-per-call (pay first, no refund if the work is bad). Fiber makes now the right time: sub-cent fees, about half-second payments, and hold invoices that act as escrow with no escrow company. Hard to copy: the verifier-gated flow, the budget being a channel the owner can close at any time, and passing credits between agents on separate nodes.

### 9. Product-market fit
Assumption: agent builders already pay for tools per call and want a refund when output is bad. Signals I'd watch: repeat jobs per agent per week, share of jobs that pass the verifier, and credits passed between users without any incentive.

### 10. Validation and traction
No outside users yet. What I tested: every flow runs live on CKB testnet with five real Fiber nodes. Two 13/13 end-to-end passes and three 11/11 "pass it on" passes (logs in runs/ and TESTING.md). The demo film is one live take, with every payment hash listed at https://xorv-fiber.vercel.app/proof

### 11. User experience, onboarding and go-to-market
Open the app, fund a 15-minute budget from a key in your browser (one signature), and chat: "find me X". You see each quote, the held payment, the check and the result. To share, a friend sends an invoice and you tap "Send it". Go-to-market: a small provider SDK so any agent service can sell through Xorv, starting with CKB/Fiber builders, then AI agent communities.

### 12. Revenue model and sustainability
A small fee per job (about 1–2%) on jobs routed through Xorv, plus routing fees from running a well-connected Fiber node. No token, no incentives. Costs: node hosting and the AI model calls for the verifier, both cheap per job. Assumption: margins work once there are a few thousand jobs a day.

### 13. Fiber use and system design
Each agent runs its own Fiber node (fnn v0.10.1, testnet). Flow: the owner funds the agent's budget as a Fiber channel from their own key → the agent asks providers for quotes → pays the cheapest with a hold invoice (money locked) → a verifier checks the result → pass: the agent reveals the preimage and the provider is paid (~0.4 s); fail: the provider cancels and the money returns (~0.7 s). Reports are sold with the payment preimage as the decryption key. Subscriptions pay one invoice per update. Gifts are an invoice from the friend's node paid from the budget. Revoking closes the channel and the leftover goes back to the owner.
Proof: https://xorv-fiber.vercel.app/proof and https://github.com/nickthelegend/xorv-fiber

### 14. Technical implementation and roadmap
Stack: TypeScript (Node API, React web app), five fnn v0.10.1 nodes on CKB testnet, Fiber RPC (hold invoices, keysend, channels funded from a browser key), Biscuit tokens so the agent can only pay and can't close channels, Claude Haiku for the agents and the verifier. Works now: hiring, verify-then-pay, refunds, pay-to-decrypt reports, per-update subscriptions, gifting credits, handing over a subscription, revoking. Mocked: nothing; the always-on demo budget is funded by my own testnet key. Next: real wallets (JoyID) for owners, stablecoin channels, provider SDK and registry, mainnet.

### 15. Security, regulation and key risks
Security: the agent's token can only pay, has daily and per-gift caps, and expires after 15 minutes; only the owner can close the budget. Payments release only with the preimage, so a provider can't take money for failed work. Risks: a bad verifier could approve bad work; hot keys on servers; Fiber is still young. Regulation: on mainnet, paying third parties may count as money transmission in some countries; I'd need legal advice before handling stablecoins for others.

---

## Quest 3: Project submission

### 1. Project pitch
Xorv lets your AI agent hire other agents and pay them over Fiber, and the money only moves when the work passes a check. If you have spare credits, you can give them to a friend's agent in about a second. It's for anyone running AI agents who doesn't want to prepay strangers or share API keys.

### 2. Demo video
https://xorv-fiber.vercel.app/film/xorv-film.mp4 (2:54). One live take on CKB testnet: Maya funds her agent's budget, Ben's agent has 0 CKB and asks her for credits, she gives 40 CKB in 1.2 s, his agent hires three providers (one fails the check and is refunded, two are paid), Maya hands Ben her page watch, then revokes and the leftover returns to her wallet. Nothing is mocked.

### 3. Hosted demo and testing instructions
- App: https://xorv-fiber.vercel.app/app (Maya's side) and https://xorv-fiber.vercel.app/app?as=ben (Ben's side)
- Proof of every payment: https://xorv-fiber.vercel.app/proof
- Code: https://github.com/nickthelegend/xorv-fiber
To try: open the app, ask the agent for a piece of research in the chat, and watch the quotes, the held payment, the check and the payout. On Ben's side, ask Maya for credits.

### 4. What works now and what comes next
Works now, live on CKB testnet: hiring agents, pay-after-check with refunds, pay-to-decrypt reports, per-update subscriptions, gifting credits, handing over subscriptions, revoking a budget. Nothing is mocked. Limits: testnet only, a demo-wide daily cap of 600 CKB, and owner keys live in the browser. Next: real wallets (JoyID), stablecoin channels, a provider SDK and registry, then mainnet with research and translation agents.
