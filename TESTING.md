# Testing

Everything here ran against CKB testnet: our four fnn v0.10.1 nodes, the public hub bottle and real Claude Haiku calls. Nothing is mocked. The raw results are in `runs/`.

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

CORS was checked on the public host: `/api/state`, the `/api/events` stream and the `OPTIONS /api/chat` preflight echo
`https://*.vercel.app`, `http://localhost:*` and `http://127.0.0.1:*` origins, and send no CORS header for other origins.

## Checks you can repeat

```sh
B=https://xorv-fiber.201-18-198-162.sslip.io
curl -s $B/api/health
curl -s $B/api/state | jq '.budget, .auth.tokens[0]'
curl -s $B/api/proof | jq '.totals, .onchain'
curl -sN $B/api/events
curl -sN -X POST $B/api/chat -H 'content-type: application/json' -d '{"message":"What can you buy for me, and what is my budget?"}'
```

Type check and build: `pnpm --filter xorv-api typecheck && pnpm --filter xorv-api build`.
