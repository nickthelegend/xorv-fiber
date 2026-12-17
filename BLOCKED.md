# Blocked on Nick

| Item | Why it is blocked | Exact action |
| --- | --- | --- |
| Pay a provider in cWBTC (spec stretch 1: UDT channel) | The cWBTC testnet faucet sits behind a CAPTCHA, and agents don't solve CAPTCHAs. | Claim testnet cWBTC to the owner address `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqvmenf878c5r4autd54vz3xhcjvvtw6y8q0fu40c`, which holds 9,921.92 CKB. Then say "go". The owner funds a cWBTC budget channel for Ava the same way as the CKB one (external funding with `funding_udt_type_script`, ≥ 185 CKB capacity per side), and a cWBTC job gets built on it. Bottle's advertised cWBTC auto-accept minimum was 10 cWBTC on Dec 7. |
| CKBoost submission | Needs Nick's CKB wallet connection and his decisions. | Connect the wallet on the CKBoost campaign and complete the quests. Fields are drafted in `HACKATHON_SUBMISSION_FORM.md`. Team name/members, the video link, the web app link and the AI allowance claim are left for Nick. |
| Repo visibility for judges | Repo stays local until Nick decides. The rules say code "must be made privately available to the judges". | Pick private-with-judge-access or public, then add the remote and push. |

## Not blocked, not built yet

- **Owner signs in the browser.** Today the owner's key is on the server (0600, never printed). Moving the external-funding signature into the owner's browser wallet (CCC) means the server never holds the owner's money.
- **fnn pubsub.** The switchboard polls (`/api/events` is fed by the API's own payment records). Push events from fnn need `pubsub` in `enabled_modules`.
- **Web app** (`/`, `/app`, `/jobs/:id`, `/proof`): built separately against `docs/API.md`.
