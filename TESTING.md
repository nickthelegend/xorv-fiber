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
