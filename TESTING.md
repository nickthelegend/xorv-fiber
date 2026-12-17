# Testing

Everything here ran against CKB testnet: our fnn v0.10.1 nodes (four, then five with Kai), the public hub bottle and real Claude Haiku calls. Nothing is mocked. The raw results are in `runs/`.

## The e2e story run

`scripts/e2e.ts` (bundled to `dist/e2e.js`) runs on the server next to the nodes:

```sh
/opt/hk/xorv-fiber/app/deploy/vps-run.sh e2e --revoke
```

| # | Step | Passes when |
| --- | --- | --- |
| 1 | nodes online | all four nodes answer `node_info` and Ava's budget channel is active |
| 2 | Biscuit scope | Ava's token gets `Unauthorized` for `list_channels`, `shutdown_channel` and `open_channel`, and a call with no token is rejected |
| 3 | Hazy job held | Hazy's invoice is `Received` and Ava's payment is `Inflight` |
| 4 | Hazy verified | the verifier **fails** Hazy's output |
| 5 | Hazy withheld | the invoice is `Cancelled` and Ava's payment is `Failed / InvoiceCancelled` (money back) |
| 6 | Scout job held | Scout's invoice is `Received` and Ava's payment is `Inflight` |
| 7 | Scout verified | the verifier **passes** Scout's output (deterministic checks + rubric ≥ 6) |
| 8 | Scout settled | the invoice is `Paid`, and the preimage on Ava's payment equals Ava's secret `P` |
| 9 | atomic buy | `sha256(key) = payment hash` and the decrypted text matches the advertised content hash |
| 10 | 3 keysend ticks | 3 Scout watch updates, each paid by keysend |
| 11 | 2 invoice ticks | 2 Scout watch updates, each paid by its own invoice |
| 12 | owner funds a channel | `open_channel_with_external_funding` → owner signs → `submit_signed_funding_tx` → ChannelReady |
| 13 | revoke | `shutdown_channel` with the owner's `close_script` returns a close tx |

## Results

| Run | Result | Notes |
| --- | --- | --- |
| `e2e-2026-12-17T05-32-11-563Z` | FAIL 9/11 | Every payment worked. The script wrongly expected job status `held`, but the provider had already moved it to `working`. Fixed: the script now checks the Fiber state (invoice `Received`, payer `Inflight`). |
| `e2e-2026-12-17T05-33-26-898Z` | FAIL 11/12 | All film steps passed. External funding of 150 CKB hung: bottle auto-accepts only when funding minus the 100 CKB reserve is at least 400 CKB, so the request waited forever. Fixed: the API reads the hub's `auto_accept_min_ckb_funding_amount` from the graph and refuses early (`below_hub_minimum`). The stuck negotiation was dropped with `ops abandon`. |
| `e2e-2026-12-17T05-37-17-050Z` | **PASS 13/13** | |
| `e2e-2026-12-17T05-39-57-153Z` | **PASS 13/13** | second pass in a row |

Measured in the two passing runs (latency = from `send_payment` to the state shown, polling `get_payment` / `get_invoice` every 20 ms):

| Payment | Run 1 | Run 2 |
| --- | --- | --- |
| Hazy 3 CKB: held | 552 ms | 562 ms |
| Hazy: cancelled, refunded | 861 ms | 771 ms |
| Scout 8 CKB: held | 528 ms | 531 ms |
| Scout: settled | 431 ms | 417 ms |
| Lexi report 4 CKB: paid + key | 1,245 ms | 1,191 ms |
| keysend ticks (1 CKB) | 959 / 1,185 / 971 ms | 982 / 1,057 / 988 ms |
| invoice ticks (1 CKB) | 955 / 1,180 ms | 973 / 1,056 ms |
| owner-funded channel: tx submitted | 4.3 s | 4.2 s |
| owner-funded channel: ChannelReady | 63 s | 57 s |
| revoke: close tx | 53 s | 44 s |
| routing fee | 0.1% (0.003 / 0.008 / 0.004 / 0.001 CKB) | same |

Why Hazy fails: in run 1, "5 of 5 quotes not found in the fetched page"; in run 2, "2 of 4 quotes not found". Scout's rubric scores were 8 and 7.

## "Pass it on": Kai, Ben's agent (`scripts/e2e-pass.ts`)

Kai is a second buyer agent on his **own** fifth node (`node-e`, `127.0.0.1:8287`). Scout opened Kai's only channel (500 CKB, public). Kai auto-accepted with 100 CKB, which is all reserve, so his credits start at 0 and are real outbound liquidity. The setup steps and tx hashes are in `marketing/xorv-fiber-film/SETUP.md`.

```sh
/opt/hk/xorv-fiber/app/deploy/vps-run.sh e2e-pass
```

| # | Step | Passes when |
| --- | --- | --- |
| 1 | nodes online | all five nodes answer, Ava's budget is active, and Kai's channel is `ChannelReady` |
| 2 | reset | Kai returns anything left from an earlier run (keysend `kai → scout → bottle → ava`) |
| 3 | Kai refuses at 0 | `openJob({buyer: "kai"})` throws `out_of_credits` |
| 4 | Kai asks | `ask_for_credits` creates a 40 CKB invoice **on Kai's node** (`get_invoice` → `Open`) |
| 5 | Ava gives | Ava pays it from Maya's budget through `spendGuard` (gift cap 50, daily cap). Kai's invoice ends `Paid`, Ava's payment `Success`, Kai's balance reaches 40, and Maya's spend today rises by exactly 40 |
| 6 | Kai hires Hazy | the hold invoice is `Received` and **Kai's** payment is `Inflight`. The verifier fails the result, so the invoice is `Cancelled`, Kai's payment is `Failed`, and the money is back |
| 7 | Kai hires Scout | over their direct channel (`kai → scout`): held, verified, invoice `Paid` |
| 8 | Kai hires Lexi | through bottle (`kai → scout → bottle → lexi`): held, verified, invoice `Paid` |
| 9 | pass on | Maya's running watch is passed to Ben with payer Ava. Every update after the pass has recipient Kai and payer Ava, and each payment starts at Ava's node |
| 10 | take over | after `take_over_subscription`, the next updates are paid from **Kai's node** (`kai → scout`) |
| 11 | return | Kai keysends what is left back to Ava; under 0.5 CKB of routing-fee margin stays with Kai |

| Run | Result | Notes |
| --- | --- | --- |
| `e2e-pass-2026-12-17T15-11-45-039Z` | FAIL 8/11 | Every Kai payment worked. The return used a fee estimate with no room left, so the path finder said "no path found" (nothing was sent). Fixed: the return reads Kai's balance fresh and retries with a slightly smaller amount. |
| `e2e-pass-2026-12-17T15-14-07-651Z` | FAIL 10/11 | The final return read a balance from before the last tick had settled on Kai's node. Fixed: the return re-reads after the node settles. |
| `e2e-pass-2026-12-17T15-15-55-111Z` | **PASS 11/11** | |
| `e2e-pass-2026-12-17T15-16-56-701Z` | **PASS 11/11** | second pass in a row |
| `e2e-pass-2026-12-17T15-37-51-581Z` | **PASS 11/11** | on the final code, with the original `e2e-2026-12-17T15-38-42-870Z` passing 11/11 right after it |

Measured in the passing runs (one row per run):

| Payment | Route | Latency |
| --- | --- | --- |
| gift 40 CKB, Ava → Kai | ava → bottle → scout → kai | 1,205 / 1,133 / 1,160 ms, fee 0.08 CKB |
| Hazy 3 CKB held → cancelled | kai → scout → bottle → hazy | held 739 / 650 / 694 ms, cancelled 912 / 879 / 854 ms |
| Scout 8 CKB held → settled | kai → scout | held 83 / 78 / 65 ms, settled 29 / 37 / 35 ms, no routing fee |
| Lexi 5 CKB held → settled | kai → scout → bottle → lexi | held 665 / 688 / 628 ms, settled 947 / 786 / 848 ms |
| passed-on tick paid by Ava | ava → bottle → scout | 974–1,229 ms |
| tick after take-over, paid by Kai | kai → scout | 31–105 ms |
| return to Maya | kai → scout → bottle → ava | 1,332–1,510 ms |

Why Hazy failed: "1 of 4 quotes not found in the fetched page" (runs 1 and 2); "2 of 5 quotes not found", plus quotes out of bounds (run 3).

### Through the web UI (live site, two screens)

On Dec 17 (15:27–15:34 UTC), a headless browser drove the deployed web app at 1440×900 as Maya (`/app`) and Ben (`/app?as=ben`). Every message went through `POST /api/chat`, with real Claude Haiku and real payments:

1. Ben asked for a Hindi translation, and Kai refused with 0 CKB. Ben said "Ask Maya for 40 CKB", and the request appeared on Maya's screen with a **Send 40 CKB** button.
2. Maya pressed Send ("Send it"). Ava paid in 1,091 ms (`0x45494e6337f07356cb526e073a1dda42912accab958053c291da4289a6c2ef07`), and Ben's credits showed 40.
3. Kai ran the jobs in turn:
   - Hazy 3 CKB was held and then cancelled: `0x998339c58f5d1891d40dc62cd26159ef45fd704691e0a6a3aa4a4bc950f43143`, 917 ms.
   - Scout 8 CKB settled over the direct channel: `0xe763019d95c7a390fde2d1b61960ec1041df97221fdf9583ee60c818265e1653`, 31 ms.
   - Lexi 5 CKB settled: `0x50a1775a2c7112026efc91885696042b6008aeedff786e34ee78202bbe9aac95`, 834 ms.
4. Maya passed a watch on https://github.com/nervosnetwork/fiber/releases to Ben (`sub_WzV5zmk9`).
   - Updates 2–4 were paid by Ava. Update 4: `0x74e129dcb301ce18512e1d31d13513ee25cb30d6b1a3003a7c066eb3beda6843`.
   - Ben then took it over. Updates 5–6 were paid by Kai: `0x49f010d72e63969d585e9bc86102ba8db58d52a7ae72c2107fbf97baad86d5f0` (80 ms) and `0x7d5de7f2340b9a5e458ce370557a5b5cf327f5544bcafe9b5e044a5a9647cf9a` (42 ms).

On an earlier chat try, Kai asked Hazy for "exact quotes", and Hazy obeyed and passed. Hazy now ignores the buyer's instructions (disclosed in `/api/providers`), so its corner-cutting no longer depends on how the buyer words the task.

Responsive check on the deployed site: `/app`, `/app?as=ben` and `/proof` were checked at 375 px (Chat and Live tabs) and at 1440 px. All showed no horizontal overflow and no button or tab under 44 px.

## Through the public API

These ran on `https://xorv-fiber.201-18-198-162.sslip.io`, with the owner token read on the server and never printed:

- `POST /api/budget/revoke` without a token → `401 unauthorized`.
- `POST /api/budget/revoke` with the token: Ava's token was withdrawn and her node-funded channel `0x8e898884…ac9d` closed to the owner. 521.922 CKB (421.922 balance + 100 reserve) went back in close tx `0x74bb010a48933fca10d1b5ba35e62e3a67863c9185bd8213477999e5d748e4db` (30 s).
- `POST /api/budget/open {"amountCkb":600}` → funding tx `0x9c7592d5576151a527c3d21d14519c9b95f7297a14596ce4431e06d97942243b` (4.3 s). The channel reached ChannelReady about 55 s later; `/api/budget` then showed `active`, 500 CKB spendable, `fundedBy: owner`, and Ava's token active again.
- `POST /api/chat` with "Get me the key facts from https://en.wikipedia.org/wiki/Lightning_Network … Use the cheapest provider that passes verification." Ava (Haiku) called `list_providers` and `budget`, then `get_quote` for Hazy and `open_job` (held 520 ms). She called `check_job`, then `verify_result`, which failed with rubric 4/10. She called `withhold_payment` (cancelled 699 ms), then `get_quote` for Scout and `open_job` (held 500 ms), `check_job`, `verify_result` (passed) and `release_payment` (settled 511 ms). Finally she answered with the facts. 56,685 input + 1,765 output tokens.
- Guardrail: `POST /api/budget/limits {"perJobCapCkb":5}` (owner token), then chat "Hire Scout to get the key facts from https://en.wikipedia.org/wiki/Payment_channel, verified." Ava's `get_quote` came back `withinCaps: false` ("8 CKB is above the per-job cap of 5 CKB set by the owner"), and she told the owner instead of paying. No invoice was created. The cap was restored to 20 afterwards. Values above the server ceiling (e.g. 50) → `400 bad_limit`.
- `GET /api/events?since=40` replays the payment events after id 40, then streams live ones.

## Browser-held owner key (`scripts/e2e-external.ts`)

Proves that an owner can fund and revoke Ava's budget with a key the server never sees. The script makes a fresh
secp256k1 key in memory (never written or printed). It drives the running API over HTTP for every owner step, signs
locally with CCC (`SignerCkbPrivateKey`), and checks the chain.

```sh
XORV_API_URL=http://10.0.1.1:8790 /opt/hk/xorv-fiber/app/deploy/vps-run.sh e2e-external
```

| Run | Result | Notes |
| --- | --- | --- |
| `e2e-external-2026-12-17T06-40-27-534Z` | FAIL 8/10 | Two check bugs, no flow bugs. The job's balance check read the channel before fnn removed the fulfilled TLC; the close paid 491.992 CKB = 400 − 8.008 + 100 reserve − fee, so the job did go through the new channel. The leftover check took its "before" balance after the close had already committed. Fixed: poll the balance after settling, and take "before" right after funding. |
| `e2e-external-2026-12-17T06-45-38-868Z` | FAIL 8/9 | Bottle took longer than the API's 60 s wait for the cooperative close, so revoke returned `closeTx: null` (allowed by the contract). The server recorded the close later (`0x5b2f0b3e…`). Fixed: the script now follows the channel until the close tx appears. That run's sweep went out before the close landed, so about 492 test CKB stayed at its throwaway address. |
| `e2e-external-2026-12-17T06-50-16-681Z` | **PASS 10/10** | below |

Run 3, step by step (owner address `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdk5r5vhr9appa3rkzugqtappg6jmcetfcruxhs2`):

| Step | Result |
| --- | --- |
| `POST /api/faucet` | claim 710363; 10,000 CKB arrived after 41 s. A second claim for the same address → `429 rate_limited` |
| `POST /api/budget/external/prepare` | channel `0xcd4ba33a…5e89`, tx hash `0x7f962bcc…4ba7`, sighash message + witness 0 + owner input 0, in 3.0 s. A bad lock → `400 bad_owner_lock`; 300 CKB → `400 below_hub_minimum` |
| `POST …/submit` with a tampered output / unsigned witnesses | `400 tx_changed` / `400 unsigned` |
| sign in-process (CCC) + `POST …/submit` | accepted in 8 ms. Funding tx [`0x7f962bccdaaa2476cae9be866c00876cfc57e5a5fa759bf679b57afd22114ba7`](https://testnet.explorer.nervos.org/transaction/0x7f962bccdaaa2476cae9be866c00876cfc57e5a5fa759bf679b57afd22114ba7), which is the same hash as prepared |
| handover | ChannelReady after 60 s and the channel became Ava's budget (`ownerKind: browser`, 400 CKB spendable). The previous operator channel `0xa774a326…` went to ShuttingDown, closing to its own (operator) lock |
| Scout job through the new channel | payment `0xd71054201f3ef5e3352c3a4525493b4a4210e1bfa89808c857efc61ebf15143b`: held 559 ms, settled 404 ms. The channel went 400 → 391.992 CKB (8.008 = price + fee) |
| revoke without auth / with a stranger's signature | `401 unauthorized` / `401 bad_proof` |
| revoke signed by the owner key (`xorv:revoke:<channelId>:<unix>`) | `closeTo` = the key's address. Close tx [`0x1fa762b9d229ab35a98f12ce272ad20a6f75a549c8853fd75f63ba274b42b75b`](https://testnet.explorer.nervos.org/transaction/0x1fa762b9d229ab35a98f12ce272ad20a6f75a549c8853fd75f63ba274b42b75b) came after the API's 60 s wait, so the script followed the channel for it |
| leftover on chain | close tx committed; 491.99199472 CKB went to the key's lock, and its balance went 9,499.99999536 → 9,991.99199008 |
| restore operator budget | channel `0xd93e4fb9…d234`, funding tx `0x050f84cc34807b75ffec577af072def4c80b70782b4d8d849fbca4d2c5224ffa` |
| sweep | the key's 9,991.99 CKB went to the operator address in tx `0x815bd7485ea76b34187d120abcc9dead2f426d6215b15500997258afb555d0d1`, so nothing is stranded |

### Ava is never left without a budget (auto-restore, 15-minute visitor budgets)

After a live visitor revoked their wallet budget, Ava had no budget left. Now the server restores one by itself:
whenever the live budget ends (any revoke, a visitor budget expiring, or the channel closing for any reason) and no
visitor's channel is about to take over, the operator's key opens a new 600 CKB budget. `budget` events carry
`restore.state` (`restoring` → `ready`). A visitor's budget lasts 15 minutes from submit (`expiresAt` in the submit
response); then the server closes it back to the visitor's key and restores the operator budget.

```sh
deploy/vps-run.sh e2e-external            # fund → pay → revoke → automatic restore → facts route
deploy/vps-run.sh e2e-external --expiry   # + a second budget nobody revokes: closed at expiresAt, restore again
```

| Run | Result | Notes |
| --- | --- | --- |
| `e2e-external-2026-12-17T07-25-11-678Z` (`--expiry`) | FAIL 10/13 | Every server behaviour worked; the 3 failures were in the script. It read the job's payment hash before declaring it, so the job step and the facts step failed even though the job paid (`0x411bd873…36a3`, which `jobsPaid` reports). The restore check gave the `ready` event only 1.5 s; the watcher publishes it on its next 5 s pass. Fixed: the script declares the hash first and waits up to 30 s, and the API now reports `ready` as soon as the restored channel is active. |
| `e2e-external-2026-12-17T07-44-45-598Z` | **PASS 11/11** | fund → pay → revoke → automatic restore → facts route, below |

Run 5, step by step (owner key `ckt1qzda0cr0…cn93tcn`, made in memory and swept afterwards):

| Step | Result |
| --- | --- |
| faucet | claim 710369; 10,000 CKB after 41 s. Second claim → `429 rate_limited` |
| prepare / refusals | channel `0x753f0ef7…7ec6`; bad lock → `bad_owner_lock`, 300 CKB → `below_hub_minimum`; tampered → `tx_changed`, unsigned → `unsigned` |
| sign (CCC) + submit | funding tx [`0x4500757d…ca01`](https://testnet.explorer.nervos.org/transaction/0x4500757dfaeb1cd345dfae254fb7b7ab7521ba94077cd52b010bb5b903e7ca01) = the prepared hash; `expiresAt` 08:00:33 = `openedAt` + 15 min |
| handover | ready after 99 s; the operator budget `0xd44cdb7f…` went to ShuttingDown (closing to the operator) |
| Scout job | payment `0x8bf5ce3c4436ab23ea1b84545f9b1f9e5e100695726687011ecdcdc37311acce`: held 520 ms, settled 449 ms; channel 400 → 391.992 |
| revoke by key proof | no auth → `401 unauthorized`, stranger key → `401 bad_proof`; owner key → close tx [`0xb2beda06…a70f`](https://testnet.explorer.nervos.org/transaction/0xb2beda06191e89c15b3ac93f4b82ea10d9058a20fd31363825fd7e994fd3a70f) in 52.7 s |
| leftover on chain | committed; 491.99199472 CKB to the key (9,499.99 → 9,991.99) |
| **automatic restore** | 1 s after the revoke, the `budget` event showed `restore: restoring`. At 07:47:29 the server had opened operator budget `0xf3c43a7c…7b73`, funding tx [`0xdcbce5cf…4792`](https://testnet.explorer.nervos.org/transaction/0xdcbce5cfac3deb23cbf9e9032449fb7a720b22de5c4092cd923db6ac04694792), `openedReason: auto_restore`. It was `active` with `restore: ready` at 07:49:01. Nobody called `/api/budget/open` |
| `GET /api/budget/0x753f0ef7…` | `openedReason: browser_fund`, `openedAt` 07:45:33, `readyAt` 07:47:10, `expiresAt` 08:00:33, `revokedAt` 07:47:25, `revokeReason: browser_revoke`, `jobsPaid: {count: 1, totalCkb: 8, lastPaymentHash: 0x8bf5ce3c…}`, `closeTx` = the close above. An unknown channel → `404` |
| sweep | 9,991.99 CKB back to the operator in [`0xddcb2f1d…943e`](https://testnet.explorer.nervos.org/transaction/0xddcb2f1deee40a1ac822a7856d25f814ad42d7c06dec7d1614c50ac86719943e) |

Run 4 (`--expiry`), the automatic parts (owner key `ckt1qzda0cr0…ny`, made in memory and swept afterwards):

| Step | Result |
| --- | --- |
| fund + handover | funding tx [`0x7861f622…0de5`](https://testnet.explorer.nervos.org/transaction/0x7861f622531ede75ff9b5ae5d107c161571d6a485b5c8023859dab7fcdd70de5); ready 42 s later; submit returned `expiresAt` = `openedAt` + 15 min |
| revoke by key proof | close tx [`0x9dc60abe…07b8`](https://testnet.explorer.nervos.org/transaction/0x9dc60abe85493078d0eea9697a839335c33b123ed84aeafb1c1e575738d307b8) (in 29.6 s), committed; 491.99199472 CKB to the key |
| automatic restore | 5 s after the revoke the server opened operator budget `0xa9c8f2e3…03d3` (funding [`0x9ed672e8…ae68`](https://testnet.explorer.nervos.org/transaction/0x9ed672e8367c752814c63cb6686d630e113dd692d639587db6b3fe813e9fae68)); it was ready 40 s later. Nobody called `/api/budget/open` |
| facts route | `GET /api/budget/0xf9a31957…` → `openedReason: browser_fund`, `readyAt`, `expiresAt`, `revokedAt`, `revokeReason: browser_revoke`, `jobsPaid: {count: 1, totalCkb: 8, lastPaymentHash: 0x411bd873…}`, `closeTx` = the close above |
| second budget, never revoked | funding tx [`0x7ad7adab…8a61`](https://testnet.explorer.nervos.org/transaction/0x7ad7adab0ba07dfa056913c52d1713d3454adad3724c85b4c91a9dfec3f88a61), `expiresAt` 07:42:34.8 |
| auto-expiry | the server closed it at 07:42:37.1 (2 s after `expiresAt`, `revokeReason: expired`). Close tx [`0xc6c5adbf…19a2`](https://testnet.explorer.nervos.org/transaction/0xc6c5adbfbf7985715a331533bf3a89739b7b08424797d002f023089ba6b319a2) committed: 499.99999472 CKB to the key (9,491.99 → 9,991.99) |
| restore after expiry | operator budget `0xd44cdb7f…1936` (funding [`0xf425fa9f…bc89`](https://testnet.explorer.nervos.org/transaction/0xf425fa9fb32e08b47c864230e8961ed30676f8b757f8cf6640923d4e79fcbc89)) opened at 07:42:46, 9 s after the expiry close started, and ready at 07:43:57; events `restoring` → `ready` |
| sweep | 9,991.99 CKB back to the operator in [`0x27ca015c…0037`](https://testnet.explorer.nervos.org/transaction/0x27ca015ccfed00d7670323b2ef65e217c84e369b5432c073530cd6b725650037) |

CORS was checked on the public host: `/api/state`, the `/api/events` stream and the `OPTIONS /api/chat` preflight echo
`https://*.vercel.app`, `http://localhost:*` and `http://127.0.0.1:*` origins, and send no CORS header for other origins.

## `/api/state` and `/api/proof` latency

The UI saw `/api/state` take 7–20 s while a budget was being restored: each cache miss rebuilt the snapshot inline
from fnn RPCs (four nodes, Ava's channel list, graph capacities, the CKB indexer), and a node busy funding or closing a
channel held the request. Now both routes are stale-while-revalidate snapshots. A request gets the last snapshot at once
(`updatedAt`, `ageMs`, `refreshing`). If the snapshot is 3 s old or more, the request starts one background refresh. The
refresh fans out to the nodes and the budget in parallel with a 1.5 s per-call timeout. A node that misses it keeps its
last view with `stale: true` and `staleSince`, and the top-level `stale` is set. No request waits on an RPC except the
very first one after boot, and the snapshots are warmed at boot.

Measured on the VPS against the internal address (`10.0.1.1:8790`, so server time plus loopback), 20 sequential
requests per row. With 0.5 s spacing most requests hit the old 3 s cache. With 3.2 s spacing every request finds the
snapshot expired, which is the polling UI's case. All runs were at rest: no restore was running.

| Route | Before p50 / p95 / max (ms) | After p50 / p95 / max (ms) |
| --- | --- | --- |
| `/api/state`, 0.5 s spacing | 2 / 107 / 198 | 2 / 6 / 7 |
| `/api/proof`, 0.5 s spacing | 4 / 21 / 192 | 2 / 7 / 8 |
| `/api/state`, 3.2 s spacing | 20 / 200 / 211 | 6 / 13 / 14 |
| `/api/proof`, 3.2 s spacing | 18 / 216 / 256 | 8 / 24 / 24 |

From outside, a Mac to the public host, time to first byte was p50 ≈ 230 ms and p95 ≈ 655 ms for both routes after the
change. That is network and TLS, not the server.

## Checks you can repeat

```sh
B=https://xorv-fiber.201-18-198-162.sslip.io
curl -s $B/api/health
curl -s $B/api/state | jq '.budget, .auth.tokens[0]'
curl -s $B/api/proof | jq '.totals, .onchain'
curl -sN $B/api/events
curl -sN -X POST $B/api/chat -H 'content-type: application/json' -d '{"message":"What can you buy for me, and what is my budget?"}'
```

```sh
curl -s $B/api/credits | jq '.kai.spendableCkb, .requests[0], .passedSubscriptions[0].ticks'
curl -sN -X POST $B/api/chat -H 'content-type: application/json' -d '{"agent":"kai","message":"How many credits do you have?"}'
```

Type check and build: `pnpm --filter xorv-api typecheck && pnpm --filter xorv-api build`.
