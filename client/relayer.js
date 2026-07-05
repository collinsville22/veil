// Veil relayer — CLI-IDENTITY signing.
//   POST /relay   — submit a `transact` (private send); the user needs ZERO XLM.
//
// Gas is paid by the `veil-mainnet` keystore identity THROUGH the Stellar CLI (`--source`),
// so the raw secret key never enters this process — the CLI signs from its own keystore by name.
// This is the same trust model as the contract deploys. No @stellar/stellar-sdk, no RELAYER_SECRET.
//
//   env: STELLAR_CMD (default 'wsl'), STELLAR_PATH (default '/root/.local/bin/stellar'),
//        SOURCE (identity, default 'veil-mainnet'), NETWORK (alias, default 'mnet'),
//        CONTRACT (fallback vault), VAULTS (comma-sep allowlist), PORT (default 8790)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const HORIZON = process.env.HORIZON || 'https://horizon.stellar.org';
const SPONSOR_BUFFER = process.env.SPONSOR_BUFFER || '1';   // XLM gifted to each burner for fees/gas (reclaimed on burn); deposit gas << 0.3 so 1 XLM is ample
const SPONSOR_BUFFER_MAX = 5;
// ---- anti-grief + reserve-recovery for SPONSORED PERSISTENT TRUSTLINES (the enableTrustlineG path) ----
// A burner sponsorship self-reclaims on close-merge; a trustline on the user's PERMANENT deposit address does not, so
// S's 0.5 XLM reserve would lock forever. These bound the exposure (no caller can ever empty S) and a lazy sweep
// reclaims each 0.5 XLM the moment the owner self-funds >= 0.5 XLM available (which every real depositor must do anyway).
const SPONSOR_SAFETY_XLM   = +(process.env.SPONSOR_SAFETY_XLM || '1');   // S never lets its available balance drop below this
const MAX_OUTSTANDING      = +(process.env.MAX_OUTSTANDING || '25');     // hard cap on un-recovered sponsored persistent trustlines
const SPONSOR_MAX_PER_HOUR = +(process.env.SPONSOR_MAX_PER_HOUR || '3');
const SPONSOR_MAX_PER_DAY  = +(process.env.SPONSOR_MAX_PER_DAY || '20');
const GRANTS_FILE          = process.env.GRANTS_FILE || path.join(__dirname, 'sponsored.json');
const REVOKE_MODE          = process.env.REVOKE_MODE || 'sweep';         // 'sweep' | 'off'
const REVOKE_EVERY_MS      = +(process.env.REVOKE_EVERY_MS || 120000);

// The vendored Stellar SDK is loaded for BUILDING classic sponsorship txs only — it NEVER signs and never
// sees a secret key. Signing is still done by the CLI keystore identity (signWithCli), same trust model as /relay.
let _SDK = null;
function getSDK() {
  if (_SDK) return _SDK;
  const code = fs.readFileSync(path.join(__dirname, '..', 'web', 'vendor', 'stellar-sdk.min.js'), 'utf8');
  const g = {}, m = { exports: {} };
  new Function('module', 'exports', 'window', 'self', 'globalThis', 'global', code)(m, m.exports, g, g, g, g);
  _SDK = g.StellarSdk || (m.exports && m.exports.Contract ? m.exports : g);
  return _SDK;
}

const STELLAR_CMD = process.env.STELLAR_CMD || 'wsl';
// when STELLAR_CMD is 'wsl', the linux stellar path is the first arg; if running natively in WSL,
// set STELLAR_CMD=/root/.local/bin/stellar and STELLAR_PATH='' .
const PREFIX = (process.env.STELLAR_PATH === undefined ? '/root/.local/bin/stellar' : process.env.STELLAR_PATH)
  .split(' ').filter(Boolean);
const SOURCE = process.env.SOURCE || 'veil-mainnet';
const NETWORK = process.env.NETWORK || 'mnet';
const CID = process.env.CONTRACT || 'CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2';
const PORT = process.env.PORT || 8790;
const TIMEOUT = +(process.env.TIMEOUT_MS || 120000);
const RELAY_FEE = process.env.RELAY_FEE || '2000000';   // max INCLUSION fee (stroops, 0.2 XLM) so Soroban transacts win a congested ledger instead of being evicted ("submission timeout"); network charges only what's needed. Default CLI 100 stroops loses under load.
const RELAY_TRIES = +(process.env.RELAY_TRIES || '3');  // resubmit on submission timeout — the transact's nullifiers make a resubmit idempotent on-chain (a duplicate that lands is rejected), so it can never double-spend
// Allowlist of vaults the relayer may submit to. Prevents a request from steering the signer at an
// arbitrary contract. Defaults to the hardened mainnet vaults (old CB44YIJO/CDNJON3T are dead).
const VAULTS = new Set((process.env.VAULTS || [CID,
  'CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2',
  'CANNERRPWTOQCGSLQKNP7RKQGK7ILFKFVKTNZ4HFOKUCKTET5HCXX2HS',
].filter(Boolean).join(',')).split(',').map((s) => s.trim()).filter(Boolean));
const pickVault = (req) => (req && VAULTS.has(req)) ? req : CID;

// ---- input validation (defense-in-depth; execFile with an arg array already blocks shell injection) ----
const isHex = (s) => typeof s === 'string' && /^[0-9a-fA-F]+$/.test(s);
const isVault = (s) => typeof s === 'string' && /^C[A-Z2-7]{55}$/.test(s);
const isG = (s) => typeof s === 'string' && /^G[A-Z2-7]{55}$/.test(s);
const isAmt = (s) => /^-?\d{1,30}$/.test(String(s));

// ---- sponsor solvency + grant tracking (the anti-grief gate + the reserve sweep both use these) ----
// available native XLM = balance - minReserve - selling_liabilities ; minReserve = (2 + subentries + sponsoring - sponsored)*0.5
// (mirrors veil-app.js line ~440; a SPONSORED trustline is net-zero here — +1 subentry, +1 num_sponsored cancel — so it
// costs the OWNER nothing until the sponsorship is revoked, at which point num_sponsored drops and their minReserve rises 0.5.)
function availableXlm(acct) {
  const nat = (acct.balances || []).find((b) => b.asset_type === 'native'); if (!nat) return 0;
  const subs = (acct.subentry_count || 0) + (acct.num_sponsoring || 0) - (acct.num_sponsored || 0);
  return (+nat.balance) - (2 + subs) * 0.5 - (+(nat.selling_liabilities || 0));
}
// Atomic write (temp + rename) with a rolling .bak, so a torn write (SIGKILL/OOM/disk-full) can never leave the live
// store as invalid JSON that loadGrants would swallow to [] — which would drop tracking of every outstanding 0.5 XLM reserve.
function loadGrants() { for (const f of [GRANTS_FILE, GRANTS_FILE + '.bak']) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {} } return []; }
function saveGrants(g) {
  try { const tmp = GRANTS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(g));
    try { if (fs.existsSync(GRANTS_FILE)) fs.copyFileSync(GRANTS_FILE, GRANTS_FILE + '.bak'); } catch (e) {}
    fs.renameSync(tmp, GRANTS_FILE);
  } catch (e) { console.error('[grants] save failed:', e.message); }
}
const outstandingGrants = () => loadGrants().filter((x) => !x.recovered).length;
// Serialize every GRANTS_FILE read-modify-write (sponsor() append vs the sweep's merge-back vs an overlapping sweep).
// Node is single-threaded, but these span awaits — an unguarded rewrite would clobber a concurrently-appended grant,
// which would strand its 0.5 XLM reserve forever. All mutations must go through withGrantsLock.
let _grantsLock = Promise.resolve();
function withGrantsLock(fn) { const p = _grantsLock.then(fn, fn); _grantsLock = p.then(() => {}, () => {}); return p; }
const grantKey = (g) => g.account + '|' + g.code + '|' + g.issuer;
const _ipHits = new Map();                                             // ip -> [ms timestamps] sliding window (per-process; fine at this scale)
function ipGate(ip) {
  const now = Date.now(), HOUR = 3600e3, DAY = 86400e3;
  const arr = (_ipHits.get(ip || '?') || []).filter((t) => now - t < DAY);
  if (arr.filter((t) => now - t < HOUR).length >= SPONSOR_MAX_PER_HOUR) throw new Error('rate limit — too many enable requests this hour, try later');
  if (arr.length >= SPONSOR_MAX_PER_DAY) throw new Error('rate limit — too many enable requests today, try tomorrow');
  arr.push(now); _ipHits.set(ip || '?', arr);
}

// Run the Stellar CLI (signs via the keystore identity; never sees the raw secret here).
function runStellar(args) {
  return new Promise((resolve, reject) => {
    execFile(STELLAR_CMD, [...PREFIX, ...args], { timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = (stdout || '') + '\n' + (stderr || '');
        const hm = out.match(/tx\/([0-9a-f]{64})/i) || out.match(/transaction:\s*([0-9a-f]{64})/i);
        const hash = hm ? hm[1] : null;
        if (!err) return resolve({ hash, status: 'SUCCESS' });
        console.error('[runStellar FAIL]', args.slice(0, 6).join(' '), '::', (out || '').replace(/\s+/g, ' ').trim().slice(0, 400)); // surface the CLI stderr so /relay failures are diagnosable
        if (err.killed || /ETIMEDOUT/i.test(err.code || '') || /timed? ?out/i.test(err.message || '')) {
          return reject(new Error('TIMEOUT submitting to network — it may still land'));
        }
        const em = out.match(/Error\([^)]*\)/);
        reject(new Error(em ? em[0] : (out.split('\n').find((l) => /error/i.test(l)) || 'submit failed').trim().slice(0, 160)));
      });
  });
}

// Raw CLI stdout (no tx-hash parsing) — used to read the sponsor's address from the keystore.
function runStellarRaw(args) {
  return new Promise((resolve, reject) => {
    execFile(STELLAR_CMD, [...PREFIX, ...args], { timeout: TIMEOUT, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => err ? reject(new Error(((stderr || '') + (stdout || '')).slice(0, 200))) : resolve((stdout || '').trim()));
  });
}
// Sign a built tx envelope with the keystore identity via the CLI (secret stays in the keystore).
// NOTE: `stellar tx sign` reads the envelope on stdin and prints the signed envelope; flag names are
// CLI-version dependent — adjust here if your `stellar` differs.
function signWithCli(xdr) {
  return new Promise((resolve, reject) => {
    const p = spawn(STELLAR_CMD, [...PREFIX, 'tx', 'sign', '--sign-with-key', SOURCE, '--network', NETWORK], { timeout: TIMEOUT });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => reject(new Error('spawn failed: ' + e.message)));
    p.on('close', () => {
      const signed = (out.trim().match(/[A-Za-z0-9+/]{60,}={0,2}/) || [])[0];
      signed ? resolve(signed) : reject(new Error('tx sign produced no envelope: ' + (err || out).slice(0, 200)));
    });
    p.stdin.write(xdr); p.stdin.end();
  });
}
let _sponsorAddr = null;
async function sponsorAddr() {
  if (_sponsorAddr) return _sponsorAddr;
  const out = await runStellarRaw(['keys', 'address', SOURCE]);
  const m = out.match(/G[A-Z2-7]{55}/); if (!m) throw new Error('could not read sponsor address');
  return (_sponsorAddr = m[0]);
}
// Build a CAP-0033 sponsorship bootstrap for a one-time burner B: create B + a spendable buffer + a TOKEN_X
// trustline, all reserves sponsored by the relayer S. Returns an S-signed envelope; the client co-signs with
// B (changeTrust + endSponsoring) and submits. The relayer BUILDS only the allowed ops (no untrusted XDR is
// signed) and signs via the CLI keystore — so it can never be steered into draining S.
async function sponsor(r, ctx) {
  const sdk = getSDK();
  const B = r.burner;
  if (!isG(B)) throw new Error('bad burner');
  // trustlines to open on B (source token + optionally the non-native vault asset, e.g. USDC). Array form
  // preferred; fall back to a single {code,issuer} for back-compat. Each is validated; max 2.
  let tls = Array.isArray(r.trustlines) ? r.trustlines : (r.code && r.issuer ? [{ code: r.code, issuer: r.issuer }] : []);
  tls = tls.filter((t) => t && /^[A-Za-z0-9]{1,12}$/.test(t.code || '') && isG(t.issuer || ''));
  if (tls.length > 2) throw new Error('too many trustlines');
  let buffer = String(r.buffer || SPONSOR_BUFFER);
  if (!/^\d+(\.\d{1,7})?$/.test(buffer) || Number(buffer) > SPONSOR_BUFFER_MAX) buffer = SPONSOR_BUFFER;
  const S = await sponsorAddr();
  const server = new sdk.Horizon.Server(HORIZON);
  const sAcct = await server.loadAccount(S);
  // Detect whether B already exists. Burners are always fresh (created here); the user's own deposit G-address
  // may already be live — in that case we sponsor ONLY the trustline reserve (no createAccount, no buffer).
  const bAcct = await server.loadAccount(B).catch(() => null);
  const exists = !!bAcct;
  if (exists && !tls.length) throw new Error('account exists and no trustline requested — nothing to do');
  // DEDUP: if B already trusts every requested asset, do nothing — re-sponsoring would multiply the locked reserve.
  if (exists && tls.length && tls.every((t) => (bAcct.balances || []).some((b) => b.asset_code === t.code && b.asset_issuer === t.issuer)))
    return { noop: true, sponsor: S };
  // PERSISTENT-PATH RULE: the user's permanent deposit address is never S-created or S-gifted (unlike a burner it is
  // never burned, so a startingBalance gift + sponsored base reserve would lock forever). Require it to be self-funded
  // first; S sponsors ONLY the revoke-recoverable trustline reserve on it.
  // The client's `persistent` flag may only SUPPRESS the S-create/gift on a permanent address (a burner needs the
  // create; an enable forbids it). It must NOT be trusted to opt OUT of the gate/sweep — a caller could POST
  // persistent:false on an existing G to lock an UNTRACKED, un-reclaimable S-reserve. So derive the gated+tracked
  // decision from STATE: any trustline on an account we did NOT just create is treated as persistent regardless of the flag.
  if (r.persistent && !exists) throw new Error('fund your Stellar address with ~1.5 XLM first, then enable');
  const treatAsPersistent = exists && tls.length > 0;                 // sponsoring a trustline on a pre-existing account
  if (treatAsPersistent) buffer = '0';                               // (no gift on an existing account anyway — createAccount is skipped)
  // ANTI-GRIEF GATE — per-IP window + outstanding cap target the persistent path only (its lock is unbounded); burner
  // bootstraps (fresh accounts) are high-frequency + self-reclaim on burn, so throttling them would break swap/bridge/lend.
  if (treatAsPersistent) {
    ipGate(ctx && ctx.ip);
    if (outstandingGrants() >= MAX_OUTSTANDING) throw new Error('sponsor capacity reached — try again shortly');
  }
  // The S-solvency floor is UNIVERSAL: S can never be pushed below SPONSOR_SAFETY_XLM by any caller (griefer or honest
  // swarm), burners or persistent alike. Converts a would-be opaque on-chain min-balance failure into a clean "at capacity".
  const grantReserves = (exists ? 0 : 2) * 0.5 + tls.length * 0.5;    // new-account base (2 entries) if created + 0.5 per trustline
  const giftXlm = exists ? 0 : Number(buffer);
  if (availableXlm(sAcct) - grantReserves - giftXlm - 0.01 < SPONSOR_SAFETY_XLM)   // -0.01 XLM: over-estimate the spend by the tx fee so the software floor never under-shoots
    throw new Error('sponsor temporarily at capacity — try again shortly');

  let tb = new sdk.TransactionBuilder(sAcct, { fee: '3000', networkPassphrase: sdk.Networks.PUBLIC })
    .addOperation(sdk.Operation.beginSponsoringFutureReserves({ sponsoredId: B }));
  if (!exists) tb = tb.addOperation(sdk.Operation.createAccount({ destination: B, startingBalance: buffer }));
  for (const t of tls) tb = tb.addOperation(sdk.Operation.changeTrust({ asset: new sdk.Asset(t.code, t.issuer), source: B }));
  const tx = tb.addOperation(sdk.Operation.endSponsoringFutureReserves({ source: B })).setTimeout(300).build();
  const xdr = await signWithCli(tx.toXDR());
  // Track persistent grants so the sweep can reclaim the 0.5 XLM once the owner self-funds (burners are NOT tracked —
  // they self-reclaim on close-merge, and the sweep must never touch them).
  if (treatAsPersistent) await withGrantsLock(() => { const g = loadGrants(); for (const t of tls) g.push({ account: B, code: t.code, issuer: t.issuer, granted_at: Date.now(), recovered: false }); saveGrants(g); });
  return { xdr, sponsor: S, created: !exists };
}

// Lazy, unattended reserve recovery. Once a sponsored persistent-trustline owner holds >= 0.5 XLM available, S revokes
// its sponsorship of that trustline: the 0.5 XLM reserve transfers to the owner (its rightful place) and returns to S's
// spendable balance. revokeTrustlineSponsorship is S-signed only (S must be op.source); the owner never signs and need
// not be online. Pre-checked against the live balance so it can never bounce LOW_RESERVE and waste gas. Touches ONLY
// tracked persistent grants — never a burner (those self-reclaim on close-merge). Atomic: on any failure nothing moves.
let _sweeping = false;                                                 // never let two sweeps overlap (setInterval doesn't await)
async function revokeSweep() {
  if (REVOKE_MODE !== 'sweep' || _sweeping) return;
  _sweeping = true;
  try {
    const pending = loadGrants().filter((g) => !g.recovered);          // work off a snapshot; merge results back under the lock
    if (!pending.length) return;
    const sdk = getSDK(); const server = new sdk.Horizon.Server(HORIZON); const S = await sponsorAddr();
    const done = new Set();                                            // grantKeys to flip recovered=true
    for (const g of pending) {
      const acc = await server.loadAccount(g.account).catch(() => null);
      if (!acc) continue;                                              // owner not loadable now — retry next sweep
      const line = (acc.balances || []).find((b) => b.asset_code === g.code && b.asset_issuer === g.issuer);
      if (!line) { done.add(grantKey(g)); continue; }                  // trustline removed — nothing to recover
      if (!line.sponsor || line.sponsor !== S) { done.add(grantKey(g)); continue; } // no longer S-sponsored
      if (availableXlm(acc) < 0.55) continue;                          // owner can't absorb the 0.5 reserve yet — wait
      try {
        const sAcct = await server.loadAccount(S);
        const tx = new sdk.TransactionBuilder(sAcct, { fee: '3000', networkPassphrase: sdk.Networks.PUBLIC })
          .addOperation(sdk.Operation.revokeTrustlineSponsorship({ account: g.account, asset: new sdk.Asset(g.code, g.issuer) }))
          .setTimeout(120).build();
        const signed = await signWithCli(tx.toXDR());
        await server.submitTransaction(sdk.TransactionBuilder.fromXDR(signed, sdk.Networks.PUBLIC));
        done.add(grantKey(g));
        console.log(`[revokeSweep] reclaimed ${g.code} trustline reserve from ${g.account.slice(0, 6)}…`);
      } catch (e) { /* transient (fee/ledger/bad_seq) — leave un-recovered for the next sweep */ }
    }
    // merge-back under the lock: re-read fresh grants (a sponsor() may have appended during the sweep) and only flip
    // the ones we actually recovered — never a wholesale overwrite that could drop a new grant.
    if (done.size) await withGrantsLock(() => { const cur = loadGrants(); for (const x of cur) if (done.has(grantKey(x))) x.recovered = true; saveGrants(cur); });
  } finally { _sweeping = false; }
}

// THE shielded payment: forward the proof to the contract's `transact`. The contract verifies the
// proof, root, and nullifiers — the relayer only pays gas and submits; it cannot redirect funds
// (the recipient is bound into the proof via extDataHash).
async function relay(r) {
  const vault = pickVault(r.contract);
  if (!isVault(vault)) throw new Error('bad vault');
  for (const k of ['proofA', 'proofB', 'proofC', 'root', 'extData', 'nf0', 'nf1', 'out0', 'out1', 'enc0', 'enc1']) {
    if (!isHex(r[k] || '')) throw new Error('bad/empty field: ' + k);
  }
  if (!isG(r.recipient)) throw new Error('bad recipient');
  if (!isAmt(r.publicAmount)) throw new Error('bad publicAmount');
  const args = ['contract', 'invoke', '--id', vault, '--source', SOURCE, '--network', NETWORK, '--fee', RELAY_FEE, '--send=yes',
    '--', 'transact',
    '--proof_a', r.proofA, '--proof_b', r.proofB, '--proof_c', r.proofC,
    '--root', r.root, '--public_amount', String(r.publicAmount), '--ext_data', r.extData,
    '--nf0', r.nf0, '--nf1', r.nf1, '--out0', r.out0, '--out1', r.out1,
    '--recipient', r.recipient, '--enc0', r.enc0, '--enc1', r.enc1];
  // Retry ONLY submission timeouts (congestion/RPC lag). A resubmit is idempotent on-chain: the transact's nullifiers
  // are already consumed if a prior attempt landed, so a duplicate is rejected — never a double-spend or double-pay.
  let lastErr;
  for (let attempt = 1; attempt <= RELAY_TRIES; attempt++) {
    try { return await runStellar(args); }
    catch (e) {
      lastErr = e;
      if (!/timeout|timed ?out/i.test(String(e.message || ''))) throw e;
      console.error(`[relay] submission timeout — retry ${attempt}/${RELAY_TRIES}`);
      await new Promise((res) => setTimeout(res, 2500));
    }
  }
  throw lastErr;
}

// Restrict to the app origin so a random page the operator visits can't drive the relayer from a
// browser (set ALLOW_ORIGIN for a hosted app). Non-browser callers ignore CORS, but valid `transact`
// proofs require the vault's note secrets, so an outsider can't make the relayer submit a real tx.
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || 'http://localhost:8791';
const CORS = {
  'Access-Control-Allow-Origin': ALLOW_ORIGIN,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (req.method !== 'POST') { res.writeHead(404, CORS); return res.end('POST /relay'); }
  // deposits are SELF-FUNDED in the browser (signed by the user's own key) — never via the relayer
  if (req.url.startsWith('/deposit')) { res.writeHead(405, CORS); return res.end('deposits are self-funded in-browser'); }
  const isSponsor = req.url.startsWith('/sponsor');
  if (!isSponsor && !req.url.startsWith('/relay')) { res.writeHead(404, CORS); return res.end('POST /relay or /sponsor'); }
  // Enforce Origin SERVER-SIDE for /sponsor (the CORS response header alone is advisory — non-browser callers ignore
  // it). Defense-in-depth only; the real fund-safety bound is the solvency floor + outstanding cap inside sponsor().
  if (isSponsor) { const o = req.headers.origin; if (o && o !== ALLOW_ORIGIN) { res.writeHead(403, CORS); return res.end('forbidden origin'); } }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    try {
      let out;
      if (isSponsor) {
        const ip = (req.socket && req.socket.remoteAddress) || '?';    // trust the socket peer, not a spoofable X-Forwarded-For (local relayer, no trusted proxy)
        out = await sponsor(JSON.parse(body), { ip, origin: req.headers.origin });
      } else out = await relay(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json', ...CORS });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}).listen(PORT, () => {
  console.log(`Veil relayer on :${PORT} (signs via CLI identity '${SOURCE}' on '${NETWORK}', vault ${CID.slice(0, 8)}…)`);
  if (REVOKE_MODE === 'sweep') { revokeSweep().catch(() => {}); setInterval(() => revokeSweep().catch(() => {}), REVOKE_EVERY_MS); }
});
