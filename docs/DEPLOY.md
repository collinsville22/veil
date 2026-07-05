# Deploying Veil (hybrid: Vercel frontend + always-on backend)

The wallet has two halves:

- **Frontend** (`web/`) — a static no-build SPA. **Deploys to Vercel** cleanly.
- **Backend** — the **relayer** (gasless sends; signs via the Stellar CLI keystore) and **two
  indexers** (note-discovery pollers). These are long-running, stateful processes, so they run
  on an **always-on host**, not on Vercel serverless.

```
Vercel (static SPA)  ──fetch──▶  relayer :8790   (Stellar CLI signing, unchanged)
                                  indexer :8792   (XLM vault, unchanged)
                                  indexer :8793   (USDC vault, unchanged)
```

The frontend picks its backend URLs at runtime from [`web/config.js`](../web/config.js):
`localhost` for local dev, your hosted URLs in production — so **local dev keeps working
unchanged**.

---

## Step 1 — Stand up the backend

Pick one. **Option A (tunnel) is the lightest and most secure for a demo** — your signing key
never leaves your machine.

### Option A — Your machine + a public tunnel (recommended for a demo)

Run the three services locally (as you already do), then expose them with
[cloudflared](https://developers.cloudflare.com/cloudflare-tunnel/) (or ngrok):

```bash
node web/serve.js                                   # (only needed if serving the app locally too)
CONTRACT=CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2 PORT=8792 node client/indexer.js
CONTRACT=CANNERRPWTOQCGSLQKNP7RKQGK7ILFKFVKTNZ4HFOKUCKTET5HCXX2HS PORT=8793 node client/indexer.js
node client/relayer.js                              # your existing run-relayer.ps1 works too

# one tunnel per service → three public https URLs
cloudflared tunnel --url http://localhost:8790      # relayer
cloudflared tunnel --url http://localhost:8792      # XLM indexer
cloudflared tunnel --url http://localhost:8793      # USDC indexer
```

Pros: zero host setup, and the `veil-mainnet` key stays in your local keystore. Con: your
machine must be running for the demo.

### Option B — Always-on host (Railway / Render / Fly)

Deploy **three services** from this repo (no code changes):

**Relayer** — build from [`deploy/Dockerfile.relayer`](Dockerfile.relayer) (installs the Stellar
CLI). Set these variables in the host:

| Variable | Value |
|---|---|
| `RELAYER_SECRET_KEY` | your relayer's mainnet secret (`S…`) — **a host secret; never commit it** |
| `SOURCE` | `veil-mainnet` |
| `NETWORK` | `mainnet` |
| `VAULTS` | `CCNKEPPT…BZD2,CANNERRP…CXX2HS` (both vault contract IDs) |
| `PORT` | provided by the host (or `8790`) |

`start-relayer.sh` configures the network alias and imports the identity from
`RELAYER_SECRET_KEY` at boot. *(The `stellar keys add` flags are CLI-version dependent — verify
against your version.)*

**Two indexers** — plain Node services (no Dockerfile needed), start command `node client/indexer.js`:

| Service | `CONTRACT` | `PORT` |
|---|---|---|
| XLM indexer | `CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2` | host-provided |
| USDC indexer | `CANNERRPWTOQCGSLQKNP7RKQGK7ILFKFVKTNZ4HFOKUCKTET5HCXX2HS` | host-provided |

Each service gets its own public URL.

---

## Step 2 — Point the frontend at the backend

Edit the **production** block in [`web/config.js`](../web/config.js) with your three URLs
(origins only — the app appends `/relay`, `/events` itself):

```js
} : {
  relayer:     'https://your-relayer.example',
  indexerXLM:  'https://your-xlm-indexer.example',
  indexerUSDC: 'https://your-usdc-indexer.example',
};
```

Then add those **same three origins** to the `connect-src` in
[`web/vercel.json`](../web/vercel.json) (replace the `YOUR-…-HOST` placeholders) — the strict CSP
blocks any origin not listed.

---

## Step 3 — Deploy the frontend to Vercel

```bash
cd web
vercel deploy --prod        # `vercel login` first if needed; root directory = web/
```

`vercel.json` handles the `/ → app.html` rewrite, the WASM/font content-types, and the
COOP/COEP headers the in-browser prover needs. Open the URL and unlock with a passkey.

> Note: `/index.html` is a legacy landing page that loads snarkjs from a CDN (blocked by the
> strict CSP). The real app is served at `/` (rewritten to `app.html`, which uses the vendored
> snarkjs), so this doesn't affect the wallet.

---

## Security & operational notes

- **The relayer holds a real, funded mainnet key.** Hosting it (Option B) means that key lives
  on the host (imported from `RELAYER_SECRET_KEY`). The tunnel path (Option A) keeps it in your
  local keystore — prefer it if you can. Either way, treat that account as hot and keep only
  demo-sized balances on it.
- **A public relayer is callable by anyone.** It only submits valid proofs (it can't steal
  funds), but it pays gas and sponsors burners — bounded by the built-in rate limits
  (`SPONSOR_MAX_PER_HOUR/DAY`, `MAX_OUTSTANDING`, `SPONSOR_SAFETY_XLM`). Fund it modestly and
  watch it.
- **The `revokeSweep` reserve-reclaim loop** runs inside the relayer process, so it only works
  where the relayer is long-lived (Option A/B) — not on serverless.
- Indexers are optional for *viewing* balances (the app falls back to direct RPC for the ~7-day
  event window); they exist to make older note discovery durable.
