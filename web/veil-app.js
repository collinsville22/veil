import { makePoseidon2, buildTransferDyn, deriveIdentity, deriveStellarSeed, deriveEphemeralSeed, akOf, cmOf } from './veil-browser.js';
import { unlockSeed, registerPasskey } from './passkey.js';
import { makeNoteCrypto } from './veil-crypto-core.mjs';
// Self-hosted, version-pinned bundle (no external CDN — see web/vendor/veil-vendor.js).
import { x25519, sha256, keccak_256, gcm, randomBytes, entropyToMnemonic, mnemonicToEntropy, validateMnemonic, wordlist, qrcode } from './vendor/veil-vendor.js';

// ---- live config (reads the real chain). Backend URLs come from window.VEIL_CFG (web/config.js),
// which auto-selects localhost for dev and your hosted backend in production; localhost is the fallback. ----
const _VC = (typeof window !== 'undefined' && window.VEIL_CFG) || {};
const CFG = {
  rpc: _VC.rpc || 'https://mainnet.sorobanrpc.com',
  horizon: _VC.horizon || 'https://horizon.stellar.org',
  relayer: _VC.relayer || 'http://localhost:8790',  // gasless private SENDS only (allowlists both vaults)
  asset: 'XLM',                       // active asset (defaults to XLM — existing wallet unchanged)
  assets: {
    XLM:  { key: 'XLM',  label: 'XLM',  native: true,  contract: 'CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2', indexer: _VC.indexerXLM || 'http://localhost:8792' },
    USDC: { key: 'USDC', label: 'USDC', native: false, contract: 'CANNERRPWTOQCGSLQKNP7RKQGK7ILFKFVKTNZ4HFOKUCKTET5HCXX2HS', indexer: _VC.indexerUSDC || 'http://localhost:8793', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
  },
};
const A = () => CFG.assets[CFG.asset]; // active asset descriptor
const FR = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toast = (m, ms = 2000) => { const t = $('#toast'); t.textContent = m; t.classList.toggle('tag', String(m).length <= 20); t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms); };
const SCALE = 10_000_000n; // stroops per XLM (native token has 7 decimals)
// display-only (never re-parsed): grouped thousands, 2dp — 4dp when the amount is under 1
const fmt = (n) => { let v = BigInt(n); const neg = v < 0n; if (neg) v = -v; const w = v / SCALE; const fs = (v % SCALE).toString().padStart(7, '0'); return (neg ? '-' : '') + w.toLocaleString('en-US') + '.' + (w === 0n && v > 0n ? fs.slice(0, 4) : fs.slice(0, 2)); };
const fmtCompact = (n) => { const x = Number(BigInt(n)) / 1e7; if (!isFinite(x)) return fmt(n); if (x >= 1e6) return (x / 1e6).toFixed(2) + 'M'; if (x >= 1e4) return (x / 1e3).toFixed(1) + 'K'; return fmt(n); }; // big meta values: 14.54M / 532.1K
const CHAIN_NAMES = { sol: 'Solana', eth: 'Ethereum', base: 'Base', arb: 'Arbitrum', bsc: 'BNB Chain', pol: 'Polygon', op: 'Optimism', ton: 'TON', near: 'NEAR', btc: 'Bitcoin', sui: 'Sui', zec: 'Zcash', xrp: 'XRP Ledger', doge: 'Dogecoin', tron: 'Tron', gnosis: 'Gnosis', avax: 'Avalanche', bera: 'Berachain', stellar: 'Stellar' };
const chainName = (c) => CHAIN_NAMES[String(c || '').toLowerCase()] || String(c || '').replace(/^./, (x) => x.toUpperCase());
const humanETA = (s) => { const t = Number(s); if (!isFinite(t) || t <= 0) return 'Usually under 5 min'; return t < 90 ? '~1 min' : '~' + Math.round(t / 60) + ' min'; };
const hex32 = (x) => BigInt(x).toString(16).padStart(64, '0');
const toHex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const randBig = () => BigInt('0x' + toHex(randomBytes(31)));
// parse a decimal XLM string to stroops via integer math (no float rounding)
function xlmToStroops(s) { const [w, f = ''] = String(s).trim().split('.'); const frac = (f + '0000000').slice(0, 7); return BigInt((w || '0') + frac); }
let H, nc, wallet = null, proving = false, _gPoll = null, lastShieldedBal = 0n, state = { leaves: {}, notes: [], spent: new Set() };

// ---- veil1 shielded address: ak(32) || encPk(32) || sha256('veil-addr-v1'||ak||encPk)[0:4], base32 ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // RFC4648
const ADDR_TAG = new TextEncoder().encode('veil-addr-v1');
const _unhex = (h) => Uint8Array.from((h || '').replace(/^0x/, '').match(/../g).map((x) => parseInt(x, 16)));
const _concat = (...a) => { const t = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { t.set(x, o); o += x.length; } return t; };
function _b32encode(bytes) { let bits = 0, val = 0, out = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(val << (5 - bits)) & 31]; return out; }
function _b32decode(str) { let bits = 0, val = 0; const out = []; for (const c of str.toUpperCase()) { const i = B32.indexOf(c); if (i < 0) throw new Error('bad base32 char'); val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; } } return new Uint8Array(out); }
function encodeAddr(akHex, encPkHex) {
  const ak = _unhex(hex32(BigInt('0x' + akHex))); // normalize to exactly 32 bytes
  const pk = _unhex(encPkHex.padStart(64, '0'));
  const sum = sha256(_concat(ADDR_TAG, ak, pk)).slice(0, 4);
  return 'veil1' + _b32encode(_concat(ak, pk, sum));
}
// Returns { akHex, encPkHex } or throws. Legacy bare-64-hex / 'veil:'-prefixed -> encPkHex:null.
function parseAddr(addr) {
  const s = (addr || '').trim();
  if (/^veil1/i.test(s)) {
    const bytes = _b32decode(s.slice(5));
    if (bytes.length !== 68) throw new Error('wrong address length');
    const ak = bytes.slice(0, 32), pk = bytes.slice(32, 64), sum = bytes.slice(64, 68);
    const want = sha256(_concat(ADDR_TAG, ak, pk)).slice(0, 4);
    if (!sum.every((b, i) => b === want[i])) throw new Error('bad address checksum');
    return { akHex: toHex(ak), encPkHex: toHex(pk) };
  }
  const raw = s.replace(/^veil:/i, '');
  if (/^[0-9a-f]{64}$/i.test(raw)) return { akHex: raw.toLowerCase(), encPkHex: null };
  throw new Error('unrecognized address');
}

function go(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 's-' + name));
  { const scr = document.getElementById('s-' + name); if (scr) { if (scr.dataset.risen) scr.classList.add('norise'); else scr.dataset.risen = '1'; } } // entrance stagger plays once per screen — revisits render instantly
  // send/receive/cash-out live under Home; keep Home lit on those sub-screens (nav = Home · Swap · Ledger)
  const navOn = ({ send: 'home', receive: 'home', sendpub: 'home', unshield: 'home', account: 'home', swap: 'exchange', onramp: 'exchange' })[name] || name; // earn/borrow/bridge are their own footer tabs now (swap/onramp stay under the exchange hub)
  document.querySelectorAll('.nav button').forEach((b) => b.classList.toggle('on', b.dataset.go === navOn));
  $('#nav').classList.toggle('hide', !wallet);
  $('#acctBtn') && $('#acctBtn').classList.toggle('hide', !wallet); $('#lockBtn') && $('#lockBtn').classList.toggle('hide', !wallet); // topbar controls are meaningless while locked
  if (wallet && name === 'send') initSendScreen();
  if (wallet && name === 'receive') startGPoll(); else stopGPoll();
  if (wallet && name === 'account') renderAccount();
  if (wallet && name === 'sendpub') refreshPubBal();
  if (wallet && name === 'swap') initSwapScreen();
  if (wallet && name === 'onramp') initOnrampScreen();
  if (wallet && name === 'earn') initEarnScreen();
  if (wallet && name === 'borrow') initBorrowScreen();
  if (wallet && name === 'bridge') initBridgeScreen();
}

// ---- account / wallet details ----
const nameKey = () => 'veil_name_' + wallet.ak;
const walletName = () => (localStorage.getItem(nameKey()) || '').trim() || ('Wallet · ' + wallet.addr.slice(-6));
function setHomeName() { const el = $('#homeName'); if (el && wallet) el.textContent = walletName(); }
function applyAssetLabels() {
  document.querySelectorAll('.js-asset').forEach((el) => (el.textContent = A().label));
  document.querySelectorAll('#assetSw button').forEach((b) => b.classList.toggle('on', b.dataset.asset === CFG.asset));
}
async function switchAsset(key) {
  if (!wallet || proving || !CFG.assets[key] || key === CFG.asset) return;
  CFG.asset = key;
  applyAssetLabels();
  state = { leaves: {}, notes: [], spent: new Set() }; lastShieldedBal = 0n;
  $('#bal').innerHTML = '0<span class="dec">.00</span>';
  toast(A().label + ' selected');
  await refresh();
  if ($('#s-receive').classList.contains('active')) { stopGPoll(); startGPoll(); }
  if ($('#s-earn').classList.contains('active')) initEarnScreen();
  if ($('#s-borrow').classList.contains('active')) initBorrowScreen();
  if ($('#s-swap').classList.contains('active')) initSwapScreen();
  if ($('#s-onramp').classList.contains('active')) initOnrampScreen();
}
async function renderAccount() {
  $('#acctName').value = localStorage.getItem(nameKey()) || '';
  $('#acctName').placeholder = 'Wallet · ' + wallet.addr.slice(-6);
  $('#acctVeil').textContent = wallet.addr;
  $('#acctG').textContent = wallet.g;
  $('#acctShielded').textContent = fmt(lastShieldedBal);
  $('#acctShielded').classList.remove('shown');
  // reset the secret-key + recovery-phrase reveals each time the screen opens (re-arms the press-and-hold)
  const resetReveal = (fieldId, warnId, btnId, label) => { const f = $('#' + fieldId), w = $('#' + warnId), b = $('#' + btnId); if (f) { f.style.display = 'none'; f.textContent = ''; f.classList.remove('reveal-veil', 'shown'); } if (w) w.style.display = 'none'; if (b) { delete b.dataset.revealed; b.textContent = label; } };
  resetReveal('skField', 'skWarn', 'revealSkBtn', 'Hold to reveal secret key');
  resetReveal('phraseField', 'phraseWarn', 'revealPhraseBtn', 'Hold to reveal recovery phrase');
  $('#acctPublic').textContent = '… XLM';
  try { const s = await accountStatus(); $('#acctPublic').textContent = (s.funded ? fmt(s.native) : '0.00') + (' ' + A().label); } catch (e) {}
}
async function switchWallet() { wallet = null; stopGPoll(); await login(); } // login() shows the passkey picker

async function init() { if (H) return; const P = await (await fetch('./params.json')).json(); H = makePoseidon2(P).hash; nc = makeNoteCrypto({ x25519, sha256, gcm, randomBytes }); }

// ---- recovery phrase (BIP-39): the SAME master seed, written as 24 words ----
const seedToPhrase = (seedHex) => entropyToMnemonic(_unhex(seedHex), wordlist);
function phraseToSeed(phrase) {
  const p = (phrase || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!validateMnemonic(p, wordlist)) throw new Error('Invalid recovery phrase');
  return toHex(mnemonicToEntropy(p, wordlist));
}

// Derive the FULL wallet from a 32-byte seedHex (identical whether the seed came from the
// passkey PRF or a restored recovery phrase). seedHex kept in memory only (never persisted)
// so the recovery phrase can be re-shown; all keys are deterministic from it.
async function buildWallet(seedHex) {
  const id = await deriveIdentity(H, seedHex);
  const ek = nc.deriveEncKeys(seedHex);
  const sdk = window.StellarSdk;
  const stSeed = await deriveStellarSeed(seedHex, 0);
  const kp = sdk.Keypair.fromRawEd25519Seed((typeof Buffer !== 'undefined') ? Buffer.from(stSeed) : stSeed);
  const fullAddr = encodeAddr(id.ak, ek.encPkHex);
  wallet = {
    _seed: seedHex,
    ask: BigInt('0x' + id.ask), ak: id.ak, akBig: BigInt('0x' + id.ak), nk: BigInt('0x' + id.nk),
    encSk: ek.encSk, encPkHex: ek.encPkHex,
    kp, g: kp.publicKey(),
    addr: fullAddr, addrShort: 'veil1…' + fullAddr.slice(-8),
  };
  $('#addrShort').textContent = wallet.addrShort;
  $('#addrFull').textContent = wallet.addr;
  setHomeName(); applyAssetLabels();
  $('#gAddr') && ($('#gAddr').textContent = wallet.g);
  try { const q = qrcode(0, 'M'); q.addData(wallet.addr); q.make(); const el = $('#qr'); el.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0 }); el.firstChild.style.width = '100%'; el.firstChild.style.height = '100%'; } catch (e) {}
  try { const gq = qrcode(0, 'M'); gq.addData(wallet.g); gq.make(); const ge = $('#gQr'); if (ge) { ge.innerHTML = gq.createSvgTag({ cellSize: 3, margin: 0 }); ge.firstChild.style.width = '100%'; ge.firstChild.style.height = '100%'; } } catch (e) {}
  go('home'); toast('Unlocked'); await refresh();
}

async function login() {
  try {
    toast('Choose your passkey'); await init();
    // No forced credId: let the OS show the passkey picker so you can select the SAME
    // passkey you shielded with (each passkey is a distinct, isolated wallet).
    const seedHex = await unlockSeed();
    await buildWallet(seedHex);
  } catch (e) { toast(/PRF/.test(e.message) ? 'Passkey needs PRF support' : 'Unlock cancelled'); }
}

// Restore a wallet from its 24-word recovery phrase — no passkey needed; rebuilds the SAME wallet.
async function restore() {
  try {
    await init();
    let seedHex; try { seedHex = phraseToSeed($('#restorePhrase').value); } catch (e) { return toast('Invalid recovery phrase'); }
    toast('Restoring wallet…');
    await buildWallet(seedHex);
  } catch (e) { toast('Restore failed: ' + (e.message || '').slice(0, 40)); }
}

// ---- account create / switch: one passkey == one wallet (seed -> shielded + G) ----
function credList() { return JSON.parse(localStorage.getItem('veil_creds') || '[]'); }
function seedCredList(id) { const c = credList(); if (!c.some((x) => x.id === id)) { c.push({ id }); localStorage.setItem('veil_creds', JSON.stringify(c)); } }
async function newWallet() {
  try {
    await init(); toast('Create a new passkey');
    // distinguishable name in the OS/Google passkey picker (existing ones stay 'veil')
    const label = 'Veil wallet ' + (credList().length + 1);
    const r = await registerPasskey(label);
    localStorage.setItem('veil_cred', r.credId); seedCredList(r.credId);
    wallet = null; await login();
  } catch (e) { toast('Cancelled'); }
}

// ---- durable local cache (M1): keep my note secrets + spent set so balance survives event aging ----
// Keyed by VAULT CONTRACT (not just asset) so switching/redeploying a vault never shows another
// vault's stale notes — each pool's notes live under its own key and re-sync from that pool.
const noteKey = () => 'veil_notes_' + wallet.ak + '_' + A().contract;
const spentKey = () => 'veil_spent_' + wallet.ak + '_' + A().contract;
function loadNotes() { try { return JSON.parse(localStorage.getItem(noteKey()) || '[]'); } catch { return []; } }
function saveNotes(map) { localStorage.setItem(noteKey(), JSON.stringify([...map.values()].map((n) => ({ index: n.index, amount: n.amount.toString(), blinding: n.blinding.toString(), label: (n.label || 0n).toString() })))); }
function loadSpent() { try { return JSON.parse(localStorage.getItem(spentKey()) || '[]'); } catch { return []; } }
function saveSpent(set) { localStorage.setItem(spentKey(), JSON.stringify([...set])); }

// ---- REAL sync: read the chain, discover my notes, compute real balance ----
let lastSync = {};
async function refresh() {
  if (!wallet) return;
  $('#bal').innerHTML = '<span class="dim">···</span>';
  try {
    const { leaves, mine, spent, seen, decoded, pages, err } = await syncChain();
    lastSync = { seen, decoded, mine: mine.length, pages, err };
    state = { leaves, notes: mine, spent };
    const unspent = mine.filter((n) => !spent.has(nullifierHex(n.index)));
    const bal = unspent.reduce((s, n) => s + n.amount, 0n);
    lastShieldedBal = bal;
    renderBalance(bal);
    renderLedger(mine, spent);
    if (mine.length === 0 && err) console.log('[veil] sync', { seen, decoded, err }); // debug detail belongs in the console, not a toast
  } catch (e) { $('#bal').innerHTML = '0<span class="dec">.00</span>'; renderLedger([], new Set()); console.log('[veil] sync error', e); $('#activity') && ($('#activity').innerHTML = `<div class="errow"><b>Couldn't sync your balance</b><small>${esc(e.message || 'network error')}</small></div>`); }
}
function nullifierHex(index) { return H([3n, wallet.nk, BigInt(index)]).toString(16).padStart(64, '0'); }
// Poll the indexer until the shielded balance grows past `prev` — a fresh deposit note lags the indexer's ~10s chain poll,
// so a single refresh() right after the tx usually misses it. Returns true once it appears (or false after the window).
async function refreshUntilGrows(prev, tries, delayMs) {
  for (let i = 0; i < tries; i++) { await refresh(); if (lastShieldedBal > prev) return true; if (i < tries - 1) await sleep(delayMs); }
  return false;
}

async function syncChain() {
  // Prefer the durable indexer (survives the RPC's ~7-day event-retention cliff). It serves only
  // public data (commitments + ciphertexts + nullifiers); we still trial-decrypt locally below.
  if (A().indexer) {
    try { return await syncFromIndexer(); } catch (e) { console.log('[veil] indexer unavailable, falling back to RPC:', e.message); }
  }
  return syncFromRpc();
}

async function syncFromIndexer() {
  const r = await fetch(A().indexer + '/events', { signal: AbortSignal.timeout?.(8000) }).then((x) => x.json());
  const leaves = {}, spent = new Set(); const mineMap = new Map();
  for (const n of loadNotes()) mineMap.set(n.index, { index: n.index, amount: BigInt(n.amount), blinding: BigInt(n.blinding), label: BigInt(n.label || '0') });
  for (const s of (r.spent || [])) spent.add(s);
  let decoded = 0;
  for (const n of (r.notes || [])) {
    leaves[n.index] = BigInt('0x' + n.cm);
    if (n.enc && !mineMap.has(n.index)) { const note = nc.decryptNote(n.enc, wallet.encSk); if (note) { decoded++; mineMap.set(n.index, { index: n.index, ...note }); } }
  }
  const mine = [...mineMap.values()];
  saveNotes(mineMap); saveSpent(spent);
  return { leaves, mine, spent, seen: (r.notes || []).length, decoded, pages: 1, err: null, src: 'indexer' };
}

async function syncFromRpc() {
  const sdk = window.StellarSdk; const server = new sdk.rpc.Server(CFG.rpc);
  const filters = [{ type: 'contract', contractIds: [A().contract] }];
  let floor = 1, latest = 0;
  try { await server.getEvents({ startLedger: 1, filters, limit: 1 }); }
  catch (e) { const m = /ledger range:\s*(\d+)\s*-\s*(\d+)/.exec(e.message || ''); if (m) { floor = +m[1]; latest = +m[2]; } }
  // PAGINATE BY LEDGER CHUNKS — version-independent. The CDN SDK (v13) getEvents response
  // has NO top-level `cursor`, so cursor-based paging silently stops after page 0. We instead
  // step startLedger across the retention window; chunks overlap (each call scans forward a
  // large span) and de-dup naturally by leaf index. Bounded to ~16 calls by the retention window.
  const leaves = {}, spent = new Set(); let decoded = 0, pages = 0, err = null;
  const mineMap = new Map();
  for (const n of loadNotes()) mineMap.set(n.index, { index: n.index, amount: BigInt(n.amount), blinding: BigInt(n.blinding), label: BigInt(n.label || '0') });
  for (const s of loadSpent()) spent.add(s);
  const CHUNK = 8000;
  const end = latest || floor;
  for (let s = floor, i = 0; s <= end && i < 60; s += CHUNK, i++) {
    let res;
    try { res = await server.getEvents({ startLedger: s, filters, limit: 200 }); pages++; }
    catch (e) { err = (e.message || 'getEvents failed').slice(0, 60); break; }
    for (const ev of res.events || []) {
      const topic = (ev.topic || []).map(sdk.scValToNative);
      if (topic[0] === 'note') {
        const idx = topic[1], v = sdk.scValToNative(ev.value);
        const cm = Array.isArray(v) ? v[0] : v; const enc = Array.isArray(v) && v[1] ? toHex(v[1]) : null;
        leaves[idx] = BigInt('0x' + toHex(cm));
        if (enc && !mineMap.has(idx)) { const note = nc.decryptNote(enc, wallet.encSk); if (note) { decoded++; mineMap.set(idx, { index: idx, ...note }); } }
      } else if (topic[0] === 'transact') { const v = sdk.scValToNative(ev.value); spent.add(toHex(v[0])); spent.add(toHex(v[1])); }
    }
  }
  const mine = [...mineMap.values()];
  saveNotes(mineMap); saveSpent(spent); // persist for durability past event retention
  return { leaves, mine, spent, seen: Object.keys(leaves).length, decoded, pages, err };
}

function renderBalance(bal) {
  const whole = (bal / SCALE).toString(); const dec = (bal % SCALE).toString().padStart(7, '0').slice(0, 2);
  const el = $('#bal'); el.innerHTML = `${BigInt(whole).toLocaleString('en-US')}<span class="dec">.${dec}</span>`; el.classList.add('shown');
  const ba = el.closest('.bal-amount'); if (ba) ba.style.fontSize = whole.length > 9 ? '44px' : whole.length > 6 ? '62px' : ''; // hero digits shrink to fit instead of clipping
}
function renderLedger(mine, spent) {
  const rows = mine.slice().sort((a, b) => b.index - a.index).map((n) => {
    const isSpent = spent.has(nullifierHex(n.index));
    return act(String(n.index).padStart(2, '0'), isSpent ? 'out' : 'in', isSpent ? 'Spent · private' : 'Received · private', 'note #' + n.index, (isSpent ? '−' : '+') + fmt(n.amount));
  });
  const empty = `<div class="empty"><b>Nothing here yet</b><small>Shield ${A().label} to start your private balance.</small></div>`;
  $('#activity') && ($('#activity').innerHTML = rows.length ? rows.slice(0, 4).join('') : empty); // Home shows the 4 latest — View all opens the Ledger tab
  $('#ledgerList') && ($('#ledgerList').innerHTML = rows.length ? rows.join('') : empty);
}
const act = (seq, dir, t, sub, amt) => `<div class="item"><span class="seq">${seq}</span><div class="m"><b>${t}</b><small>${sub}</small></div><span class="amt ${dir} serif num">${amt}</span></div>`;

// ---- SEND: private transfer. enc0/enc1 bound into extData (keccak) so a relayer can't strip them ----
// inline field validation — the message lives under the field, not in a vanishing toast
function fieldErr(input, msg) {
  if (!input) return;
  let e = input.parentElement.querySelector('.field-err');
  if (!msg) { if (e) e.remove(); input.style.borderBottomColor = ''; return; }
  if (!e) { e = document.createElement('small'); e.className = 'field-err'; input.after(e); }
  e.textContent = msg; input.style.borderBottomColor = 'var(--bad)'; input.focus();
  input.addEventListener('input', function once() { fieldErr(input, null); input.removeEventListener('input', once); });
}
// modal input sheet (replaces window.prompt/confirm — same bottom-sheet anatomy as the pickers)
function promptSheet({ title, label, placeholder = '', hint = '', button = 'Confirm', value = '' }) {
  return new Promise((resolve) => {
    const old = document.getElementById('vSheet'); if (old) old.remove();
    const w = document.createElement('div'); w.className = 'picker'; w.id = 'vSheet';
    w.innerHTML = `<div class="picker-card"><div class="picker-head"><span>${esc(title)}</span><button class="picker-x" aria-label="Close">✕</button></div><div class="field"><label>${esc(label)}</label><input class="input" id="vSheetIn" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${esc(placeholder)}" value="${esc(value)}" /></div>${hint ? `<p class="note">${esc(hint)}</p>` : ''}<button class="btn" id="vSheetGo" style="margin-top:14px">${esc(button)}</button></div>`;
    document.querySelector('.app').appendChild(w);
    const done = (v) => { w.remove(); resolve(v); };
    w.onclick = (e) => { if (e.target === w) done(null); };
    w.querySelector('.picker-x').onclick = () => done(null);
    w.querySelector('#vSheetGo').onclick = () => done(w.querySelector('#vSheetIn').value.trim());
    const inp = w.querySelector('#vSheetIn'); inp.focus();
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value.trim()); else if (e.key === 'Escape') done(null); e.stopPropagation(); };
  });
}
// pre-proof confirm sheet — the "you send / they receive / fee" moment before anything irreversible. rows = [[label, value], …]
function confirmSheet({ title, rows, button = 'Confirm', note = '' }) {
  return new Promise((resolve) => {
    const old = document.getElementById('vSheet'); if (old) old.remove();
    const w = document.createElement('div'); w.className = 'picker'; w.id = 'vSheet';
    const body = rows.map(([k, v]) => `<div class="drow"><span class="dk">${esc(k)}</span><span class="dv mono">${esc(v)}</span></div>`).join('');
    w.innerHTML = `<div class="picker-card"><div class="picker-head"><span>${esc(title)}</span><button class="picker-x" aria-label="Close">✕</button></div><div class="swapdetails" style="margin-top:12px">${body}</div>${note ? `<p class="note" style="margin-top:12px">${esc(note)}</p>` : ''}<button class="btn" id="vSheetGo" style="margin-top:16px">${esc(button)}</button></div>`;
    document.querySelector('.app').appendChild(w);
    const done = (v) => { w.remove(); resolve(v); };
    w.onclick = (e) => { if (e.target === w) done(false); };
    w.querySelector('.picker-x').onclick = () => done(false);
    const go = w.querySelector('#vSheetGo'); go.onclick = () => done(true); go.focus();
    w.onkeydown = (e) => { if (e.key === 'Escape') done(false); e.stopPropagation(); };
  });
}
// open the proof overlay with per-flow labels (fixes the hardcoded 'Pay to the bearer'/'Sum of' leaking into swaps/loans/bridges)
function ovOpen({ title, toK = 'To', amtK = 'Amount', doneH = 'Done' }) {
  const ov = $('#overlay');
  $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide'); $('#ovErr') && $('#ovErr').classList.add('hide'); $('.ov-bar') && $('.ov-bar').classList.remove('hide');
  $('.ov-title') && ($('.ov-title').textContent = title);
  $('#ovToK') && ($('#ovToK').textContent = toK); $('#ovAmtK') && ($('#ovAmtK').textContent = amtK); $('#ovDoneH') && ($('#ovDoneH').textContent = doneH);
  ov.classList.add('show'); return ov;
}
// a flow failed mid-proof: show the full message with a working Close (no auto-hide, no truncation, no '✗' glyph)
function ovFail(message) {
  const err = $('#ovErr'); $('.ov-bar') && $('.ov-bar').classList.add('hide'); $('#ovStatus') && ($('#ovStatus').textContent = '');
  if (err) { err.classList.remove('hide'); err.innerHTML = `<div class="errow"><b>That didn't go through</b><small>${esc(String(message || 'Something went wrong'))}</small><div class="erracts"><button class="btn sm ghost" id="ovErrClose">Close</button></div></div>`; const c = err.querySelector('#ovErrClose'); if (c) { c.onclick = () => $('#overlay').classList.remove('show'); c.focus(); } }
  else $('#overlay').classList.remove('show');
  proving = false;
}
// terminal success on the crest-stamp overlay (used by flows that previously only toasted)
function ovDone(heading, html) { const ov = ovOpen({ title: '' }); $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide'); $('#ovDoneH') && ($('#ovDoneH').textContent = heading); $('#ovDoneMsg') && ($('#ovDoneMsg').innerHTML = html); const c = $('#ovClose'); if (c) c.focus(); return ov; }
// Send screen context: spendable balance + MAX (top-2 notes minus the relayer fee — one join-split spends at most 2 notes)
function initSendScreen() {
  const u = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = u.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  const max = top2 > RELAYER_FEE ? top2 - RELAYER_FEE : 0n;
  $('#sendBal') && ($('#sendBal').textContent = fmt(lastShieldedBal) + ' ' + A().label);
  const mx = $('#sendMax'); if (mx) mx.onclick = () => { const el = $('#sendAmount'); el.value = stroopsToAmt(max); fieldErr(el, null); };
}
async function send() {
  if (proving) return;
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  if (unspent.length === 0) { go('home'); toast('No funds — shield first'); return; }
  const amtXlm = ($('#sendAmount').value.trim() || '0');
  const amt = xlmToStroops(amtXlm);
  const to = $('#sendTo').value.trim();
  fieldErr($('#sendAmount'), null); fieldErr($('#sendTo'), null);
  if (!(amt > 0n)) return fieldErr($('#sendAmount'), 'Enter an amount');
  if (!to) return fieldErr($('#sendTo'), 'Enter a recipient address');
  try { parseAddr(to); } catch (e) { return fieldErr($('#sendTo'), 'Not a valid Veil address'); }
  // Non-native fee leg unshields the fee in the vault's asset to the relayer, which needs a trustline
  // for it — otherwise the whole send reverts. Verify the relayer can receive it before proving.
  if (!A().native) {
    const ok = await fetch(`${CFG.horizon}/accounts/${RELAYER_ADDR}`).then((r) => r.ok ? r.json() : null)
      .then((a) => !!(a && (a.balances || []).some((b) => b.asset_code === A().label && b.asset_issuer === A().issuer))).catch(() => false);
    if (!ok) return toast(`Private ${A().label} sends aren't enabled yet — the relayer needs a ${A().label} trustline`);
  }
  const toShort = to.length > 18 ? to.slice(0, 10) + '…' + to.slice(-6) : to;
  const ok2 = await confirmSheet({ title: 'Confirm private payment', rows: [['They receive', amtXlm + ' ' + A().label], ['To', toShort], ['Relayer fee', fmt(RELAYER_FEE) + ' ' + A().label]], button: 'Confirm & seal', note: 'The amount and the recipient stay hidden on-chain.' });
  if (!ok2) return;
  proving = true;
  const ov = ovOpen({ title: 'Issuing a private draft', toK: 'To', amtK: 'Amount', doneH: 'Sealed & sent' });
  const ovTo = $('#ovTo'), ovAmt = $('#ovAmt'), st = $('#ovStatus');
  ovTo.className = 'v'; ovTo.textContent = toShort; ovAmt.className = 'v'; ovAmt.textContent = amtXlm + (' ' + A().label);
  st.textContent = 'selecting notes…';
  try {
    // resolve recipient FIRST — never silently self-send on a bad non-empty address (H1)
    let recipAk, recipEncPk;
    const p = parseAddr(to); // throws on malformed -> caught below -> visible error
    recipAk = BigInt('0x' + p.akHex); recipEncPk = p.encPkHex; // null for legacy ak-only
    const selfSend = recipAk === wallet.akBig;

    const ins = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).map((n) => ({ ask: wallet.ask, amount: n.amount, blinding: n.blinding, label: n.label, index: n.index })); // largest notes first → fewer stranded
    // dummy input: amount 0 (exempt from Merkle membership). Its nullifier is H([3,nk,index]),
    // so the index MUST vary per send or a 2nd send reuses the dummy nullifier -> NullifierUsed.
    while (ins.length < 2) ins.push({ ask: wallet.ask, amount: 0n, blinding: randBig() % FR, label: 0n, index: (1 << 19) + Number(randBig() % 524287n) });
    const sumIn = ins.reduce((s, i) => s + i.amount, 0n);
    // The relayer fronts gas; it's repaid RELAYER_FEE as a tiny unshield (publicAmount=-FEE) from your
    // shielded balance, so your change is reduced by the fee. sumIn must cover the amount + the fee.
    if (amt + RELAYER_FEE > sumIn) throw new Error(`Not enough for this send. Max right now: ${fmt(sumIn > RELAYER_FEE ? sumIn - RELAYER_FEE : 0n)} ${A().label} (includes the ${fmt(RELAYER_FEE)} ${A().label} fee).`);
    const outs = [
      { amount: amt, ak: recipAk, blinding: randBig() % FR, label: 0n },                            // to recipient (note)
      { amount: sumIn - amt - RELAYER_FEE, ak: wallet.akBig, blinding: randBig() % FR, label: 0n }, // change -> self (less fee)
    ];
    // ciphertexts: out0 -> recipient (or self if legacy ak-only), out1(change) -> self
    const enc0 = nc.encryptNote({ amount: outs[0].amount, blinding: outs[0].blinding, label: outs[0].label }, recipEncPk || wallet.encPkHex);
    const enc1 = nc.encryptNote({ amount: outs[1].amount, blinding: outs[1].blinding, label: outs[1].label }, wallet.encPkHex);
    // pa<0 binds the fee recipient: extData = relayerXDR || enc0 || enc1 ; extDataHash = keccak%r (MATCHES contract)
    const relayerXdr = toHex(new Uint8Array(window.StellarSdk.Address.fromString(RELAYER_ADDR).toScVal().toXDR()));
    const extData = relayerXdr + enc0 + enc1;
    const extHash = BigInt('0x' + toHex(keccak_256(_unhex(extData)))) % FR;
    const publicAmountField = (FR - RELAYER_FEE) % FR; // field_signed(-FEE) — the fee unshields to the relayer

    await sleep(350); ovTo.className = 'v veil active'; ovAmt.className = 'v veil active';
    st.textContent = 'sealing with a zero-knowledge proof…';
    const { input } = buildTransferDyn(H, state.leaves, ins, outs, publicAmountField, extHash);
    await sleep(40);
    const t0 = performance.now();
    const { proof, publicSignals } = await window.snarkjs.groth16.fullProve(input, './transfer.wasm', './transfer_final.zkey');
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    st.textContent = 'broadcasting via relayer…';
    const r = await fetch(CFG.relayer + '/relay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(toRelay(proof, publicSignals, extData, enc0, enc1, (-RELAYER_FEE).toString(), RELAYER_ADDR)) }).then((x) => x.json()).catch(() => ({ error: 'relayer offline' }));
    if (r.error) throw new Error(r.error);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    const note = selfSend ? 'rebalanced to yourself' : (recipEncPk ? 'recipient can now discover it' : 'recipient must import the note manually');
    $('#ovDoneMsg').innerHTML = r.hash ? `${amtXlm} ${A().label} sent privately.<br/>${note} · ${fmt(RELAYER_FEE)} ${A().label} fee` : `Proof sealed on your device ✓<br/><span class="t-warn">Private sending is temporarily unavailable — try again shortly. Your funds are untouched.</span>`;
    const c = $('#ovClose'); if (c) c.focus();
    await refresh();
  } catch (e) {
    const m = /unrecognized address|checksum|base32|address length/i.test(e.message) ? 'That is not a valid Veil address.' : e.message;
    ovFail(m);
  } finally { proving = false; }
}
// The relayer's own account. A private send repays it RELAYER_FEE as a tiny unshield (publicAmount=-FEE)
// out of the user's shielded balance — so the user privately pays the gas the relayer fronts, and the
// relayer stays funded without subsidizing. The fee is denominated in the active vault's asset.
const RELAYER_ADDR = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB';
const RELAYER_FEE = 3000000n; // 0.3 (stroops) of the asset — tunable; must cover the relayer's per-tx gas
function toRelay(proof, pub, extData, enc0, enc1, publicAmount = '0', recipient = RELAYER_ADDR) {
  const g1 = (p) => beHex(p[0], 48) + beHex(p[1], 48);
  const g2 = (p) => beHex(p[0][1], 48) + beHex(p[0][0], 48) + beHex(p[1][1], 48) + beHex(p[1][0], 48);
  const b = (x) => BigInt(x).toString(16).padStart(64, '0');
  return {
    proofA: g1(proof.pi_a), proofB: g2(proof.pi_b), proofC: g1(proof.pi_c),
    root: b(pub[4]), publicAmount, extData,
    nf0: b(pub[0]), nf1: b(pub[1]), out0: b(pub[2]), out1: b(pub[3]),
    recipient,
    enc0: enc0 || '', enc1: enc1 || '',
    contract: A().contract, // relayer targets THIS vault (allowlisted); routes XLM vs USDC
  };
}
const beHex = (dec, w) => BigInt(dec).toString(16).padStart(w * 2, '0');

// ---- UNSHIELD: spend a note with publicAmount<0 -> real XLM leaves the pool to a Stellar G address.
// The contract requires ext_data to START WITH recipient.to_xdr (ScVal XDR) for publicAmount<0, and
// extDataHash=keccak(ext_data) is a proof input -> a relayer cannot redirect the withdrawal.
async function unshield() {
  if (proving) return;
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  if (unspent.length === 0) { go('home'); toast('No funds to withdraw'); return; }
  const amtXlm = ($('#wAmount').value.trim() || '0');
  const amt = xlmToStroops(amtXlm);
  const dest = ($('#wTo').value.trim() || wallet.g); // default: your own derived Stellar account
  if (!(amt > 0n)) return toast('Enter an amount');
  let recipXdr;
  try { recipXdr = toHex(new Uint8Array(window.StellarSdk.Address.fromString(dest).toScVal().toXDR())); }
  catch (e) { return toast('Invalid Stellar (G…) address'); }
  proving = true;
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide');
  const ovTo = $('#ovTo'), ovAmt = $('#ovAmt'), st = $('#ovStatus');
  $('.ov-title') && ($('.ov-title').textContent = 'Withdrawing to Stellar');
  ovTo.className = 'v'; ovTo.textContent = dest.slice(0, 8) + '…' + dest.slice(-4); ovAmt.className = 'v'; ovAmt.textContent = amtXlm + (' ' + A().label);
  st.textContent = 'selecting notes…'; ov.classList.add('show');
  try {
    const ins = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).map((n) => ({ ask: wallet.ask, amount: n.amount, blinding: n.blinding, label: n.label, index: n.index })); // largest notes first → fewer stranded
    while (ins.length < 2) ins.push({ ask: wallet.ask, amount: 0n, blinding: randBig() % FR, label: 0n, index: (1 << 19) + Number(randBig() % 524287n) });
    const sumIn = ins.reduce((s, i) => s + i.amount, 0n);
    if (amt > sumIn) throw new Error('insufficient balance');
    const change = sumIn - amt;
    const outs = [
      { amount: change, ak: wallet.akBig, blinding: randBig() % FR, label: 0n }, // change back to you
      { amount: 0n, ak: wallet.akBig, blinding: randBig() % FR, label: 0n },      // dummy out
    ];
    const enc0 = nc.encryptNote({ amount: outs[0].amount, blinding: outs[0].blinding, label: outs[0].label }, wallet.encPkHex);
    const enc1 = nc.encryptNote({ amount: outs[1].amount, blinding: outs[1].blinding, label: outs[1].label }, wallet.encPkHex);
    // recipient binding: ext_data = recipientXDR || enc0 || enc1
    const extData = recipXdr + enc0 + enc1;
    const extHash = BigInt('0x' + toHex(keccak_256(_unhex(extData)))) % FR;
    const publicAmountField = (FR - amt) % FR; // field_signed(-amt)
    await sleep(350);
    st.textContent = 'sealing with a zero-knowledge proof…';
    const { input } = buildTransferDyn(H, state.leaves, ins, outs, publicAmountField, extHash);
    await sleep(40);
    const { proof, publicSignals } = await window.snarkjs.groth16.fullProve(input, './transfer.wasm', './transfer_final.zkey');
    st.textContent = 'broadcasting via relayer…';
    const body = toRelay(proof, publicSignals, extData, enc0, enc1, (-amt).toString(), dest);
    const r = await fetch(CFG.relayer + '/relay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => ({ error: 'relayer offline' }));
    if (r.error) throw new Error(r.error);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = r.hash ? `${amtXlm} ${A().label} withdrawn.<br/>tx ${r.hash.slice(0, 12)}… · sent to ${dest.slice(0, 6)}…${dest.slice(-4)}` : 'withdraw submitted.';
    await refresh();
  } catch (e) {
    const m = /UnknownRoot|BadExtData|ProofInvalid/i.test(e.message) ? e.message : e.message;
    ovFail(m);
  } finally { proving = false; }
}

// stroops (bigint) -> Stellar amount string, e.g. 123456789n -> "12.3456789", 10000000n -> "1"
function stroopsToAmt(st) {
  const neg = st < 0n; let s = (neg ? -st : st).toString().padStart(8, '0');
  const i = s.slice(0, -7), f = s.slice(-7).replace(/0+$/, '');
  return (neg ? '-' : '') + i + (f ? '.' + f : '');
}
// Stellar minimum balance (stroops): (2 + subentries + sponsoring − sponsored) × 0.5 XLM, plus any
// native selling-liabilities. Subentry-aware so a USDC-trustline account reserves the right amount.
function minReserveStroops(acct) {
  const subs = (acct.subentry_count || 0) + (acct.num_sponsoring || 0) - (acct.num_sponsored || 0);
  const r = BigInt(2 + (subs > 0 ? subs : 0)) * 5_000_000n;
  const nat = (acct.balances || []).find((b) => b.asset_type === 'native');
  const sell = nat && nat.selling_liabilities ? xlmToStroops(nat.selling_liabilities) : 0n;
  return r + sell;
}
function horizonResultCodes(j) {
  const c = j && j.extras && j.extras.result_codes;
  if (!c) return (j && j.detail) ? String(j.detail).slice(0, 90) : 'submit failed';
  return [c.transaction, ...(c.operations || [])].filter(Boolean).join(' / ');
}

// ---- SEND PUBLIC: a TRANSPARENT Stellar payment of the active asset from your own G-account
// (your unshielded / public funds). Signed locally by your derived key; this is NOT private —
// it's an ordinary on-chain payment, the way any Stellar wallet sends. Lets you move funds out
// after cashing out (e.g. to an exchange or the relayer), which shielded sends can't do. ----
async function sendPublic() {
  if (!wallet || !wallet.kp || proving) return;
  const sdk = window.StellarSdk;
  const dest = ($('#pubTo').value || '').trim();
  const amtStr = ($('#pubAmount').value || '').trim() || '0';
  const memo = ($('#pubMemo') ? $('#pubMemo').value || '' : '').trim();
  let amount;
  try { amount = xlmToStroops(amtStr); } catch (_) { return toast('Enter a valid amount'); }
  if (!(amount > 0n)) return toast('Enter an amount');
  if (!dest) return toast('Enter a destination Stellar address');
  const validDest = (() => { try { return sdk.StrKey.isValidEd25519PublicKey(dest) || (sdk.StrKey.isValidMed25519PublicKey && sdk.StrKey.isValidMed25519PublicKey(dest)); } catch (_) { return false; } })();
  if (!validDest) return toast(dest.startsWith('veil') ? 'That is a shielded address — use a Stellar G… address here' : 'Not a valid Stellar address (must start with G)');
  if (dest === wallet.g) return toast('That is your own account');
  if (new TextEncoder().encode(memo).length > 28) return toast('Memo too long (max 28 bytes)');
  const amtShow = stroopsToAmt(amount); // canonical 7-dp amount actually sent (confirm == broadcast)
  proving = true;
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide');
  const ovTo = $('#ovTo'), ovAmt = $('#ovAmt'), st = $('#ovStatus');
  $('.ov-title') && ($('.ov-title').textContent = 'Sending publicly');
  ovTo.className = 'v'; ovTo.textContent = dest.slice(0, 8) + '…' + dest.slice(-4);
  ovAmt.className = 'v'; ovAmt.textContent = amtShow + ' ' + A().label;
  st.textContent = 'checking your account…'; ov.classList.add('show');
  try {
    // source account + sequence (raw Horizon, same pattern as assetBalance)
    const acct = await fetch(`${CFG.horizon}/accounts/${wallet.g}`).then((r) => r.ok ? r.json() : Promise.reject(new Error('UNFUNDED: your Stellar account isn’t active yet')));
    const source = new sdk.Account(wallet.g, acct.sequence);
    const bs = await assetBalance(wallet.g);
    const FEE_BUFFER = 2_000_000n;           // ~0.2 XLM fee headroom
    const NEW_ACCT_MIN = 10_000_000n;         // 1 XLM: min to create + activate a brand-new destination
    const reserve = minReserveStroops(acct);  // this account's REAL minimum balance (subentry-aware)
    // destination existence: ONLY a 404 means "does not exist"; a transient error is indeterminate
    // (must not be coerced to "new account", which would build a doomed createAccount).
    let destAcct = null, destExists, dr;
    try { dr = await fetch(`${CFG.horizon}/accounts/${dest}`); }
    catch (e) { throw new Error('SUBMIT: could not reach Stellar to check the destination — retry'); }
    if (dr.status === 404) destExists = false;
    else if (dr.ok) { destExists = true; destAcct = await dr.json().catch(() => null); }
    else throw new Error('SUBMIT: could not check the destination (Stellar busy) — retry');

    let op;
    if (A().native) {
      const spendable = bs.xlm - FEE_BUFFER - reserve;
      if (amount > spendable) throw new Error(`INSUFFICIENT: balance ${fmt(bs.xlm)} XLM — keep ${fmt(reserve)} reserve + fee (max send ≈ ${fmt(spendable > 0n ? spendable : 0n)})`);
      if (!destExists) {
        if (amount < NEW_ACCT_MIN) throw new Error('NEWACCT: destination is a brand-new account — the first payment must be ≥ 1 XLM to activate it');
        op = sdk.Operation.createAccount({ destination: dest, startingBalance: amtShow });
        st.textContent = 'activating destination account…';
      } else {
        op = sdk.Operation.payment({ destination: dest, asset: sdk.Asset.native(), amount: amtShow });
      }
    } else {
      if (!bs.trustline) throw new Error(`NOTRUST: you have no ${A().label} trustline on this account`);
      if (amount > bs.bal) throw new Error(`INSUFFICIENT: ${A().label} balance ${fmt(bs.bal)}`);
      if (bs.xlm < FEE_BUFFER + reserve) throw new Error('INSUFFICIENT: need more XLM in your account for the fee + reserve');
      if (!destExists) throw new Error(`NEWACCT: destination isn’t active — it must already exist and hold a ${A().label} trustline`);
      const destHasTrust = destAcct && (destAcct.balances || []).some((b) => b.asset_code === A().label && b.asset_issuer === A().issuer);
      if (!destHasTrust) throw new Error(`NOTRUST: the destination has no ${A().label} trustline — it must add one before it can receive ${A().label}`);
      op = sdk.Operation.payment({ destination: dest, asset: new sdk.Asset(A().label, A().issuer), amount: amtShow });
    }
    let b = new sdk.TransactionBuilder(source, { fee: '100000', networkPassphrase: sdk.Networks.PUBLIC }).addOperation(op).setTimeout(120);
    if (memo) b = b.addMemo(sdk.Memo.text(memo));
    const tx = b.build();
    tx.sign(wallet.kp); // local signature by your own key; the secret never leaves the browser

    st.textContent = 'broadcasting to Stellar…';
    const resp = await fetch(`${CFG.horizon}/transactions`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'tx=' + encodeURIComponent(tx.toXDR()),
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok || !j.hash) throw new Error('SUBMIT: ' + horizonResultCodes(j));

    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `${amtShow} ${A().label} sent.<br/>tx ${String(j.hash).slice(0, 12)}… · to ${dest.slice(0, 6)}…${dest.slice(-4)}`;
    refreshPubBal();
  } catch (e) {
    ovFail(friendly(e.message));
  } finally { proving = false; }
}
async function refreshPubBal() {
  if (!wallet || !$('#pubBal')) return;
  try {
    const acct = await fetch(`${CFG.horizon}/accounts/${wallet.g}`).then((r) => r.ok ? r.json() : Promise.reject(new Error('UNFUNDED')));
    const bs = await assetBalance(wallet.g);
    if (A().native) {
      const spend = bs.xlm - 2_000_000n - minReserveStroops(acct); // matches sendPublic's enforced max
      $('#pubBal').textContent = `${fmt(spend > 0n ? spend : 0n)} ${A().label} spendable`;
    } else {
      $('#pubBal').textContent = bs.trustline ? `${fmt(bs.bal)} ${A().label} spendable` : `no ${A().label} trustline`;
    }
  } catch (e) { $('#pubBal').textContent = '— unfunded'; }
}

// =================== PRIVATE SWAP (disposable ephemeral wallet) ===================
// Flow (proven on testnet, phases 1-4): unshield shielded XLM to a fresh deterministic burner ->
// burner opens a trustline -> burner swaps XLM->dest via path payment -> burner holds the dest asset.
// The order card is the recovery surface: the burner key is re-derivable from the seed (never stored),
// so a stuck swap is always recoverable. v1 = FROM shielded XLM only (burner self-funds gas/reserves).
const SWAP_ENVELOPE = 20_000_000n;   // 2 XLM kept in the burner: base+trustline reserve (1.5) + gas + headroom (reclaimed on burn)
const SWAP_MIN = 50_000_000n;        // 5 XLM minimum (envelope economics)
// Receive-asset DISCOVERY: the live featured list is the StellarExpert SEP-42 "top 50" directory
// (curated + ranked + canonical issuers + verified domains), fetched on the swap screen and cached
// 24h in localStorage (instant + offline-safe). The picker also has StellarExpert search + a paste
// CODE:ISSUER fallback for the long tail. SWAP_FALLBACK ships only as the offline/first-run seed —
// issuers VERIFIED against the SEP-42 directory (yUSDC + SHX were wrong under the old trustline-count
// heuristic; corrected here). Rank by rating/curation, NEVER raw volume (volume surfaces USDCAllow-type
// allowlist traps).
const ASSET_LIST_URL = 'https://api.stellar.expert/explorer/public/asset-list/top50';
const ASSET_CACHE_KEY = 'veil_assetlist_v2'; // v2: added icon field — bump invalidates pre-icon caches so icons appear immediately
const ASSET_TTL = 24 * 3600 * 1000; // 24h
const ICON_HOST = 'https://stellar.myfilebase.com/'; // SEP-42 directory icon host — the ONLY host we allow icons from (CSP img-src); anything else -> monogram
function okIcon(u) { return (typeof u === 'string' && u.indexOf(ICON_HOST) === 0) ? u : null; }
const SWAP_FALLBACK = [
  { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', domain: 'circle.com' },
  { code: 'EURC', issuer: 'GAQRF3UGHBT6JYQZ7YSUYCIYWAF4T2SAA5237Q5LIQYJOHHFAWDXZ7NM', domain: 'mykobo.co' },
  { code: 'AQUA', issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA', domain: 'aqua.network' },
  { code: 'yXLM', issuer: 'GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55', domain: 'ultracapital.xyz' },
  { code: 'yUSDC', issuer: 'GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF', domain: 'ultracapital.xyz' },
  { code: 'SHX', issuer: 'GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH', domain: 'stronghold.co' },
];
let swapAssets = SWAP_FALLBACK.slice(); // live featured list (replaced by the cached/fetched directory)
let swapState = { toCode: '', toIssuer: null, dest: 'private', quote: null, slippageBps: 100, seq: 0, qtimer: null, stimer: null };

async function ephKp(index) {
  const sdk = window.StellarSdk;
  const s = await deriveEphemeralSeed(wallet._seed, index);
  return sdk.Keypair.fromRawEd25519Seed((typeof Buffer !== 'undefined') ? Buffer.from(s) : s);
}
const swapsKey = () => 'veil_swaps_' + wallet.ak;
function loadSwaps() { try { return JSON.parse(localStorage.getItem(swapsKey()) || '[]'); } catch { return []; } }
function saveSwaps(a) { localStorage.setItem(swapsKey(), JSON.stringify(a)); }
function putSwap(sw) {
  const a = loadSwaps(); const i = a.findIndex((x) => x.index === sw.index); if (i >= 0) a[i] = sw; else a.unshift(sw); saveSwaps(a);
  renderSwaps();                                                       // #swapList (swap/xswap/reverse-in)
  if (sw.dir === 'lend') renderLends();                               // lend/borrow/bridge cards live in their OWN lists — re-render the matching one so a state change (e.g. funded→earning) reflects immediately, not only after a manual refresh
  else if (sw.dir === 'borrow') renderBorrows();
  else if (sw.dir === 'bridge') renderBridges();
}
function removeSwap(index) { saveSwaps(loadSwaps().filter((x) => x.index !== index)); renderSwaps(); try { renderLends(); } catch (e) {} try { renderBorrows(); } catch (e) {} try { renderBridges(); } catch (e) {} } // clear a terminal/cancelled order card (burner already torn down) — re-render every card list so it disappears immediately regardless of screen
function nextSwapIndex() { return loadSwaps().reduce((m, x) => Math.max(m, x.index + 1), 0); }
function parseDest(str) {
  const sdk = window.StellarSdk; const s = (str || '').trim();
  if (/^XLM$/i.test(s)) return { code: 'XLM', issuer: null };
  if (/^USDC$/i.test(s)) return { code: 'USDC', issuer: CFG.assets.USDC.issuer };
  const m = s.match(/^([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/);
  if (!m || !sdk.StrKey.isValidEd25519PublicKey(m[2])) throw new Error('Use XLM, USDC, or CODE:ISSUER');
  return { code: m[1], issuer: m[2] };
}
function destAssetOf(sw) { const sdk = window.StellarSdk; return sw.toIssuer ? new sdk.Asset(sw.toCode, sw.toIssuer) : sdk.Asset.native(); }
function destBalanceOf(acct, sw) { const b = (acct.balances || []).find((x) => sw.toIssuer ? (x.asset_code === sw.toCode && x.asset_issuer === sw.toIssuer) : x.asset_type === 'native'); return b ? b.balance : '0'; }
async function quoteSwap(dest, amtStr) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const to = dest.issuer ? new sdk.Asset(dest.code, dest.issuer) : sdk.Asset.native();
  const r = await server.strictSendPaths(sdk.Asset.native(), amtStr, [to]).call();
  return (r.records && r.records[0]) ? r.records[0] : null; // {destination_amount, source_amount, path[]} — full record so we can execute the aggregated route
}
async function submitEph(kp, ops) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const acct = await server.loadAccount(kp.publicKey());
  let b = new sdk.TransactionBuilder(acct, { fee: '5000', networkPassphrase: sdk.Networks.PUBLIC }).setTimeout(120);
  for (const op of ops) b = b.addOperation(op);
  const tx = b.build(); tx.sign(kp);
  try { return await server.submitTransaction(tx); }
  catch (e) { const c = e?.response?.data?.extras?.result_codes; throw new Error('burner tx failed — ' + (c ? JSON.stringify(c) : (e.message || '').slice(0, 80))); }
}
// unshield `unshieldAmt` shielded XLM out to the burner (relayer is the on-chain caller; burner is created+funded by the pool)
async function unshieldToBurner(sw, ephG, st) {
  const sdk = window.StellarSdk; const A = BigInt(sw.unshieldAmt);
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const ins = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2)
    .map((n) => ({ ask: wallet.ask, amount: n.amount, blinding: n.blinding, label: n.label, index: n.index }));
  while (ins.length < 2) ins.push({ ask: wallet.ask, amount: 0n, blinding: randBig() % FR, label: 0n, index: (1 << 19) + Number(randBig() % 524287n) });
  const sumIn = ins.reduce((s, i) => s + i.amount, 0n);
  if (A > sumIn) throw new Error('insufficient shielded balance');
  const outs = [{ amount: sumIn - A, ak: wallet.akBig, blinding: randBig() % FR, label: 0n }, { amount: 0n, ak: wallet.akBig, blinding: randBig() % FR, label: 0n }];
  const enc0 = nc.encryptNote({ amount: outs[0].amount, blinding: outs[0].blinding, label: outs[0].label }, wallet.encPkHex);
  const enc1 = nc.encryptNote({ amount: outs[1].amount, blinding: outs[1].blinding, label: outs[1].label }, wallet.encPkHex);
  const ephXdr = toHex(new Uint8Array(sdk.Address.fromString(ephG).toScVal().toXDR()));
  const extData = ephXdr + enc0 + enc1;
  const extHash = BigInt('0x' + toHex(keccak_256(_unhex(extData)))) % FR;
  st('sealing the private withdrawal (~12s)…');
  const { input } = buildTransferDyn(H, state.leaves, ins, outs, (FR - A) % FR, extHash);
  const { proof, publicSignals } = await window.snarkjs.groth16.fullProve(input, './transfer.wasm', './transfer_final.zkey');
  st('funding the burner via relayer…');
  const body = toRelay(proof, publicSignals, extData, enc0, enc1, (-A).toString(), ephG);
  if (sw.vaultContract) body.contract = sw.vaultContract; // route to the vault this swap was created against
  const r = await fetch(CFG.relayer + '/relay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => ({ error: 'relayer offline' }));
  if (r.error) throw new Error(r.error);
  return r;
}
// Idempotent unshield: never re-selects FRESH notes on a crash-before-persist retry (the narrow indexer-ahead-of-Horizon
// race that would otherwise double-debit the vault). `phase` scopes the markers so an order with TWO unshields (borrow
// collateral + repay debt) keeps them separate. `unshieldArg` is what unshieldToBurner reads (the order itself, or a
// synthetic {unshieldAmt,vaultContract}); `order` is the persisted card; `freshBal()` re-reads the burner's live asset balance.
async function unshieldOnce(order, unshieldArg, bPub, need, freshBal, st, phase) {
  const pk = 'unshieldPending_' + phase, hk = 'unshield_' + phase;
  if (await freshBal() >= need) return { already: true };            // already funded
  if (order.hashes && (order.hashes[pk] || order.hashes[hk])) {      // a prior attempt exists — verify ON-CHAIN before re-spending (a landed unshield delivers atomically)
    st && st('checking the private transfer…');
    let bal = 0n; for (let i = 0; i < 8; i++) { await sleep(2500); bal = await freshBal(); if (bal >= need) break; }
    if (bal >= need) return { already: true };
    if (order.hashes[hk]) throw new Error('transfer confirmed but not visible yet — tap Check again'); // CONFIRMED: never re-attempt (would double-spend)
    delete order.hashes[pk]; putSwap(order);                         // pending-only + funds never arrived ⇒ the transact did NOT land ⇒ safe to re-attempt below
  }
  order.hashes = { ...(order.hashes || {}), [pk]: 1 }; putSwap(order); // persist intent BEFORE the ZK spend
  const r = await unshieldToBurner(unshieldArg, bPub, st);
  order.hashes = { ...(order.hashes || {}), [hk]: r.hash }; putSwap(order);
  return r;
}
// idempotent state machine — checks the burner's on-chain state before each step, so it's recovery-safe
async function driveSwap(sw, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(sw.index); const ephG = kp.publicKey(); const dest = destAssetOf(sw);
  const ephAcct = async () => { try { return await server.loadAccount(ephG); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  let acct = await ephAcct();
  if (!acct) {                                                  // STEP 1: unshield -> burner
    const r = await unshieldToBurner(sw, ephG, st);
    sw.hashes = { ...(sw.hashes || {}), unshield: r.hash }; sw.state = 'unshielded'; putSwap(sw);
    st('waiting for the burner to appear on-chain…');
    for (let i = 0; i < 24 && !acct; i++) { await sleep(2500); acct = await ephAcct(); }
    if (!acct) throw new Error('burner not funded yet — use Resume on the order card');
  }
  const holding = Number(destBalanceOf(acct, sw)) > 0;
  if (dest.issuer && !holding && !(acct.balances || []).some((b) => b.asset_code === sw.toCode && b.asset_issuer === sw.toIssuer)) {
    st('opening trustline for ' + sw.toCode + '…');                // STEP 2: trustline
    await submitEph(kp, [sdk.Operation.changeTrust({ asset: dest })]);
    sw.state = 'trustlined'; putSwap(sw); acct = await ephAcct();
  }
  if (!holding) {                                                // STEP 3: swap (skip if already holding dest)
    const sendAmt = stroopsToAmt(BigInt(sw.swapAmt));
    // reserve guard: the burner must afford sending swapAmt AND keep its base+trustline reserve + fee
    const nativeStroops = xlmToStroops((((acct.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0');
    if (nativeStroops < BigInt(sw.swapAmt) + minReserveStroops(acct) + 2_000_000n) throw new Error('burner underfunded for the swap — Finish to recover the funds');
    st('swapping ' + sendAmt + ' XLM → ' + sw.toCode + '…');
    const q = await quoteSwap({ code: sw.toCode, issuer: sw.toIssuer }, sendAmt);
    if (!q) throw new Error('no swap route for ' + sw.toCode);
    const destMin = stroopsToAmt(xlmToStroops(q.destination_amount) * BigInt(10000 - (sw.slippageBps || 100)) / 10000n); // integer floor — never round above the quote
    const pathAssets = (q.path || []).map((p) => p.asset_type === 'native' ? sdk.Asset.native() : new sdk.Asset(p.asset_code, p.asset_issuer)); // execute the AGGREGATED route (was forcing direct path:[])
    const r = await submitEph(kp, [sdk.Operation.pathPaymentStrictSend({ sendAsset: sdk.Asset.native(), sendAmount: sendAmt, destination: ephG, destAsset: dest, destMin, path: pathAssets })]);
    sw.hashes.swap = r.hash; acct = await ephAcct();
  }
  sw.state = 'swapped'; sw.holdings = destBalanceOf(acct, sw); sw.received = sw.holdings; putSwap(sw);
  st('swapped — funds are in your burner. Finish from the order card.');
  refresh().catch(() => {}); // re-sync so the spent change-notes update locally
}
// UNIFIED swap: SOURCE (active vault) → any RECEIVE asset, with a DESTINATION choice —
//   Keep private (reshield into that asset's Veil pool, if it has one) OR To a public address.
// All four quadrants (XLM⇄USDC private/public, → external token public) run through the one generalized _driveXSwap engine.
async function startPrivateSwap() {
  if (proving || !wallet) return;
  const sdk = window.StellarSdk; const src = A();
  const toCode = swapState.toCode, toIssuer = swapState.toIssuer || null;
  if (!toCode) return toast('Choose an asset to receive');
  // is the target one of Veil's own shielded pools (private-capable) or an external token (public only)?
  const veil = Object.values(CFG.assets).find((a) => a.label === toCode && ((a.native && !toIssuer) || a.issuer === toIssuer));
  const toNative = veil ? !!veil.native : false;
  const toVault = veil ? veil.contract : null;
  if (veil && veil.label === src.label) return toast('Pick a different asset to receive');
  let dest = (!veil ? 'public' : (swapState.dest || 'private'));       // no Veil pool for this asset ⇒ public only
  let payTo = '';
  if (dest === 'public') { payTo = ($('#swapPayTo') ? $('#swapPayTo').value : '').trim(); if (!sdk.StrKey.isValidEd25519PublicKey(payTo)) return toast('Enter a valid destination Stellar address'); }
  let swapAmt; try { swapAmt = xlmToStroops(($('#swapAmount').value || '').trim() || '0'); } catch { return toast('Enter a valid amount'); }
  if (swapAmt <= 0n) return toast('Enter an amount');
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  if (swapAmt > top2) return toast(`Not enough shielded ${src.label} (need ${fmt(swapAmt)} in ≤2 notes; max ${fmt(top2)})`);
  // pre-flight: confirm a DEX route EXISTS while funds are still shielded (fail fast)
  const srcAsset = src.native ? sdk.Asset.native() : asAsset({ native: false, code: src.label, issuer: src.issuer });
  const dstAsset = toNative ? sdk.Asset.native() : asAsset({ native: false, code: toCode, issuer: toIssuer });
  let pre; try { pre = await quoteSwapG(srcAsset, dstAsset, stroopsToAmt(swapAmt)); } catch (e) { return toast('Couldn’t reach Stellar for a quote — retry'); }
  if (!pre || !pre.destination_amount) return toast('No route from ' + src.label + ' to ' + toCode);
  if (toNative && xlmToStroops(pre.destination_amount) < 5000000n) return toast('Amount too small — a swap to XLM must clear the gas buffer; use a bit more'); // native target uses the above-buffer balance; a sub-fee output would zero out and sweep to the sponsor
  const recvStr = fmtAmt(pre.destination_amount);
  const ok = await confirmSheet({ title: 'Confirm private swap', rows: [['You swap', ($('#swapAmount').value || '') + ' ' + src.label], ['You receive', '≈ ' + recvStr + ' ' + toCode + (dest === 'private' ? ' · private' : '')], ['Destination', dest === 'private' ? 'Keep it private (reshield)' : 'Public · ' + payTo.slice(0, 6) + '…' + payTo.slice(-4)]], button: dest === 'private' ? 'Swap privately' : 'Swap & send', note: 'A fresh one-time wallet makes the trade, unlinked to you. The swap amount is public on-chain.' });
  if (!ok) return;
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const sw = { index: idx, dir: 'xswap', xswap: true, dest, payTo: payTo || null, ephG: kp.publicKey(),
    vaultContract: src.contract, srcAsset: src.label, srcIssuer: src.issuer || null, srcNative: !!src.native,
    toCode, toIssuer, toNative, toVault,
    unshieldAmt: swapAmt.toString(), swapAmt: swapAmt.toString(), slippageBps: swapState.slippageBps || 200, state: 'new', hashes: {}, ts: Date.now() };
  putSwap(sw); // PERSIST FIRST — burner is recoverable from seed+index even if a later step fails
  const ov = ovOpen({ title: dest === 'private' ? 'Private swap' : 'Swap & send', toK: 'Swap to', amtK: 'Amount', doneH: dest === 'private' ? 'Shielded privately' : 'Sent' });
  $('#ovTo') && ($('#ovTo').className = 'v'); $('#ovTo') && ($('#ovTo').textContent = (dest === 'private' ? 'private ' : '') + toCode);
  $('#ovAmt') && ($('#ovAmt').className = 'v'); $('#ovAmt') && ($('#ovAmt').textContent = ($('#swapAmount').value || '') + ' ' + src.label);
  const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await _driveXSwap(sw, st);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = dest === 'private'
      ? `Converted to <b>${esc(sw.received || recvStr)} ${esc(toCode)}</b> — now in your shielded balance.${toNative ? '<br/>Switch to the XLM balance to see it.' : ''}`
      : `Sent <b>${esc(sw.received || recvStr)} ${esc(toCode)}</b> to ${esc(payTo.slice(0, 6))}…${esc(payTo.slice(-4))}, unlinked to you.`;
  } catch (e) {
    if (sw.state === 'new') { sw.state = 'failed'; putSwap(sw); } ovFail(e.message);
  } finally { proving = false; renderSwaps(); }
}
// ---- CONVERT: shielded non-XLM (e.g. USDC) → PRIVATE XLM. Unshield the source → a one-time burner swaps source→XLM on
// the DEX → RESHIELD the XLM into the XLM vault as a user note → burn. Reuses the reviewed cross-asset spine
// (rsSponsor / unshieldToBurner / burnerSwap / depositAsBurner / teardown). Output stays shielded ("reshield as private XLM"). ----
const XSWAP_KEEP = 25000000n;            // 2.5 XLM kept on the burner for the reshield Soroban deposit gas (~1.4) + reserve; leftover returns to the sponsor on burn
async function startReshieldSwap() {
  if (proving || !wallet || A().native) return;
  if (loadSwaps().some((x) => x.dir === 'xswap' && !['done', 'failed'].includes(x.state))) return toast('A conversion is already in progress — tap Check (or Cancel) on the card below'); // one at a time: prevents a second burner
  let swapAmt; try { swapAmt = xlmToStroops(($('#swapAmount').value || '').trim() || '0'); } catch { return toast('Enter a valid amount'); }
  if (swapAmt <= 0n) return toast('Enter an amount');
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  if (swapAmt > top2) return toast(`Not enough shielded ${A().label} (need ${fmt(swapAmt)} in ≤2 notes; max ${fmt(top2)})`);
  const src = asAsset({ native: false, code: A().label, issuer: A().issuer });
  let pre; try { pre = await quoteSwapG(src, window.StellarSdk.Asset.native(), stroopsToAmt(swapAmt)); } catch (e) { return toast('Couldn’t reach Stellar for a quote — retry'); }
  if (!pre) return toast('No route from ' + A().label + ' to XLM');
  if (xlmToStroops(pre.destination_amount) < 50000000n) return toast('Amount too small — convert at least ~5 XLM worth (the reshield keeps a gas buffer)'); // must clear XSWAP_KEEP + gas to produce a note
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const sw = { index: idx, dir: 'xswap', xswap: true, ephG: kp.publicKey(), vaultContract: A().contract, srcAsset: A().label, srcIssuer: A().issuer, toCode: 'XLM', unshieldAmt: swapAmt.toString(), swapAmt: swapAmt.toString(), slippageBps: swapState.slippageBps || 200, state: 'new', hashes: {}, ts: Date.now() };
  putSwap(sw);                                                        // PERSIST FIRST — the burner is recoverable from seed+index even if a later step fails
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide');
  $('.ov-title') && ($('.ov-title').textContent = 'Convert to private XLM');
  $('#ovTo').className = 'v'; $('#ovTo').textContent = 'private XLM'; $('#ovAmt').className = 'v'; $('#ovAmt').textContent = ($('#swapAmount').value || '') + ' ' + A().label;
  ov.classList.add('show'); const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await _driveXSwap(sw, st);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `Converted to <b>${esc(sw.received || '')} XLM</b> — now shielded privately.<br/>Switch to the XLM balance to see it.`;
  } catch (e) {
    if (sw.state === 'new') { sw.state = 'failed'; putSwap(sw); } ovFail(e.message);
  } finally { proving = false; renderSwaps(); }
}
// Generalized private/public convert engine. SOURCE (active vault) → TARGET (XLM/USDC/token) → TERMINAL:
//   dest 'private' = reshield TARGET into its Veil vault as a USER note;  dest 'public' = pay TARGET to sw.payTo.
// Parametric over srcNative / toNative / toVault / dest / payTo; the field defaults reproduce the original
// USDC→private-XLM behavior byte-for-byte, so any in-flight order keeps its exact (reviewed) code path.
async function _driveXSwap(sw, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(sw.index); const bPub = kp.publicKey();
  const srcNative = !!sw.srcNative;                                   // default false → non-native source (USDC), matches legacy
  const toNative = sw.toNative != null ? !!sw.toNative : true;        // default true → native XLM target, matches legacy
  const toVault = sw.toVault || CFG.assets.XLM.contract;              // default XLM vault, matches legacy
  const isPublic = sw.dest === 'public';
  if (sw.dest === 'private' && !sw.toVault) throw new Error('this private swap is missing its target vault — recover the funds via Backup key'); // fail closed: never let a NEW private order silently reshield into the wrong (default XLM) vault. Legacy orders have no sw.dest, so they keep the XLM fallback.
  const acctOf = async () => { try { return await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  const natS = (a) => xlmToStroops((((a.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0');
  const tokS = (a, c, i) => xlmToStroops((((a.balances || []).find((b) => b.asset_code === c && b.asset_issuer === i)) || {}).balance || '0');
  const aboveKeep = (a) => { const n = natS(a); return n > XSWAP_KEEP ? n - XSWAP_KEEP : 0n; }; // native funds spendable past the gas buffer
  const srcBal = (a) => !a ? 0n : (srcNative ? aboveKeep(a) : tokS(a, sw.srcAsset, sw.srcIssuer));
  const tgtBal = (a) => !a ? 0n : (toNative ? aboveKeep(a) : tokS(a, sw.toCode, sw.toIssuer));
  let acc = await acctOf();
  if (!acc) {                                                          // STEP 0: sponsor burner + trustlines (source & target, whichever are non-native) + XLM gas buffer
    st('preparing a one-time swap wallet…');
    const tl = []; if (!srcNative) tl.push({ code: sw.srcAsset, issuer: sw.srcIssuer }); if (!toNative) tl.push({ code: sw.toCode, issuer: sw.toIssuer });
    const sp = await rsSponsor(bPub, tl, '2.5'); sw.sponsorG = sp.sponsor; putSwap(sw);
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await acctOf(); }
    if (!acc) throw new Error('swap wallet not live yet — use Check on the card'); sw.state = 'funding'; putSwap(sw);
  }
  if (!sw.swapped && ((sw.hashes && sw.hashes.swap) || (sw.hashes && sw.hashes.unshield && srcBal(acc) === 0n && tgtBal(acc) > 0n))) { sw.swapped = true; putSwap(sw); } // retry-safety: swap landed — REQUIRE a confirmed unshield first, else a surplus native buffer (>2.5) could be mistaken for swap output and skip the real unshield+swap
  if (!sw.swapped) {                                                  // STEP 1: unshield SOURCE → burner (never blindly re-spend)
    const pending = sw.hashes && (sw.hashes.unshield || sw.hashes.unshieldPending);
    if (pending && srcBal(acc) < BigInt(sw.unshieldAmt)) {            // a prior attempt exists — verify ON-CHAIN before deciding to retry
      st('checking the private transfer…');                          // /relay is SYNCHRONOUS: a landed unshield delivers atomically, so a short check is definitive
      for (let i = 0; i < 8; i++) { await sleep(2500); acc = await acctOf(); if (srcBal(acc) >= BigInt(sw.unshieldAmt)) break; }
      if (srcBal(acc) < BigInt(sw.unshieldAmt)) {
        if (sw.hashes.unshield) throw new Error('transfer confirmed but not visible yet — tap Check again in a moment'); // CONFIRMED unshield: never re-attempt (would double-spend)
        delete sw.hashes.unshieldPending; putSwap(sw);               // pending-only + funds never arrived ⇒ /relay did NOT land, notes untouched ⇒ safe to re-attempt below
      }
    }
    if (srcBal(acc) < BigInt(sw.unshieldAmt)) {                       // (re)attempt the unshield
      if (A().label !== sw.srcAsset) { st('switch back to ' + sw.srcAsset + ' to fund this swap'); return; } // the unshield proves against the ACTIVE vault's tree
      st('moving ' + sw.srcAsset + ' privately to the swap wallet…');
      sw.hashes = { ...(sw.hashes || {}), unshieldPending: 1 }; putSwap(sw);   // persist intent BEFORE the ZK spend
      const r = await unshieldToBurner(sw, bPub, st); sw.hashes = { ...(sw.hashes || {}), unshield: r.hash }; sw.state = 'funded'; putSwap(sw);
      for (let i = 0; i < 24; i++) { await sleep(2500); acc = await acctOf(); if (acc && srcBal(acc) >= BigInt(sw.unshieldAmt)) break; }
      if (!acc || srcBal(acc) < BigInt(sw.unshieldAmt)) throw new Error('funds not on the swap wallet yet — Check to retry');
    }
  }
  if (!sw.swapped) {                                                  // STEP 2: swap SOURCE → TARGET on the aggregated DEX
    acc = await acctOf(); const send = srcBal(acc); if (send <= 0n) throw new Error('nothing to swap — Check to retry');
    const sendAsset = srcNative ? sdk.Asset.native() : asAsset({ native: false, code: sw.srcAsset, issuer: sw.srcIssuer });
    const recvAsset = toNative ? sdk.Asset.native() : asAsset({ native: false, code: sw.toCode, issuer: sw.toIssuer });
    const r = await burnerSwap(kp, sendAsset, recvAsset, stroopsToAmt(send), sw.slippageBps || 200, st);
    sw.hashes = { ...(sw.hashes || {}), swap: r.hash }; sw.swapped = true; putSwap(sw);
    for (let i = 0; i < 8; i++) { await sleep(2000); acc = await acctOf(); if (tgtBal(acc) > 0n) break; }
  }
  if (isPublic) {                                                    // TERMINAL (public): pay TARGET out to the user's address; the XLM buffer returns to the sponsor on teardown
    acc = await acctOf(); const avail = tgtBal(acc);
    if (avail > 0n) {
      if (!sw.payTo || !sdk.StrKey.isValidEd25519PublicKey(sw.payTo)) throw new Error('no valid destination address on this swap — set one, then Check');
      const asset = toNative ? sdk.Asset.native() : asAsset({ native: false, code: sw.toCode, issuer: sw.toIssuer });
      try { await submitEph(kp, [sdk.Operation.payment({ destination: sw.payTo, asset, amount: stroopsToAmt(avail) })]); sw.paid = avail.toString(); sw.received = fmt(avail); putSwap(sw); }
      catch (e) { const c = JSON.stringify((e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes) || ''); if (/no_trust|no_destination|op_no_issuer/.test(c)) throw new Error('the destination must exist' + (toNative ? '' : ' and trust ' + sw.toCode) + ' first — fix it, then Check'); throw e; }
    }
    await bridgeTeardown(sw, kp); sw.state = 'done'; putSwap(sw); refresh().catch(() => {}); return;
  }
  if (!sw.reshielded) {                                              // TERMINAL (private): reshield TARGET into its vault as a USER note
    acc = await acctOf(); const avail = tgtBal(acc);
    if (avail <= 0n) {                                               // target consumed => the reshield already landed (crash before persist) — adopt, don't loop forever
      if (sw.hashes && (sw.hashes.reshield || sw.hashes.reshieldPending)) { sw.reshielded = sw.reshielded || '1'; putSwap(sw); }
      else throw new Error('swap produced no ' + sw.toCode + ' yet — Check to retry');
    } else {
      st('shielding ' + fmt(avail) + ' ' + sw.toCode + ' privately…');
      sw.hashes = { ...(sw.hashes || {}), reshieldPending: 1 }; putSwap(sw);  // persist intent BEFORE the deposit so a crash adopts rather than re-deposits
      const h = await depositAsBurner({ vaultContract: toVault }, kp, avail, st);
      sw.hashes = { ...(sw.hashes || {}), reshield: h }; sw.reshielded = avail.toString(); sw.received = fmt(avail); putSwap(sw); refresh().catch(() => {});
    }
  }
  await bridgeTeardown(sw, kp);                                       // close trustlines + return the leftover XLM buffer to the sponsor (funded-balance-guarded)
  sw.state = 'done'; putSwap(sw); refresh().catch(() => {});
}
// Cancel a reshield-swap that never took user funds (only the sponsor's buffer) — merge the burner back to the sponsor
// and close the order. REFUSES if the burner holds USDC or has already swapped (those hold YOUR funds → use Check/Key).
async function cancelXSwap(i) {
  const sw = loadSwaps().find((x) => x.index === i && x.dir === 'xswap'); if (!sw) return;
  if (proving) return toast('A swap is in progress — wait for it to finish');   // never race a live drive (teardown vs unshield/swap)
  try {
    const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon); const kp = await ephKp(sw.index);
    const acc = await server.loadAccount(kp.publicKey()).catch(() => null);
    const nat = acc ? xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0') : 0n;
    const srcTok = acc ? xlmToStroops((((acc.balances || []).find((b) => b.asset_code === sw.srcAsset && b.asset_issuer === sw.srcIssuer)) || {}).balance || '0') : 0n;
    const srcHeld = sw.srcNative ? (nat > XSWAP_KEEP ? nat - XSWAP_KEEP : 0n) : srcTok;   // CRITICAL: native-source funds live in the native balance ABOVE the gas buffer — the old USDC-only check missed them
    const anyNonNative = acc ? (acc.balances || []).some((b) => b.asset_type !== 'native' && Number(b.balance) > 0) : false;
    // refuse if the burner holds (or ever received) YOUR funds — a CONFIRMED unshield means the notes are already spent, so a merge-to-sponsor here would be permanent loss
    if (sw.swapped || sw.reshielded || srcHeld > 0n || anyNonNative || (sw.hashes && sw.hashes.unshield)) return toast('This wallet holds your funds — tap Check to finish it (don’t cancel)');
    toast('Cancelling…');
    await bridgeTeardown(sw, kp);                                       // safe ONLY when nothing was unshielded: closes the empty trustline + returns the untouched 2.5 buffer to the sponsor
    removeSwap(sw.index); toast('Cancelled — one-time wallet returned to the sponsor', 3000); // burner gone → drop the dead order card
  } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
}
async function resumeSwap(i) {
  if (proving) return; const sw = loadSwaps().find((x) => x.index === i); if (!sw) return; proving = true;
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide'); $('.ov-title') && ($('.ov-title').textContent = sw.xswap ? 'Resuming convert' : 'Resuming swap'); ov.classList.add('show');
  try { await (sw.xswap ? _driveXSwap : driveSwap)(sw, (m) => ($('#ovStatus').textContent = m)); $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide'); $('#ovDoneMsg').textContent = sw.xswap ? (sw.state === 'done' ? 'Converted to private XLM ✓' : 'Resumed — Check again if needed.') : 'Resumed — finish from the order card.'; }
  catch (e) { ovFail(e.message); }
  finally { proving = false; renderSwaps(); }
}
async function revealSwapKey(i) { const kp = await ephKp(i); try { await navigator.clipboard.writeText(kp.secret()); toast('Backup key copied. Import it into any Stellar wallet to recover these funds.'); } catch { toast(kp.secret()); } }
// Recovery if the order card is lost (cleared storage / new device): re-derive burner indices and re-add
// any that still hold funds on-chain. The key is always re-derivable from the seed — this just finds WHICH
// indices were used so the user can tap Key to sweep them.
async function scanLostBurners() {
  if (!wallet || proving) return; proving = true; toast('Scanning for recoverable burners…');
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const have = new Set(loadSwaps().map((s) => s.index)); let found = 0;
  try {
    for (let i = 0; i < 40; i++) {
      const kp = await ephKp(i); let acct = null;
      try { acct = await server.loadAccount(kp.publicKey()); } catch (e) {}
      if (acct && !have.has(i)) { putSwap({ index: i, ephG: kp.publicKey(), vaultContract: A().contract, fromAsset: 'XLM', toCode: '?', toIssuer: null, swapAmt: '0', unshieldAmt: '0', slippageBps: 100, state: 'recovered', hashes: {}, ts: Date.now() }); found++; }
    }
  } finally { proving = false; }
  toast(found ? `Found ${found} recoverable burner(s) — tap Key to sweep` : 'No recoverable burners found');
}
// Finish: send the swapped asset to a destination YOU control, then burn the burner (reclaim reserves to it).
async function finishSwap(i) {
  if (proving) return; const sw = loadSwaps().find((x) => x.index === i); if (!sw) return;
  const sdk = window.StellarSdk;
  const Y = ((await promptSheet({ title: 'Withdraw ' + sw.toCode, label: 'To Stellar address', placeholder: 'G…', hint: `The address must already accept ${sw.toCode}. Leftover XLM is returned there too, then the one-time wallet closes for good.`, button: 'Withdraw & close' })) || '').trim();
  if (!Y) return; if (!sdk.StrKey.isValidEd25519PublicKey(Y)) return toast('That is not a valid Stellar address');
  const dest0 = destAssetOf(sw);
  if (Y === (await ephKp(i)).publicKey()) return toast('That is the one-time wallet itself — enter YOUR wallet');
  try {
    const yAcct = await new sdk.Horizon.Server(CFG.horizon).loadAccount(Y);
    if (dest0.issuer && !(yAcct.balances || []).some((b) => b.asset_code === sw.toCode && b.asset_issuer === sw.toIssuer)) return toast(`That address needs a ${sw.toCode} trustline first`);
  } catch (e) { return toast('That address is not an active Stellar account'); }
  proving = true; const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide'); $('.ov-title') && ($('.ov-title').textContent = 'Withdraw & burn'); ov.classList.add('show');
  const st = (m) => ($('#ovStatus').textContent = m);
  try {
    st('withdrawing and burning the burner…');
    const kp = await ephKp(i); const server = new sdk.Horizon.Server(CFG.horizon);
    const acct = await server.loadAccount(kp.publicKey()); const dest = destAssetOf(sw); const bal = destBalanceOf(acct, sw);
    const ops = [];
    if (dest.issuer) { // send the swapped asset out, drop trustline, then merge leftover XLM to Y
      if (Number(bal) > 0) ops.push(sdk.Operation.payment({ destination: Y, asset: dest, amount: bal }));
      ops.push(sdk.Operation.changeTrust({ asset: dest, limit: '0' }));
    }
    ops.push(sdk.Operation.accountMerge({ destination: Y }));
    await submitEph(kp, ops);
    sw.state = 'done'; putSwap(sw);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide'); $('#ovDoneMsg').innerHTML = `${bal} ${sw.toCode} sent to ${Y.slice(0, 6)}…${Y.slice(-4)} · burner closed.`;
  } catch (e) { ovFail((e.message || '') + ' — your funds are safe in the one-time wallet; use Check or Backup key.'); }
  finally { proving = false; renderSwaps(); }
}
// ---- live quote + asset picker (DeFi swap front-end) ----
const fmtAmt = (s) => { const n = Number(s); return isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 6 : n < 10 ? 4 : 2 }) : s; }; // one precision policy: 2dp, 4dp under 10, 6dp under 1
function scheduleQuote() { clearTimeout(swapState.qtimer); swapState.qtimer = setTimeout(liveQuote, 350); }
async function liveQuote() {
  const amtStr = ($('#swapAmount') ? $('#swapAmount').value || '' : '').trim();
  const recvEl = $('#swapRecvAmount'), det = $('#swapDetails'), btn = $('#swapBtn'); if (!recvEl) return;
  if (!swapState.toCode || !amtStr || !(Number(amtStr) > 0)) { recvEl.textContent = '0'; recvEl.classList.remove('quoting'); det && det.classList.add('hide'); if (btn) btn.disabled = true; swapState.quote = null; return; }
  const seq = ++swapState.seq; recvEl.classList.add('quoting'); recvEl.textContent = '…';
  try {
    const sdk = window.StellarSdk;
    const srcSym = A().label;                                          // quote FROM the active vault (XLM forward-swap, or USDC→XLM reshield)
    const srcAsset = A().native ? sdk.Asset.native() : asAsset({ native: false, code: A().label, issuer: A().issuer });
    const dstAsset = swapState.toIssuer ? asAsset({ native: false, code: swapState.toCode, issuer: swapState.toIssuer }) : sdk.Asset.native();
    const [q, spot] = await Promise.all([quoteSwapG(srcAsset, dstAsset, amtStr), quoteSwapG(srcAsset, dstAsset, '1').catch(() => null)]);
    if (seq !== swapState.seq) return;          // ignore stale responses
    recvEl.classList.remove('quoting');
    if (!q || !q.destination_amount) { recvEl.textContent = 'no route'; det && det.classList.add('hide'); if (btn) btn.disabled = true; swapState.quote = null; return; }
    swapState.quote = q; recvEl.textContent = fmtAmt(q.destination_amount);
    const rate = Number(q.destination_amount) / Number(amtStr), slip = swapState.slippageBps || 100;
    const minRecv = stroopsToAmt(xlmToStroops(q.destination_amount) * BigInt(10000 - slip) / 10000n);
    let impact = 0; if (spot && spot.destination_amount) { const sr = Number(spot.destination_amount); if (sr > 0) impact = Math.max(0, (sr - rate) / sr * 100); }
    const hops = (q.path || []).length;
    const route = hops ? [srcSym, ...(q.path || []).map((p) => p.asset_type === 'native' ? 'XLM' : p.asset_code), swapState.toCode].join(' → ') + `  (${hops} hop${hops > 1 ? 's' : ''})` : srcSym + ' → ' + swapState.toCode + '  (direct)';
    $('#qRate') && ($('#qRate').textContent = `1 ${srcSym} = ${rate.toFixed(6)} ${swapState.toCode}`);
    const imp = $('#qImpact'); if (imp) { imp.textContent = impact.toFixed(2) + '%'; imp.className = 'dv mono ' + (impact > 5 ? 'bad' : impact > 1 ? 'warn' : ''); }
    $('#qMin') && ($('#qMin').textContent = minRecv + ' ' + swapState.toCode);
    $('#qRoute') && ($('#qRoute').textContent = route);
    $('#qSlip') && ($('#qSlip').textContent = (slip / 100) + '%');
    det && det.classList.remove('hide'); if (btn) btn.disabled = false;
  } catch (e) { if (seq === swapState.seq) { recvEl.classList.remove('quoting'); recvEl.textContent = '—'; if (btn) btn.disabled = true; } }
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); // domain is the only free-text field from the API
function assetRowHtml(a) {
  const mono = (a.code || '?').slice(0, 1).toUpperCase();
  const sub = a.domain ? esc(a.domain) : (a.issuer ? a.issuer.slice(0, 4) + '…' + a.issuer.slice(-4) : 'native'); // domain = the trust signal; falls back to issuer slice
  const rating = (a.rating != null && isFinite(+a.rating)) ? `<span class="ar">★${(+a.rating).toFixed(1)}</span>` : '';
  const icon = okIcon(a.icon); // only the allow-listed host; else monogram
  const avatar = icon ? `<img class="aimg" src="${esc(icon)}" alt="" data-mono="${esc(mono)}" loading="lazy" referrerpolicy="no-referrer">` : `<span class="amono">${esc(mono)}</span>`;
  return `<button class="assetrow" data-c="${esc(a.code)}" data-i="${esc(a.issuer || '')}">${avatar}<span class="ac">${esc(a.code)}</span><span class="ai">${sub}</span>${rating}</button>`;
}
function renderSwapPicker(list, xlist) {
  const el = $('#swapPickerList'); if (!el) return;
  let items = list || swapAssets;
  if (!list) {                                                              // default view: pin the sibling Veil pool(s) at the top — one-tap 'Keep private' targets
    const veil = Object.values(CFG.assets).filter((a) => a.label !== A().label).map((a) => ({ code: a.label, issuer: a.issuer || '', domain: 'Veil pool · keep private', native: !!a.native }));
    const seen = new Set(veil.map((v) => v.code + '|' + v.issuer));
    items = veil.concat((swapAssets || []).filter((a) => !seen.has((a.code) + '|' + (a.issuer || ''))));
  }
  let html = items.length ? items.map(assetRowHtml).join('') : '<div class="empty">No Stellar match — paste CODE:ISSUER</div>';
  if (xlist && xlist.length) html += '<div class="xdiv">Bridge to another chain →</div>' + xlist.map((t) => `<button class="assetrow" data-x="${esc(t.assetId)}"><span class="amono">${esc((t.symbol || '?').slice(0, 1).toUpperCase())}</span><span class="ac">${esc(t.symbol)}</span><span class="ai">${esc(chainName(t.blockchain))} · bridge</span></button>`).join(''); // cross-chain picks route to the reviewed Bridge engine
  el.innerHTML = html;
  el.querySelectorAll('.assetrow').forEach((b) => (b.onclick = () => (b.dataset.x ? pickCrossChain(b.dataset.x) : selectSwapAsset(b.dataset.c, b.dataset.i || null))));
  el.querySelectorAll('img.aimg').forEach((img) => (img.onerror = () => { const s = document.createElement('span'); s.className = 'amono'; s.textContent = img.getAttribute('data-mono') || '?'; img.replaceWith(s); })); // CSP-safe icon->monogram fallback (no inline onerror)
}
let niPending = null;
function pickCrossChain(assetId) { niPending = (_niTokens || []).find((t) => t.assetId === assetId) || null; closeSwapPicker(); niState.dir = 'out'; go('bridge'); } // hand off to the Bridge screen with the asset pre-selected
function openSwapPicker() { renderSwapPicker(); const p = $('#swapPicker'); if (p) p.classList.remove('hide'); const s = $('#swapSearch'); if (s) { s.value = ''; s.focus(); } }
function closeSwapPicker() { const p = $('#swapPicker'); if (p) p.classList.add('hide'); }
function selectSwapAsset(code, issuer) { swapState.toCode = code; swapState.toIssuer = issuer || null; const pill = $('#swapRecvAsset'); if (pill) pill.textContent = code; closeSwapPicker(); refreshSwapDest(); liveQuote(); }
// is the current receive asset one of Veil's own shielded pools (so it can be kept private)?
function targetVeilAsset() { return Object.values(CFG.assets).find((a) => a.label === swapState.toCode && ((a.native && !swapState.toIssuer) || a.issuer === swapState.toIssuer)); }
function setSwapDest(dest, quiet) {
  if (dest === 'private' && !targetVeilAsset()) dest = 'public';             // a non-Veil asset can't be kept private
  swapState.dest = dest;
  $('#destPrivate') && $('#destPrivate').classList.toggle('on', dest === 'private');
  $('#destPublic') && $('#destPublic').classList.toggle('on', dest === 'public');
  $('#swapPubWrap') && $('#swapPubWrap').classList.toggle('hide', dest !== 'public');
  const btn = $('#swapBtn'); if (btn) btn.textContent = dest === 'private' ? 'Review private swap' : 'Review swap & send';
  if (!quiet) liveQuote();
}
function refreshSwapDest() {                                                 // reconcile the destination toggle with the picked receive asset
  const veil = targetVeilAsset(), priv = $('#destPrivate');
  if (!veil) swapState.dest = 'public';                                      // external token ⇒ public only
  else if (!swapState.dest) swapState.dest = 'private';
  if (priv) { priv.classList.toggle('disabled', !veil); priv.disabled = !veil; }
  const sub = $('#destPrivSub'); if (sub) sub.textContent = veil ? ('reshield into the ' + swapState.toCode + ' pool') : 'no shielded pool for this asset';
  setSwapDest(swapState.dest, true);
}
function scheduleSearch() { clearTimeout(swapState.stimer); swapState.stimer = setTimeout(swapSearch, 350); }
async function swapSearch() {
  const q = ($('#swapSearch').value || '').trim();
  if (!q) return renderSwapPicker();
  try { const d = parseDest(q); return renderSwapPicker([{ code: d.code, issuer: d.issuer }]); } catch (e) {}
  const local = swapAssets.filter((a) => a.code.toLowerCase().includes(q.toLowerCase()));
  const xm = (_niTokens && q.length >= 2) ? _niTokens.filter((t) => t.blockchain !== 'stellar' && (t.symbol + ' ' + t.blockchain).toLowerCase().includes(q.toLowerCase())).slice(0, 8) : null; // cross-chain matches via NEAR Intents
  if (q.length < 2) return renderSwapPicker(local, xm);
  try {
    const r = await fetch(`https://api.stellar.expert/explorer/public/asset?search=${encodeURIComponent(q)}&sort=rating&order=desc&limit=12`).then((x) => x.ok ? x.json() : Promise.reject()); // rank by RATING, never raw volume (volume surfaces allowlist traps)
    const recs = ((r._embedded && r._embedded.records) || []).map((rec) => { const p = (rec.asset || '').split('-'); const ti = rec.tomlInfo || {}; return { code: p[0], issuer: p[1] || null, domain: rec.domain || null, rating: rec.rating && rec.rating.average, icon: okIcon(ti.image) }; }) // search icons live on per-asset domains -> okIcon drops them -> monogram
      .filter((a) => a.code && a.issuer && /^[A-Za-z0-9]{1,12}$/.test(a.code) && /^G[A-Z2-7]{55}$/.test(a.issuer));
    renderSwapPicker(recs.length ? recs : local, xm);
  } catch (e) { renderSwapPicker(local, xm); }
}
function setMaxSwap() {
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  const max = top2 > SWAP_ENVELOPE ? top2 - SWAP_ENVELOPE : 0n;
  if ($('#swapAmount')) { $('#swapAmount').value = stroopsToAmt(max); scheduleQuote(); }
}
// ---- asset discovery: SEP-42 directory, cached 24h, offline-safe ----
function normalizeAssetList(r) {
  const out = [], seen = new Set();
  for (const a of (r && r.assets) || []) {
    const code = a.code, issuer = a.issuer;
    if (!code || !issuer || code === 'XLM') continue;                       // skip native — it's the swap source
    if (!/^[A-Za-z0-9]{1,12}$/.test(code) || !/^G[A-Z2-7]{55}$/.test(issuer)) continue;
    if (seen.has(code)) continue; seen.add(code);                           // dedupe by code — keep the top-ranked occurrence (list is pre-ranked)
    out.push({ code, issuer, domain: a.domain || null, icon: okIcon(a.icon) });
  }
  return out;
}
function loadCachedAssets() {
  try {
    const o = JSON.parse(localStorage.getItem(ASSET_CACHE_KEY) || 'null');
    if (!o || !Array.isArray(o.assets)) return null;
    const v = o.assets.filter((a) => a && /^[A-Za-z0-9]{1,12}$/.test(a.code || '') && /^G[A-Z2-7]{55}$/.test(a.issuer || '')) // re-validate — a tampered cache can't inject
      .map((a) => ({ code: a.code, issuer: a.issuer, domain: typeof a.domain === 'string' ? a.domain : null, icon: okIcon(a.icon) })); // rebuild clean entries (sanitize icon host)
    return v.length ? v : null;
  } catch (e) { return null; }
}
function cacheFresh() {
  try { const o = JSON.parse(localStorage.getItem(ASSET_CACHE_KEY) || 'null'); return !!(o && o.ts && (Date.now() - o.ts) < ASSET_TTL); } catch (e) { return false; }
}
async function refreshAssetListIfStale() {
  if (cacheFresh()) return;                                                  // fresh cache already loaded into swapAssets
  try {
    const r = await fetch(ASSET_LIST_URL).then((x) => x.ok ? x.json() : Promise.reject());
    const norm = normalizeAssetList(r);
    if (!norm.length) return;
    swapAssets = norm;
    try { localStorage.setItem(ASSET_CACHE_KEY, JSON.stringify({ ts: Date.now(), assets: norm })); } catch (e) {}
    const p = $('#swapPicker');                                             // if the picker is open, refresh it in place
    if (p && !p.classList.contains('hide')) { const s = $('#swapSearch'); if (s && s.value.trim()) swapSearch(); else renderSwapPicker(); }
  } catch (e) { /* offline / blocked: keep the cached or seed list */ }
}
function initSwapScreen() {
  swapAssets = loadCachedAssets() || SWAP_FALLBACK.slice();                  // instant: cached directory (any age) or the seed list
  niGetTokens().catch(() => {});                                            // warm the 1-Click token list so search can surface cross-chain destinations
  renderSwaps();
  $('#swapPaySym') && ($('#swapPaySym').textContent = A().label);           // PAY side reflects the ACTIVE vault (not hardcoded XLM)
  $('#swapBal') && ($('#swapBal').textContent = fmt(lastShieldedBal) + ' ' + A().label);
  // default the receive asset to the SIBLING Veil pool (XLM↔USDC) so 'Keep private' works out of the box; the picker still opens the whole directory
  if (!swapState.toCode || swapState.toCode === A().label) { const sib = Object.values(CFG.assets).find((a) => a.label !== A().label); if (sib) { swapState.toCode = sib.label; swapState.toIssuer = sib.issuer || null; } }
  if ($('#swapRecvAsset')) { $('#swapRecvAsset').onclick = openSwapPicker; $('#swapRecvAsset').textContent = swapState.toCode || 'Select'; }
  renderSwapPicker();
  $('#destPrivate') && ($('#destPrivate').onclick = () => setSwapDest('private'));
  $('#destPublic') && ($('#destPublic').onclick = () => setSwapDest('public'));
  refreshSwapDest();
  $('#qSlip') && ($('#qSlip').textContent = (swapState.slippageBps / 100) + '%');
  liveQuote();
  refreshAssetListIfStale();                                                // background: fetch fresh directory if stale/missing
}

// ============ REVERSE PRIVATE SWAP — private ON-RAMP (external token -> burner swaps -> deposit shielded to YOU) ============
// Mirror of the forward swap, proven on testnet (client/reverse_spike.mjs). A one-time burner B is sponsored by the
// RELAYER (neutral counterparty — preserves privacy; the user's identity G-account never touches it), receives the
// user's TOKEN_X, swaps it to the active vault asset, then deposit()s it as a note OWNED by the user's shielded key.
// Burn returns the buffer + reserves to the sponsor (changeTrust 0 -> accountMerge — the order the spike proved works).
// v1: source = a NON-XLM token (XLM holders just use "Shield funds"). Honest privacy ceiling = same as forward.
const RS_BUFFER = '2.5';                // XLM spendable buffer the sponsor gives the burner; reclaimed on burn. MUST cover the MAINNET shield gas: depositAsBurner is a Soroban deposit costing ~1.4 XLM (NOT <<0.3 as on testnet) — 1 XLM underfunded the deposit for EVERY on-ramp. 2.5 covers gas + swap/close fees with margin.
const RS_FEE = 3000000n;               // on-ramp fee in vault-asset stroops (0.3). v1 charged on XLM-target on-ramps only (rides the close-merge to the sponsor; USDC-target fee = later, needs the sponsor to trust USDC). Tunable; must cover the burner's deposit gas.
let rsState = { fromCode: '', fromIssuer: null, stimer: null };
let _rsPoll = null;

// ---- reverse asset picker (SOURCE token) — reuses the shared discovery list + row renderer ----
function renderRsPicker(list) {
  const el = $('#rsPickerList'); if (!el) return;
  const items = (list || swapAssets);
  el.innerHTML = items.length ? items.map(assetRowHtml).join('') : '<div class="empty">No match — paste CODE:ISSUER</div>';
  el.querySelectorAll('.assetrow').forEach((b) => (b.onclick = () => selectRsAsset(b.dataset.c, b.dataset.i || null)));
  el.querySelectorAll('img.aimg').forEach((img) => (img.onerror = () => { const s = document.createElement('span'); s.className = 'amono'; s.textContent = img.getAttribute('data-mono') || '?'; img.replaceWith(s); }));
}
function openRsPicker() { renderRsPicker(); const p = $('#rsPicker'); if (p) p.classList.remove('hide'); const s = $('#rsSearch'); if (s) { s.value = ''; s.focus(); } }
function closeRsPicker() { const p = $('#rsPicker'); if (p) p.classList.add('hide'); }
function selectRsAsset(code, issuer) {
  if (!issuer) return toast('Pick a token with an issuer (XLM uses Shield funds)');
  rsState.fromCode = code; rsState.fromIssuer = issuer; const pill = $('#rsFromAsset'); if (pill) pill.textContent = code;
  closeRsPicker(); const b = $('#rsStartBtn'); if (b) b.disabled = false;
}
function rsScheduleSearch() { clearTimeout(rsState.stimer); rsState.stimer = setTimeout(rsSearch, 350); }
async function rsSearch() {
  const q = ($('#rsSearch').value || '').trim();
  if (!q) return renderRsPicker();
  try { const d = parseDest(q); if (d.issuer) return renderRsPicker([{ code: d.code, issuer: d.issuer }]); } catch (e) {}
  const local = swapAssets.filter((a) => a.code.toLowerCase().includes(q.toLowerCase()));
  if (q.length < 2) return renderRsPicker(local);
  try {
    const r = await fetch(`https://api.stellar.expert/explorer/public/asset?search=${encodeURIComponent(q)}&sort=rating&order=desc&limit=12`).then((x) => x.ok ? x.json() : Promise.reject());
    const recs = ((r._embedded && r._embedded.records) || []).map((rec) => { const p = (rec.asset || '').split('-'); const ti = rec.tomlInfo || {}; return { code: p[0], issuer: p[1] || null, domain: rec.domain || null, rating: rec.rating && rec.rating.average, icon: okIcon(ti.image) }; })
      .filter((a) => a.code && a.issuer && /^[A-Za-z0-9]{1,12}$/.test(a.code) && /^G[A-Z2-7]{55}$/.test(a.issuer));
    renderRsPicker(recs.length ? recs : local);
  } catch (e) { renderRsPicker(local); }
}

// ---- engine ----
async function quoteRsSwap(srcAsset, destAsset, amtStr) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const r = await server.strictSendPaths(srcAsset, amtStr, [destAsset]).call(); // TOKEN_X -> vault asset (XLM or USDC)
  return (r.records && r.records[0]) ? r.records[0] : null;
}
// ask the relayer (neutral sponsor S) to build a sponsorship bootstrap for burner B: create + buffer + the needed
// trustlines (source token, and the vault asset when it's non-native, e.g. USDC). Returns { xdr: S-signed envelope,
// sponsor: S }, all reserves sponsored by S. We co-sign with B, then submit. `trustlines` = [{code, issuer}, ...].
async function rsSponsor(bPub, trustlines, buffer, opts) {
  const payload = { burner: bPub, trustlines, buffer: buffer || RS_BUFFER };
  if (opts && opts.persistent) payload.persistent = true;            // persistent deposit-G path: no S-create/gift, grant tracked for the reserve sweep
  const r = await fetch(CFG.relayer + '/sponsor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    .then((x) => x.json()).catch(() => ({ error: 'relayer offline' }));
  if (!r || r.error) throw new Error('sponsor: ' + ((r && r.error) || 'no response'));
  if (r.noop) return r;                                              // dedup: B already trusts the asset — nothing to submit
  if (!r.xdr || !r.sponsor) throw new Error('sponsor: bad relayer response');
  return r;
}
// deposit `amount` (already on the burner as XLM) into the vault as a note OWNED by the USER (ak), funded+signed by B.
async function depositAsBurner(sw, kp, amount, st) {
  const sdk = window.StellarSdk; const server = new sdk.rpc.Server(CFG.rpc);
  const sb = (hex) => sdk.xdr.ScVal.scvBytes(Uint8Array.from((hex || '').match(/../g)?.map((h) => parseInt(h, 16)) || []));
  const blinding = randBig() % FR, label = 0n, ak = wallet.akBig;
  const enc = nc.encryptNote({ amount, blinding, label }, wallet.encPkHex); // owned by + discoverable by the USER
  const source = await server.getAccount(kp.publicKey());
  const contract = new sdk.Contract(sw.vaultContract);
  const op = contract.call('deposit',
    sdk.Address.fromString(kp.publicKey()).toScVal(), sdk.nativeToScVal(amount, { type: 'i128' }),
    sb(hex32(ak)), sb(hex32(blinding)), sb(hex32(label)), sb(enc));
  let tx = new sdk.TransactionBuilder(source, { fee: '2000000', networkPassphrase: sdk.Networks.PUBLIC }).addOperation(op).setTimeout(60).build();
  tx = await server.prepareTransaction(tx); tx.sign(kp); // from == source == burner => envelope sig covers require_auth
  return await submitAndConfirm(server, tx, st || (() => {}));
}
// Per-swap in-flight lock — the poller (rsPoll) AND manual Check/start can fire driveReverse on the same order;
// without this they could double-swap or double-deposit. Coarse `proving` would wrongly block the forward UI.
const _rsBusy = new Set();
async function driveReverse(sw, st) {
  if (_rsBusy.has(sw.index)) return;
  _rsBusy.add(sw.index);
  try { await _driveReverse(sw, st || (() => {})); } finally { _rsBusy.delete(sw.index); }
}
// Idempotent + BALANCE-DRIVEN state machine: sponsor -> (swap any TOKEN_X present) -> deposit everything above the
// recorded buffer as a USER note -> burn once no TOKEN_X dust remains. Re-entrant: handles split/late transfers,
// Horizon lag, and resume-after-crash without double-spending (each money op gated on live on-chain balance + a flag).
async function _driveReverse(sw, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(sw.index); const bPub = kp.publicKey();
  const srcAsset = new sdk.Asset(sw.srcCode, sw.srcIssuer);
  const vaultAsset = sw.toNative ? sdk.Asset.native() : new sdk.Asset(sw.toAsset, sw.toIssuer); // deposit target = active vault asset
  const sameAsset = (sw.srcCode === sw.toAsset && (sw.srcIssuer || null) === (sw.toIssuer || null)); // source already IS the vault asset -> no swap
  const acctOf = async () => { try { return await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  const srcBal = (acc) => { const b = (acc.balances || []).find((x) => x.asset_code === sw.srcCode && x.asset_issuer === sw.srcIssuer); return b ? xlmToStroops(b.balance) : 0n; };
  const natBal = (acc) => { const b = (acc.balances || []).find((x) => x.asset_type === 'native'); return b ? xlmToStroops(b.balance) : 0n; };

  let a = await acctOf();
  if (!a) {                                                            // STEP 0: relayer-sponsored bootstrap
    st('creating your one-time deposit address…');
    const tls = [{ code: sw.srcCode, issuer: sw.srcIssuer }];          // source-token trustline (always; v1 source is non-XLM)
    if (!sw.toNative && !sameAsset) tls.push({ code: sw.toAsset, issuer: sw.toIssuer }); // + vault-asset trustline (e.g. USDC) to hold the swap output
    const sp = await rsSponsor(bPub, tls);
    sw.sponsorG = sp.sponsor; putSwap(sw);
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp); // B co-signs changeTrust(s) + endSponsoring
    try { await server.submitTransaction(tx); }
    catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !a; i++) { await sleep(2000); a = await acctOf(); }
    if (!a) throw new Error('address not live yet — use Check on the order');
    sw.buffer = natBal(a).toString();                                  // the sponsor's XLM buffer (= B's starting balance) — returned on burn
    sw.state = 'awaiting'; putSwap(sw);
  }
  if (!sw.buffer) sw.buffer = xlmToStroops(RS_BUFFER).toString();      // recovery fallback if bootstrap predated this field
  const BUF = BigInt(sw.buffer);
  // shieldable vault-asset amount on B: for XLM, native above the buffer; for USDC, the whole USDC balance (buffer is separate XLM)
  const vbal = (acc) => sw.toNative ? (natBal(acc) - BUF) : (() => { const b = (acc.balances || []).find((x) => x.asset_code === sw.toAsset && x.asset_issuer === sw.toIssuer); return b ? xlmToStroops(b.balance) : 0n; })();
  const settled = sw.toNative ? 100000n : 0n;                          // post-deposit "drained" threshold (native keeps a gas-dust margin)

  const recv = srcBal(a);                                              // STEP 1: turn any source token into the vault asset (re-entrant)
  if (recv > 0n) {
    sw.pendingDeposit = true; sw.state = 'swapped'; putSwap(sw);       // persist intent BEFORE the swap — a crash after it lands still enters STEP 2 (balance-checked), so the swapped asset can never strand un-shielded
    if (!sameAsset) {
      st('swapping ' + sw.srcCode + ' → ' + sw.toAsset + '…');
      const sendAmt = stroopsToAmt(recv);
      const q = await quoteRsSwap(srcAsset, vaultAsset, sendAmt);
      if (!q) { st('no route for ' + sw.srcCode + ' → ' + sw.toAsset + ' yet — will retry (recover via Key if it persists)'); return; } // don't throw: stay recoverable, retry next pass
      const bps = sw.slippageBps || 150;                              // wider default than the forward swap (1.5%) — sources can be illiquid; configurable per order
      const destMin = stroopsToAmt(xlmToStroops(q.destination_amount) * BigInt(10000 - bps) / 10000n); // slippage floor, integer
      const pathAssets = (q.path || []).map((p) => p.asset_type === 'native' ? sdk.Asset.native() : new sdk.Asset(p.asset_code, p.asset_issuer));
      await submitEph(kp, [sdk.Operation.pathPaymentStrictSend({ sendAsset: srcAsset, sendAmount: sendAmt, destination: bPub, destAsset: vaultAsset, destMin, path: pathAssets })]);
      for (let i = 0; i < 8; i++) { a = await acctOf(); if (vbal(a) > 0n) break; await sleep(1500); } // wait for the vault-asset output to land (Horizon lag)
    } else { a = await acctOf(); }                                     // source already IS the vault asset -> deposit it directly, no swap
  } else if (!sw.pendingDeposit && !sw.deposited && vbal(a) <= 0n) {
    if (sw.state !== 'awaiting') { sw.state = 'awaiting'; putSwap(sw); } st('waiting for your ' + sw.srcCode + '…'); return; // nothing arrived yet (already-deposited orders fall through; they wait on the user to Close)
  }

  a = await acctOf();                                                  // STEP 2: shield the vault-asset (minus the on-ramp fee) as a USER note
  const fee = sw.toNative ? RS_FEE : 0n;                               // v1: fee on XLM-target on-ramps only (rides the close-merge to the sponsor)
  if (sw.pendingDeposit || vbal(a) > fee + settled) {                  // BALANCE-DRIVEN entry — enters even if the pendingDeposit flag was lost to a crash after the swap landed
    const gross = vbal(a);
    if (sw.depositing && gross <= fee + settled) {                     // a deposit was in-flight and landed (only the reserved fee/dust remains) -> finalize, NEVER re-deposit the fee (fixes the bounded double-deposit)
      sw.depositing = false; sw.pendingDeposit = false; sw.feeOwed = (BigInt(sw.feeOwed || '0') + fee).toString(); sw.state = 'shielded'; putSwap(sw); refresh().catch(() => {}); st('shielded ✓'); return;
    }
    if (gross <= 0n) { st('confirming swap…'); return; }               // output not landed yet — keep pendingDeposit, retry next pass
    const depAmt = gross > fee ? gross - fee : gross;                  // a swap too small to cover the fee isn't charged
    const charged = gross > fee ? fee : 0n;
    st('shielding ' + fmt(depAmt) + ' ' + sw.toAsset + ' into your balance…');
    sw.depositing = true; putSwap(sw);                                // persist intent BEFORE the (non-idempotent, fresh-blinding) deposit
    let h; try { h = await depositAsBurner(sw, kp, depAmt, (m) => st(m)); }
    catch (e) { if (/TIMEOUT/i.test(String(e.message || ''))) { st('shield submitted — confirming…'); return; } throw e; } // TIMEOUT: the deposit likely landed; keep `depositing` set so the balance-driven retry adopts it (the gross check disambiguates — never a double-deposit)
    sw.hashes = { ...(sw.hashes || {}), deposit: h }; sw.deposited = (BigInt(sw.deposited || '0') + depAmt).toString();
    sw.feeOwed = (BigInt(sw.feeOwed || '0') + charged).toString();    // undeposited fee stays on B -> reclaimed by the sponsor at close (native rides the merge)
    sw.depositing = false; sw.pendingDeposit = false; sw.state = 'shielded'; putSwap(sw);
    for (let i = 0; i < 8; i++) { a = await acctOf(); if (a && vbal(a) <= BigInt(sw.feeOwed) + settled) break; await sleep(1500); } // wait for the deposit to reflect (the reserved fee remains on B by design)
    refresh().catch(() => {});                                         // rediscover the new shielded note (enc'd to self)
  }
  // Closing the burner (changeTrust 0 + accountMerge -> sponsor) is an EXPLICIT user action (finishReverse / "Close
  // & reclaim"), NOT automatic — so split/late transfers to the same one-time address keep auto-swapping + shielding
  // until the user closes it, and a burn-submit hiccup can never finalize the order behind the user's back.
}
// Explicit close: shield any stray surplus, then burn the burner (changeTrust 0 -> merge) returning reserves+buffer to the sponsor.
async function finishReverse(i) {
  const sw = loadSwaps().find((x) => x.index === i); if (!sw) return;
  if (sw.state === 'done') return toast('Already closed');
  if (_rsBusy.has(sw.index)) return toast('Busy — try again in a moment');
  _rsBusy.add(sw.index);
  try {
    const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
    const kp = await ephKp(sw.index); const bPub = kp.publicKey();
    const sameAsset = (sw.srcCode === sw.toAsset && (sw.srcIssuer || null) === (sw.toIssuer || null));
    const natBal = (acc) => { const b = (acc.balances || []).find((x) => x.asset_type === 'native'); return b ? xlmToStroops(b.balance) : 0n; };
    const bal = (acc, code, iss) => { const b = (acc.balances || []).find((x) => x.asset_code === code && x.asset_issuer === iss); return b ? xlmToStroops(b.balance) : 0n; };
    let a; try { a = await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) { sw.state = 'done'; putSwap(sw); return toast('Closed'); } throw e; }
    if (!sameAsset && bal(a, sw.srcCode, sw.srcIssuer) > 0n) return toast('Still holds ' + sw.srcCode + ' — hit Check first');
    const BUF = BigInt(sw.buffer || xlmToStroops(RS_BUFFER).toString());
    const feeOwed = BigInt(sw.feeOwed || '0');                        // reserved for the sponsor — not shielded to the user
    // shield the user's un-deposited vault asset (beyond the reserved fee) to YOU before closing; the fee stays for the sponsor
    const left = (sw.toNative ? (natBal(a) - BUF) : bal(a, sw.toAsset, sw.toIssuer)) - feeOwed;
    const floor = sw.toNative ? 1000000n : 0n; // native: only sweep >0.1 XLM surplus; USDC: any positive
    if (left > floor) {
      toast('Shielding leftover ' + fmt(left) + ' ' + sw.toAsset + '…');
      const h = await depositAsBurner(sw, kp, left, () => {});
      sw.hashes = { ...(sw.hashes || {}), deposit2: h }; sw.deposited = (BigInt(sw.deposited || '0') + left).toString(); putSwap(sw);
      for (let k = 0; k < 8; k++) { a = await server.loadAccount(bPub); const lv = (sw.toNative ? (natBal(a) - BUF) : bal(a, sw.toAsset, sw.toIssuer)) - feeOwed; if (lv <= (sw.toNative ? 100000n : 0n)) break; await sleep(1500); }
      refresh().catch(() => {});
    }
    a = await server.loadAccount(bPub);                              // fresh view right before building the close tx
    if ((a.balances || []).some((b) => b.asset_type !== 'native' && Number(b.balance) > 0)) return toast('Still settling a balance — tap Close again in a moment'); // never submit a merge that would fail on a leftover sub-entry
    toast('Closing address…');
    const ops = [];                                                   // close every (now-empty) non-native trustline (source + vault asset), then merge
    for (const b of (a.balances || [])) { if (b.asset_type !== 'native') ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
    ops.push(sdk.Operation.accountMerge({ destination: sw.sponsorG || bPub }));
    const r = await submitEph(kp, ops); sw.hashes = { ...(sw.hashes || {}), burn: r.hash }; sw.state = 'done'; putSwap(sw);
    toast('Closed ✓ reserves returned');
  } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
  finally { _rsBusy.delete(sw.index); }
}
async function startReverseSwap() {
  if (!wallet || proving) return;
  if (!rsState.fromCode || !rsState.fromIssuer) return toast('Choose the token you will send');
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const sw = { dir: 'in', index: idx, ephG: kp.publicKey(), vaultContract: A().contract, toAsset: A().label, toIssuer: A().issuer || null, toNative: !!A().native, srcCode: rsState.fromCode, srcIssuer: rsState.fromIssuer, slippageBps: 150, state: 'new', hashes: {}, ts: Date.now() };
  putSwap(sw);
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide');
  $('.ov-title') && ($('.ov-title').textContent = 'Private on-ramp');
  $('#ovTo').className = 'v'; $('#ovTo').textContent = 'shielded ' + A().label; $('#ovAmt').className = 'v'; $('#ovAmt').textContent = sw.srcCode;
  ov.classList.add('show'); const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await driveReverse(sw, st);                                         // sponsors the burner, then returns at 'awaiting'
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `Send your <b>${esc(sw.srcCode)}</b> to the one-time address in <b>Orders</b> below.<br/>Veil auto-swaps it to ${esc(A().label)} and shields it into your balance — no link to you.`;
    rsPoll();
  } catch (e) { if (sw.state === 'new') { sw.state = 'failed'; putSwap(sw); } ovFail(e.message); }
  finally { proving = false; }
}
async function checkReverse(i) {
  const sw = loadSwaps().find((x) => x.index === i); if (!sw) return;
  if (sw.state === 'done') return toast('Already closed'); // never re-bootstrap a closed order
  toast('Checking…'); try { await driveReverse(sw, (m) => toast(m, 1600)); toast(sw.state === 'shielded' ? 'Shielded ✓ — Close to reclaim' : sw.state === 'done' ? 'Closed ✓' : 'Status: ' + sw.state); rsPoll(); }
  catch (e) { toast((e.message || '').slice(0, 90), 4500); }
}
const RS_INFLIGHT = ['new', 'awaiting', 'swapped'];  // must keep progressing -> poll fast
const RS_WATCH = ['shielded'];                        // open address watched for FURTHER transfers (auto "shield more"), idle-bounded
const RS_ACTIVE = [...RS_INFLIGHT, ...RS_WATCH];
let _rsIdle = 0;
const _rsSnap = () => JSON.stringify(loadSwaps().filter((s) => s.dir === 'in').map((s) => [s.index, s.state, s.deposited || '0']));
function rsPoll() {
  clearTimeout(_rsPoll); _rsIdle = 0;
  const run = async () => {
    const before = _rsSnap();
    for (const sw of loadSwaps().filter((s) => s.dir === 'in' && RS_ACTIVE.includes(s.state))) {
      try { await driveReverse(sw); } catch (e) { console.log('[rs]', sw.index, e.message); }
    }
    _rsIdle = (_rsSnap() === before) ? _rsIdle + 1 : 0;               // reset whenever anything changed (a new transfer auto-shielded)
    const inflight = loadSwaps().some((s) => s.dir === 'in' && RS_INFLIGHT.includes(s.state));
    const watching = loadSwaps().some((s) => s.dir === 'in' && RS_WATCH.includes(s.state));
    // keep polling while work is in flight, or while watching open addresses but stop after ~5 min idle (Check resumes)
    if (inflight || (watching && _rsIdle < 38)) _rsPoll = setTimeout(run, 8000);
  };
  _rsPoll = setTimeout(run, 6000);
}
function initOnrampScreen() {
  renderSwaps(); renderRsPicker();
  document.querySelectorAll('#rsTargetChips .xchip').forEach((c) => { c.classList.toggle('on', c.dataset.rst === A().label); c.onclick = () => { if (c.dataset.rst !== A().label) switchAsset(c.dataset.rst); }; }); // shield TARGET vault chips — switchAsset live-updates every .js-asset label + refreshes; startReverseSwap targets A()
  if (rsState.fromCode && $('#rsFromAsset')) $('#rsFromAsset').textContent = rsState.fromCode;
  const b = $('#rsStartBtn'); if (b) b.disabled = !rsState.fromCode;
  if (loadSwaps().some((s) => s.dir === 'in' && RS_ACTIVE.includes(s.state))) rsPoll();
}

// ============ ORDER CARD SYSTEM — one canonical card for every order type ============
// Anatomy: title + quiet meta | status dot | '⋯' menu (advanced/dangerous) — then stepper/extra — then <=2 buttons.
// Raw one-time-wallet addresses never appear on the card; 'Copy address' lives in the menu (deposit addresses that the
// user must PAY are the exception — they render in a .brdep block because they're load-bearing).
const shortG = (g) => (g || '').slice(0, 4) + '…' + (g || '').slice(-4);
const KEY_ITEM = () => ({ act: 'key', label: 'Backup key', hint: 'Reveals the raw secret — full control of this wallet', danger: 1, confirm: 1 });
function orderCard({ i, title, meta = '', status, tone = '', stepper = '', extra = '', primary = null, secondary = null, menu = [] }) {
  const btn = (a, g) => `<button class="btn sm${g ? ' ghost' : ''}" data-act="${a.act}" data-i="${i}">${a.label}</button>`;
  const om = menu.length ? `<div class="omenu"><button class="omenu-btn" data-omenu aria-haspopup="menu" aria-expanded="false" aria-label="More actions"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button><div class="omenu-pop hide" role="menu">${menu.map((a) => `<button role="menuitem" class="omenu-it${a.danger ? ' danger' : ''}" data-act="${a.act}" data-i="${i}"${a.confirm ? ' data-confirm="1"' : ''}${a.v ? ` data-v="${esc(a.v)}"` : ''}>${a.label}${a.hint ? `<small>${a.hint}</small>` : ''}</button>`).join('')}</div></div>` : '';
  return `<div class="ocard"><div class="ocard-top"><div class="ocard-m"><b>${title}</b>${meta ? `<small>${meta}</small>` : ''}</div><span class="statusline ${tone}"><i></i>${status}</span>${om}</div>${stepper}${extra}${primary || secondary ? `<div class="ocard-acts">${secondary ? btn(secondary, 1) : ''}${primary ? btn(primary) : ''}</div>` : ''}</div>`;
}
// one document-level controller (capture phase): menu open/close, outside-click, tap-again-to-confirm on dangerous items
document.addEventListener('click', (e) => {
  const it = e.target.closest && e.target.closest('.omenu-it[data-confirm]');
  if (it && !it.dataset.armed) {                                       // dangerous item: first tap arms, second tap (within 3s) fires
    it.dataset.armed = '1';
    const h = it.querySelector('small') || it.appendChild(document.createElement('small'));
    it.dataset.hint = h.textContent; h.textContent = 'Tap again to confirm';
    setTimeout(() => { delete it.dataset.armed; const h2 = it.querySelector('small'); if (h2 && it.dataset.hint != null) h2.textContent = it.dataset.hint; }, 3000);
    e.stopImmediatePropagation(); e.preventDefault(); return;
  }
  const trig = e.target.closest && e.target.closest('[data-omenu]');
  document.querySelectorAll('.omenu-pop').forEach((p) => { if (!trig || p.previousElementSibling !== trig) { p.classList.add('hide'); if (p.previousElementSibling) p.previousElementSibling.setAttribute('aria-expanded', 'false'); } });
  if (trig) { const pop = trig.nextElementSibling; const nowHidden = pop.classList.toggle('hide'); trig.setAttribute('aria-expanded', String(!nowHidden)); }
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.omenu-pop').forEach((p) => { p.classList.add('hide'); if (p.previousElementSibling) p.previousElementSibling.setAttribute('aria-expanded', 'false'); }); });
// Enter submits the screen's primary action (skips pickers/sheets, which handle their own keys)
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target || e.target.tagName !== 'INPUT' || e.target.closest('.picker')) return;
  const scr = e.target.closest('.screen'); if (!scr) return;
  const b = scr.querySelector('.btn:not(.ghost):not(:disabled):not(.hide):not(.sm)'); if (b) { e.preventDefault(); b.click(); }
});
// render diff-guard: a poll tick that changes nothing touches nothing (no flicker, no eaten taps)
function setList(el, html) { if (!el) return false; if (el._veilHtml === html) return false; el._veilHtml = html; el.innerHTML = html; return true; }
// brass dot on a nav tab while that tab has an order in flight
function updateNavDots() {
  if (!wallet) return; const a = loadSwaps();
  const dot = (go, on) => { const b = document.querySelector(`#nav button[data-go="${go}"]`); if (b) b.classList.toggle('pending', !!on); };
  dot('exchange', a.some((s) => (!['lend', 'borrow', 'bridge', 'in'].includes(s.dir) && !['done', 'recovered', 'failed'].includes(s.state)) || (s.dir === 'in' && !['done', 'failed'].includes(s.state) && s.state !== 'shielded')));
  dot('earn', a.some((s) => s.dir === 'lend' && (LD_ACTIVE.includes(s.state) || s.state === 'withdrawing')));
  dot('borrow', a.some((s) => s.dir === 'borrow' && (BO_ACTIVE.includes(s.state) || s.state === 'repaid')));
  dot('bridge', a.some((s) => s.dir === 'bridge' && BR_ACTIVE.includes(s.state)));
}

async function renderSwaps() {
  if (!wallet) return;
  const a = loadSwaps();
  const fel = $('#swapList'), rel = $('#rsList');
  const fwd = a.filter((s) => !['in', 'lend', 'bridge', 'borrow'].includes(s.dir));
  const rev = a.filter((s) => s.dir === 'in');
  const c1 = setList(fel, fwd.length ? fwd.map((s) => s.dir === 'xswap' ? xswapCardHtml(s) : fwdCardHtml(s)).join('') : '<div class="empty"><b>No swaps yet</b><small>Private swaps run through one-time wallets and appear here.</small></div>');
  const c2 = setList(rel, rev.length ? rev.map(rsCardHtml).join('') : '<div class="empty"><b>No on-ramps yet</b><small>Shield an outside token and it shows up here.</small></div>');
  if (c1 || c2) document.querySelectorAll('#swapList button[data-act], #rsList button[data-act]').forEach((b) => (b.onclick = () => {
    const i = +b.dataset.i, act = b.dataset.act;
    if (act === 'key') revealSwapKey(i); else if (act === 'resume') resumeSwap(i); else if (act === 'finish') finishSwap(i);
    else if (act === 'cancelx') cancelXSwap(i);
    else if (act === 'dismissx') removeSwap(i);
    else if (act === 'check') checkReverse(i);
    else if (act === 'closers') finishReverse(i);
    else if (act === 'copyaddr') { const s = loadSwaps().find((x) => x.index === i); if (s) { navigator.clipboard && navigator.clipboard.writeText(s.ephG); toast('Address copied'); } }
  }));
  updateNavDots();
}
function xswapCardHtml(sw) {                                            // unified convert card: SRC → private TARGET (reshield) OR SRC → public TARGET
  const pub = sw.dest === 'public';
  const to = sw.toCode || 'XLM';
  const L = { new: ['Starting…', 'live'], funding: ['Preparing…', 'live'], funded: ['Swapping…', 'live'], swapped: [pub ? 'Paying out…' : 'Shielding…', 'live'], done: [pub ? 'Sent ✓' : 'Converted ✓', 'ok'], failed: ['Failed', 'bad'] };
  const [status, tone] = L[sw.state] || ['Working…', 'live'];
  const title = `${esc(sw.srcAsset)} → ${pub ? '' : 'private '}${esc(to)}${sw.received ? ' · ' + esc(sw.received) : ''}`;
  if (sw.state === 'done') return orderCard({ i: sw.index, title, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' } });
  if (sw.state === 'failed') return orderCard({ i: sw.index, title, status, tone, secondary: { act: 'cancelx', label: 'Dismiss' }, menu: [KEY_ITEM()] });
  return orderCard({ i: sw.index, title, status, tone, secondary: { act: 'resume', label: 'Check' }, menu: [KEY_ITEM(), { act: 'cancelx', label: 'Cancel order', confirm: 1, hint: 'Stops this convert' }] });
}
function fwdCardHtml(sw) {
  const L = { done: ['Closed ✓', 'ok'], recovered: ['Recovered', 'ok'], failed: ['Failed', 'bad'] };
  const [status, tone] = L[sw.state] || ['Working…', 'live'];
  const title = `→ ${esc(sw.toCode)}${sw.received ? ' · ' + esc(sw.received) : ''}`;
  if (sw.state === 'done') return orderCard({ i: sw.index, title, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' } });
  if (sw.state === 'recovered') return orderCard({ i: sw.index, title, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' }, menu: [KEY_ITEM()] });
  return orderCard({ i: sw.index, title, status, tone, primary: { act: 'finish', label: 'Finish' }, secondary: { act: 'resume', label: 'Check' }, menu: [KEY_ITEM()] });
}
function rsCardHtml(sw) {
  const L = { new: ['Starting…', 'live'], sponsored: ['Address ready', 'live'], awaiting: ['Waiting for your ' + esc(sw.srcCode), 'live'], swapped: ['Swapping…', 'live'], shielded: ['Shielded ✓', 'ok'], done: ['Closed ✓', 'ok'], failed: ['Failed', 'bad'] };
  const [status, tone] = L[sw.state] || ['Working…', 'live'];
  const title = `${esc(sw.srcCode)} → shielded ${esc(sw.toAsset)}${sw.deposited ? ' · ' + fmt(sw.deposited) : ''}`;
  const K = KEY_ITEM();
  // the deposit address is load-bearing while the user still has to send funds to it — show it in full
  const extra = ['sponsored', 'awaiting'].includes(sw.state) ? `<div class="brdep"><small>Send ${esc(sw.srcCode)} on Stellar to:</small><code>${esc(sw.ephG)}</code><button class="btn sm ghost" data-act="copyaddr" data-i="${sw.index}">Copy address</button></div>` : '';
  if (sw.state === 'done') return orderCard({ i: sw.index, title, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' } });
  if (sw.state === 'failed') return orderCard({ i: sw.index, title, status, tone, primary: { act: 'closers', label: 'Close' }, secondary: { act: 'check', label: 'Retry' }, menu: [K] });
  if (sw.state === 'shielded') return orderCard({ i: sw.index, title, meta: 'Send more, or close to finish', status, tone, primary: { act: 'closers', label: 'Close' }, secondary: { act: 'check', label: 'Check' }, menu: [K] });
  return orderCard({ i: sw.index, title, status, tone, extra, secondary: { act: 'check', label: 'Check' }, menu: [K, { act: 'closers', label: 'Close & reclaim', hint: 'Ends this on-ramp' }] });
}

// ============ PRIVATE LENDING (supply / yield) — earn on shielded funds via a disposable position-burner ============
// Proven on Blend V2 testnet (client/lend_spike.mjs). Reuses the swap primitives: a fresh burner is sponsored +
// unshield-funded (unlinked to the user), supplies to a DYNAMICALLY-discovered Blend pool (submit[Supply]), holds the
// position AT ITS OWN address, and on withdraw reshields principal+yield. ZERO Veil contract change. Honest ceiling:
// UNLINKABLE (position not tied to your shielded identity), NOT confidential (amounts public on Blend).
const BLEND = {
  // Registry of Blend protocol entry points (the only "hardcoded" bit — updatable, the lending analog of the SEP-42
  // asset list). Rates/liquidity/positions are all read LIVE. Mainnet IDs from research — VERIFY before real use.
  pools: [
    { id: 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD', name: 'Fixed' },
    { id: 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS', name: 'YieldBlox' },
  ],
  // underlying-asset SAC ids the burner supplies (must equal the Veil vault token). VERIFIED live on mainnet.
  sac: { XLM: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA', USDC: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75' },
  // pool-factory ids — newly-deployed pools are auto-discovered from these via getEvents (the seed `pools` cover those beyond the ~7-day event retention)
  factories: ['CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU'],
  S12: 1000000000000n, S7: 10000000n,
};
let _poolReg = null;
// the live pool set = seed registry + pools enumerated from each factory's `deploy` events (deduped). Cached per session.
async function poolRegistry() {
  if (_poolReg) return _poolReg;
  const seen = new Map(); for (const p of BLEND.pools) seen.set(p.id, p);
  try {
    const latest = (await fetch(CFG.rpc, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }) }).then((x) => x.json())).result.sequence;
    const start = Math.max(1, latest - 120000); const sdk = window.StellarSdk;
    for (const factory of BLEND.factories) {
      let cursor = null, pages = 0;
      do {
        const params = cursor ? { filters: [{ type: 'contract', contractIds: [factory] }], pagination: { cursor, limit: 200 } } : { startLedger: start, filters: [{ type: 'contract', contractIds: [factory] }], pagination: { limit: 200 } };
        const r = (await fetch(CFG.rpc, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getEvents', params }) }).then((x) => x.json())).result;
        if (!r || !r.events) break;
        for (const ev of r.events) { for (const xv of [...(ev.topic || []), ev.value].filter(Boolean)) { try { const s = String(sdk.scValToNative(sdk.xdr.ScVal.fromXDR(xv, 'base64'))); if (/^C[A-Z2-7]{55}$/.test(s) && s !== factory && !seen.has(s)) seen.set(s, { id: s, name: 'Pool ' + s.slice(0, 4) }); } catch (e) {} } }
        cursor = (r.cursor && r.events.length) ? r.cursor : null; pages++;
      } while (cursor && pages < 6);
    }
  } catch (e) { console.log('[lend] enumerate:', e.message); }
  _poolReg = [...seen.values()]; return _poolReg;
}
const LD_BUFFER_FALLBACK = 10000000n; // 1 XLM
const I128MAX = (1n << 127n) - 1n;
const scAddr = (a) => window.StellarSdk.Address.fromString(a).toScVal();
let _ldBusy = new Set(), _ldPoll = null, ldState = { pools: [], picked: null };

// Request = #[contracttype] struct -> scvMap with scvSymbol keys, fields ALPHABETICAL (the encoding the spike proved)
function blendRequest(rt, assetSac, amount) {
  const sdk = window.StellarSdk;
  return sdk.xdr.ScVal.scvMap([
    new sdk.xdr.ScMapEntry({ key: sdk.xdr.ScVal.scvSymbol('address'), val: scAddr(assetSac) }),
    new sdk.xdr.ScMapEntry({ key: sdk.xdr.ScVal.scvSymbol('amount'), val: sdk.nativeToScVal(amount, { type: 'i128' }) }),
    new sdk.xdr.ScMapEntry({ key: sdk.xdr.ScVal.scvSymbol('request_type'), val: sdk.xdr.ScVal.scvU32(rt) }),
  ]);
}
// read-only Soroban call via raw simulate (no fees/signing; dummy source account is fine for a read)
async function blendRead(contractId, method, ...args) {
  const sdk = window.StellarSdk; const c = new sdk.Contract(contractId);
  const src = new sdk.Account(wallet.g, '0');
  const tx = new sdk.TransactionBuilder(src, { fee: '100', networkPassphrase: sdk.Networks.PUBLIC }).addOperation(c.call(method, ...args)).setTimeout(30).build();
  const res = await fetch(CFG.rpc, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: { transaction: tx.toXDR() } }) }).then((x) => x.json());
  const r = res.result; if (!r || r.error || !r.results) throw new Error('read failed: ' + (r && r.error || 'no result'));
  return sdk.scValToNative(sdk.xdr.ScVal.fromXDR(r.results[0].xdr, 'base64'));
}
// generalized depositAsBurner: ANY external Soroban call signed by the burner (build -> prepare -> sign -> confirm)
async function burnerInvoke(kp, contractId, method, args, st) {
  const sdk = window.StellarSdk; const server = new sdk.rpc.Server(CFG.rpc);
  const c = new sdk.Contract(contractId);
  let tx, prepared = false;
  for (let i = 0; i < 8 && !prepared; i++) {
    tx = new sdk.TransactionBuilder(await server.getAccount(kp.publicKey()), { fee: '5000000', networkPassphrase: sdk.Networks.PUBLIC }).addOperation(c.call(method, ...args)).setTimeout(60).build();
    try { tx = await server.prepareTransaction(tx); prepared = true; } catch (e) { if (/missing|not found/i.test(e.message || '')) { await sleep(3000); continue; } console.error('[Veil ' + method + ' simulate FAILED] full error:\n', e && e.message, '\n--- object ---\n', e); throw e; }
  }
  if (!prepared) throw new Error('prepare failed (account not settled)');
  tx.sign(kp);
  return await submitAndConfirm(server, tx, st || (() => {}));
}
const supplyShares = (pos, idx) => { const m = pos && pos.supply; if (!m) return 0n; if (m instanceof Map) { for (const [k, v] of m) if (Number(k) === idx) return BigInt(v); return 0n; } return BigInt(m[idx] || 0n); };
// approximate supply APY from the Blend kinked rate model + utilization (display/ranking; realized yield shown on the card)
// kinked interest-rate model -> the borrow rate (fraction/yr) borrowers actually pay
function irModel(cfg, util) {
  const n = (x) => Number(x || 0) / 1e7;
  const rb = n(cfg.r_base), r1 = n(cfg.r_one), r2 = n(cfg.r_two), r3 = n(cfg.r_three);
  const ut = n(cfg.util) || 0.8;
  return Math.max(0, util <= ut ? rb + (ut > 0 ? util / ut : 0) * r1
    : util <= 0.95 ? rb + r1 + ((util - ut) / Math.max(0.001, 0.95 - ut)) * r2
      : rb + r1 + r2 + ((util - 0.95) / 0.05) * r3);
}
function estApy(cfg, util) { // supply APR fraction = borrow rate × util × (1 − backstop take)
  const bstop = Number(cfg.bstop_rate || 0) / 1e7;
  return Math.max(0, irModel(cfg, util) * util * (1 - bstop));
}
// DYNAMIC discovery: for the TARGET asset (defaults to active), read each registry pool's reserve live, compute APY/util/liquidity, rank.
async function discoverPools(tgt) {
  const sac = (tgt && tgt.sac) ? tgt.sac : BLEND.sac[A().label]; if (!sac) return [];
  const out = [];
  for (const p of await poolRegistry()) {
    try {
      const reserves = (await blendRead(p.id, 'get_reserve_list')).map(String);
      const idx = reserves.indexOf(sac); if (idx < 0) continue;
      const r = await blendRead(p.id, 'get_reserve', scAddr(sac));
      const d = r.data || r, cfg = r.config || {};
      const bRate = BigInt(d.b_rate || 0), dRate = BigInt(d.d_rate || 0), bSup = BigInt(d.b_supply || 0), dSup = BigInt(d.d_supply || 0);
      const supplied = bSup * bRate / BLEND.S12, borrowed = dSup * dRate / BLEND.S12;
      const util = supplied > 0n ? Number(borrowed * 10000n / supplied) / 10000 : 0;
      out.push({ pool: p.id, name: p.name, idx, bRate: bRate.toString(), apy: estApy(cfg, util), util, liquidity: (supplied - borrowed).toString(), sac });
    } catch (e) { console.log('[lend] pool ' + p.name + ':', e.message); }
  }
  out.sort((a, b) => b.apy - a.apy);
  return out;
}
// ===== CROSS-ASSET supply: source = active shielded asset (XLM/USDC), target = any Blend reserve asset (auto-swapped) =====
const asAsset = (a) => (a.native ? window.StellarSdk.Asset.native() : new window.StellarSdk.Asset(a.code, a.issuer));
const srcDesc = () => ({ code: A().label, issuer: A().issuer || null, native: !!A().native, sac: BLEND.sac[A().label], contract: A().contract }); // what we unshield (contract = its Veil vault — needed for reshield/recover)
const vaultForCode = (code) => (Object.values(CFG.assets).find((a) => a.label === code) || {}).contract; // resolve a Veil vault from an asset code (fallback for orders saved before srcDesc carried .contract)
async function sacMeta(sac) { // resolve a reserve SAC -> {code, issuer, native, sac} via the token's name()
  try { const nm = String(await blendRead(sac, 'name')); if (nm === 'native') return { code: 'XLM', issuer: null, native: true, sac }; const [code, issuer] = nm.split(':'); return { code, issuer: issuer || null, native: false, sac }; }
  catch (e) { return null; }
}
async function xTargets() { // dynamic menu of every asset suppliable across the registry pools
  if (ldState.targets && ldState.targets.length) return ldState.targets;
  const seen = new Map();
  for (const p of await poolRegistry()) {
    try { for (const sac of (await blendRead(p.id, 'get_reserve_list')).map(String)) {
      if (seen.has(sac)) { seen.get(sac).pools.push(p.name); continue; }
      const m = await sacMeta(sac); if (!m) continue; m.pools = [p.name]; seen.set(sac, m);
    } } catch (e) {}
  }
  ldState.targets = [...seen.values()];
  return ldState.targets;
}
async function quoteSwapG(fromAsset, toAsset, amtStr) { // generalized strict-send route (any source asset)
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const r = await server.strictSendPaths(fromAsset, amtStr, [toAsset]).call();
  return (r.records && r.records[0]) ? r.records[0] : null;
}
async function burnerSwap(kp, fromAsset, toAsset, sendAmtStr, slippageBps, st) { // burner path-payment swap, aggregated route, slippage-guarded
  const sdk = window.StellarSdk;
  const q = await quoteSwapG(fromAsset, toAsset, sendAmtStr); if (!q) throw new Error('no swap route');
  const destMin = stroopsToAmt(xlmToStroops(q.destination_amount) * BigInt(10000 - (slippageBps || 200)) / 10000n); // integer floor, never above quote
  const path = (q.path || []).map((p) => (p.asset_type === 'native' ? sdk.Asset.native() : new sdk.Asset(p.asset_code, p.asset_issuer)));
  st && st('swapping ' + sendAmtStr + ' ' + (fromAsset.isNative() ? 'XLM' : fromAsset.getCode()) + ' → ' + (toAsset.isNative() ? 'XLM' : toAsset.getCode()) + '…');
  const r = await submitEph(kp, [sdk.Operation.pathPaymentStrictSend({ sendAsset: fromAsset, sendAmount: sendAmtStr, destination: kp.publicKey(), destAsset: toAsset, destMin, path })]);
  return { hash: r.hash, destMin };
}
const loadLends = () => loadSwaps().filter((x) => x.dir === 'lend');
// supply state machine: sponsor burner -> unshield supply amount -> submit[Supply] -> earning. Idempotent + locked.
async function driveLend(ld, st) {
  if (_ldBusy.has(ld.index)) return; _ldBusy.add(ld.index);
  try { await (ld.xasset ? _driveLendX : _driveLend)(ld, st || (() => {})); } finally { _ldBusy.delete(ld.index); }
}
// cross-asset supply: sponsor[src?+target trustlines] -> unshield SOURCE -> swap SOURCE→TARGET -> submit[Supply target]. Idempotent.
async function _driveLendX(ld, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(ld.index); const bPub = kp.publicKey();
  const acctOf = async () => { try { return await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  const natStr = (acc) => (((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0';
  const srcBal = (acc) => ld.srcNative ? (xlmToStroops(natStr(acc)) - BigInt(ld.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.srcAsset && b.asset_issuer === ld.srcIssuer)) || {}).balance || '0');
  const tgtBal = (acc) => xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.toAsset && b.asset_issuer === ld.toIssuer)) || {}).balance || '0');
  let acc = await acctOf();
  if (!acc) {                                                          // STEP 0: sponsor burner + trustlines (src if non-native, + target)
    st('preparing a private position wallet…');
    const tls = []; if (!ld.srcNative) tls.push({ code: ld.srcAsset, issuer: ld.srcIssuer }); if (!ld.toNative) tls.push({ code: ld.toAsset, issuer: ld.toIssuer });
    const sp = await rsSponsor(bPub, tls, '2.5'); ld.sponsorG = sp.sponsor; putSwap(ld); // bigger gas buffer: 2 swaps + supply/withdraw/reshield soroban txs (returned to sponsor at unwind)
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await acctOf(); }
    if (!acc) throw new Error('position wallet not live yet — use Check on the card');
    ld.buffer = xlmToStroops(natStr(acc)).toString(); ld.state = 'funding'; putSwap(ld);
  }
  if (ld.buffer == null) { ld.buffer = ld.srcNative ? '25000000' : '0'; putSwap(ld); } // F2: backfill the 2.5-XLM gas buffer if STEP 0 crashed before persisting it (else srcBal would swap the gas away)
  if (tgtBal(acc) > 0n && !ld.swapped) { ld.swapped = true; putSwap(ld); }   // retry-safety: target already on burner ⇒ swap already landed
  if (!ld.swapped && srcBal(acc) < BigInt(ld.unshieldAmt)) {          // STEP 1: unshield SOURCE to the burner
    if (A().label !== ld.srcAsset) { st('switch back to ' + ld.srcAsset + ' to finish funding this position'); return; } // F1: unshield proves against the ACTIVE vault's tree — must match the source asset
    st('moving funds privately to the position wallet…');
    await unshieldOnce(ld, ld, bPub, BigInt(ld.unshieldAmt), async () => { acc = await acctOf(); return srcBal(acc); }, st, 'supply'); ld.state = 'funded'; putSwap(ld);
    for (let i = 0; i < 24; i++) { await sleep(2500); acc = await acctOf(); if (acc && srcBal(acc) >= BigInt(ld.unshieldAmt)) break; }
    if (!acc || srcBal(acc) < BigInt(ld.unshieldAmt)) throw new Error('funds not on the position wallet yet — Check to retry');
  }
  if (!ld.swapped) {                                                  // STEP 2: swap SOURCE → TARGET
    const send = srcBal(acc); if (send <= 0n) throw new Error('nothing to swap — Check to retry');
    const r = await burnerSwap(kp, asAsset({ native: ld.srcNative, code: ld.srcAsset, issuer: ld.srcIssuer }), asAsset({ native: ld.toNative, code: ld.toAsset, issuer: ld.toIssuer }), stroopsToAmt(send), ld.slippageBps || 200, st);
    ld.hashes = { ...(ld.hashes || {}), swap: r.hash }; ld.swapped = true; putSwap(ld);
    for (let i = 0; i < 8; i++) { await sleep(2000); acc = await acctOf(); if (tgtBal(acc) > 0n) break; }
  }
  if (!ld.supplied) {                                                 // STEP 3: supply whatever TARGET the swap produced
    acc = await acctOf(); const amt = tgtBal(acc);
    if (amt <= 0n) { // maybe the supply already landed (crash after submit) — adopt the on-chain position instead of erroring
      try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); if (supplyShares(pos, ld.assetIdx) > 0n) { ld.supplied = ld.supplyAmt || '1'; ld.state = 'earning'; putSwap(ld); refresh().catch(() => {}); return; } } catch (e) {}
      throw new Error('swap produced no ' + ld.toAsset + ' yet — Check to retry');
    }
    ld.supplyAmt = amt.toString(); putSwap(ld);
    st('supplying ' + fmt(amt) + ' ' + ld.toAsset + ' to ' + (ld.poolName || 'pool') + '…');
    const a0 = scAddr(bPub);
    const h = await burnerInvoke(kp, ld.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(0, ld.assetSac, amt)])], st);
    ld.hashes = { ...(ld.hashes || {}), supply: h }; ld.supplied = ld.supplyAmt; ld.state = 'earning'; putSwap(ld);
  }
  try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); ld.bTokens = String(supplyShares(pos, ld.assetIdx)); putSwap(ld); } catch (e) {}
  refresh().catch(() => {});
}
async function _driveLend(ld, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(ld.index); const bPub = kp.publicKey();
  const acctOf = async () => { try { return await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  const assetBal = (acc) => ld.toNative ? (xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0') - BigInt(ld.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.toAsset && b.asset_issuer === ld.toIssuer)) || {}).balance || '0');
  let acc = await acctOf();
  if (!acc) {                                                          // STEP 0: sponsor the position-burner (+ trustline if non-native)
    st('preparing a private position wallet…');
    const tls = ld.toNative ? [] : [{ code: ld.toAsset, issuer: ld.toIssuer }];
    const sp = await rsSponsor(bPub, tls, ld.toNative ? '2' : RS_BUFFER); ld.sponsorG = sp.sponsor; putSwap(ld); // native: bigger gas buffer (supply+withdraw+reshield)
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await acctOf(); }
    if (!acc) throw new Error('position wallet not live yet — use Check on the card');
    ld.buffer = xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0').toString();
    ld.state = 'funding'; putSwap(ld);
  }
  if (!ld.supplied) { try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); if (supplyShares(pos, ld.assetIdx) > 0n) { ld.supplied = ld.supplyAmt || '1'; ld.state = 'earning'; putSwap(ld); refresh().catch(() => {}); return; } } catch (e) {} } // adopt a landed-but-unpersisted supply instead of re-unshielding (mirror _driveLendX)
  if (!ld.supplied && assetBal(acc) < BigInt(ld.supplyAmt)) {          // STEP 1: unshield the supply amount to the burner
    st('moving funds privately to the position wallet…');
    await unshieldOnce(ld, ld, bPub, BigInt(ld.supplyAmt), async () => { acc = await acctOf(); return assetBal(acc); }, st, 'supply'); ld.state = 'funded'; putSwap(ld);
    for (let i = 0; i < 24; i++) { await sleep(2500); acc = await acctOf(); if (acc && assetBal(acc) >= BigInt(ld.supplyAmt)) break; }
    if (!acc || assetBal(acc) < BigInt(ld.supplyAmt)) throw new Error('funds not on the position wallet yet — Check to retry');
  }
  if (!ld.supplied) {                                                  // STEP 2: supply to the pool (burner submit[Supply])
    st('supplying ' + fmt(ld.supplyAmt) + ' ' + ld.toAsset + ' to ' + (ld.poolName || 'pool') + '…');
    const a0 = scAddr(bPub);
    const h = await burnerInvoke(kp, ld.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(0, ld.assetSac, BigInt(ld.supplyAmt))])], st);
    ld.hashes = { ...(ld.hashes || {}), supply: h }; ld.supplied = ld.supplyAmt; ld.state = 'earning'; putSwap(ld);
  }
  try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); ld.bTokens = String(supplyShares(pos, ld.assetIdx)); putSwap(ld); } catch (e) {}
  refresh().catch(() => {});
}
async function startLend() {
  if (!wallet || proving) return;
  const pick = ldState.picked; if (!pick) return toast('Pick a pool');
  let amt; try { amt = xlmToStroops(($('#lendAmount').value || '').trim() || '0'); } catch { return toast('Enter an amount'); }
  if (amt <= 0n) return toast('Enter an amount');
  const ENV = 20000000n; // 2 XLM headroom over the supply unshield (relayer fee + change dust)
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  if (amt + ENV > top2) return toast('Not enough shielded ' + A().label + ' — max right now: ' + fmt(top2 > ENV ? top2 - ENV : 0n) + ' ' + A().label + '.');
  const src = srcDesc(); const tgt = ldState.target || src;            // source = active shielded asset; target = chosen Blend reserve
  const xasset = tgt.code !== src.code; const sac = pick.sac || tgt.sac; if (!sac) return toast(tgt.code + ' lending not configured');
  const okC = await confirmSheet({ title: 'Confirm private supply', rows: [['Supply', ($('#lendAmount').value || '') + ' ' + src.code + (xasset ? ' → ' + tgt.code : '')], ['Pool', (pick.name || 'pool')], ['Est. APY', (pick.apy * 100).toFixed(2) + '%']], button: 'Supply privately', note: 'A one-time wallet holds the position, unlinked to you. The amount is public on the pool.' });
  if (!okC) return;
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const ld = { dir: 'lend', index: idx, ephG: kp.publicKey(), vaultContract: src.contract || A().contract, pool: pick.pool, poolName: pick.name, assetSac: sac, assetIdx: pick.idx, apy: pick.apy, bRate: pick.bRate,
    toAsset: tgt.code, toIssuer: tgt.issuer || null, toNative: !!tgt.native,                       // TARGET (supplied to the pool)
    srcAsset: src.code, srcIssuer: src.issuer || null, srcNative: !!src.native, xasset, slippageBps: 200, // SOURCE (unshielded from your vault)
    supplyAmt: amt.toString(), unshieldAmt: amt.toString(), state: 'new', hashes: {}, ts: Date.now() };
  putSwap(ld);
  const ov = ovOpen({ title: 'Private supply', toK: 'Pool', amtK: 'Amount', doneH: 'Position opened' });
  $('#ovTo').className = 'v'; $('#ovTo').textContent = (pick.name || 'pool') + ' · ' + tgt.code; $('#ovAmt').className = 'v'; $('#ovAmt').textContent = ($('#lendAmount').value || '') + ' ' + src.code + (xasset ? ' → ' + tgt.code : '');
  const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await driveLend(ld, st);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `Supplying ${fmt(amt)} ${esc(src.code)}${xasset ? ' (swapped to ' + esc(tgt.code) + ')' : ''} to ${esc(pick.name)} via a one-time wallet — earning, unlinked to you.<br/>Track it in Positions; Withdraw anytime.`;
    ldPoll();
  } catch (e) { if (ld.state === 'new') { ld.state = 'failed'; putSwap(ld); } ovFail(e.message); }
  finally { proving = false; }
}
async function checkLend(i) { const ld = loadSwaps().find((x) => x.index === i && x.dir === 'lend'); if (!ld) return; if (ld.state === 'done') return toast('Closed'); toast('Checking…'); try { await (ld.state === 'withdrawing' ? driveWithdraw(ld, (m) => toast(m, 1600)) : driveLend(ld, (m) => toast(m, 1600))); toast('Status: ' + ld.state); ldPoll(); } catch (e) { toast((e.message || '').slice(0, 90), 4500); } }
// withdraw the full position (principal + yield), reshield it to the user, then burn the position-burner -> sponsor
// ---- withdraw as a phase-tracked, live-on-chain-driven, timeout-graceful state machine ----
// The card shows a stepper (withdraw → [swap] → reshield → close); the poller auto-continues so the user taps ONCE.
// A confirm TIMEOUT is NOT a stall: the tx likely still lands, so each step reads LIVE chain state and is idempotent.
// stepOrTimeout: run a submit step; on TIMEOUT return true (pause this drive, re-drivable) instead of throwing.
async function stepOrTimeout(fn, onOk) { try { const r = await fn(); if (onOk) onOk(r); return false; } catch (e) { if (/^TIMEOUT:/.test((e && e.message) || '')) return true; throw e; } }
function setLdPhase(ld, phase) { if (ld.phase !== phase || ld.state !== 'withdrawing') { ld.phase = phase; ld.state = 'withdrawing'; putSwap(ld); } }
function doneLd(ld) { ld.phase = 'done'; ld.state = 'done'; putSwap(ld); }
// accountMerge FAILS while the account holds any non-native balance (a nonzero trustline). Only close when clean — a native leftover (buffer/fee) rides the merge to the sponsor as intended. true => NOT clean yet, caller returns re-drivable so the poller reshields the remainder first (never merges user funds to the sponsor by mistake).
function notCleanToClose(acc) { return !!acc && (acc.balances || []).some((b) => b.asset_type !== 'native' && Number(b.balance) > 0); }
// user taps Withdraw: kick the driver once, then the poller auto-continues the remaining steps (survives timeouts/refresh)
async function withdrawLend(i) {
  const ld = loadSwaps().find((x) => x.index === i && x.dir === 'lend'); if (!ld) return;
  if (ld.state === 'done') return toast('Already closed'); if (_ldBusy.has(ld.index)) return toast('Working…');
  if (ld.state === 'earning') { ld.phase = 'pool'; ld.state = 'withdrawing'; putSwap(ld); }
  try { await driveWithdraw(ld, (m) => toast(m, 1600)); } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
  ldPoll();
}
async function withdrawLendX(ld) { // forceUnwindLend entry (cross-asset, custom slippage) — same driver
  if (ld.state === 'done') return toast('Already closed'); if (_ldBusy.has(ld.index)) return toast('Working…');
  if (ld.state === 'earning') { ld.phase = 'pool'; ld.state = 'withdrawing'; putSwap(ld); }
  try { await driveWithdraw(ld, (m) => toast(m, 1600)); } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
  ldPoll();
}
async function driveWithdraw(ld, st) {
  if (_ldBusy.has(ld.index)) return; _ldBusy.add(ld.index);
  try { await (ld.xasset ? _driveWithdrawX : _driveWithdraw)(ld, st || (() => {})); } finally { _ldBusy.delete(ld.index); }
}
// same-asset unwind: pool-withdraw (MAX, capped) -> reshield -> close. Every leg reads LIVE chain state => idempotent + resumable.
async function _driveWithdraw(ld, st) {
  st = st || (() => {});
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(ld.index); const bPub = kp.publicKey();
  const assetBal = (acc) => ld.toNative ? (xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0') - BigInt(ld.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.toAsset && b.asset_issuer === ld.toIssuer)) || {}).balance || '0');
  // A — pull the full position out of the pool (skip if already empty)
  let shares = 0n; try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); shares = supplyShares(pos, ld.assetIdx); } catch (e) {}
  if (shares > 0n) {
    setLdPhase(ld, 'pool'); st('Withdrawing from ' + (ld.poolName || 'pool') + '…');
    const a0 = scAddr(bPub);
    if (await stepOrTimeout(() => burnerInvoke(kp, ld.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(1, ld.assetSac, shares * 100n)])], st))) { st('Still confirming the withdrawal — continues automatically'); return; }
  }
  let acc = await server.loadAccount(bPub).catch(() => null);
  if (!acc) { doneLd(ld); return; }                                    // burner already merged => closed
  // B — reshield principal + yield to the user (less a small native fee that rides the close-merge to the sponsor)
  const fee = ld.toNative ? RS_FEE : 0n; const got = assetBal(acc); const net = got > fee ? got - fee : got;
  if (net > 0n) {
    setLdPhase(ld, 'reshield'); st('Reshielding ' + fmt(net) + ' ' + ld.toAsset + '…');
    if (await stepOrTimeout(() => depositAsBurner(ld, kp, net, () => {}), (h) => { ld.hashes = { ...(ld.hashes || {}), reshield: h }; ld.reshielded = (BigInt(ld.reshielded || '0') + net).toString(); })) { st('Still confirming the reshield — continues automatically'); putSwap(ld); return; }
    putSwap(ld); refresh().catch(() => {}); acc = await server.loadAccount(bPub).catch(() => null); if (!acc) { doneLd(ld); return; }
  }
  // C — close: drop empty trustlines + merge to the sponsor. Guard: never merge while a non-native balance remains (would either fail, or sweep un-reshielded funds to the sponsor) — reshield the remainder first.
  if (notCleanToClose(acc)) { setLdPhase(ld, 'reshield'); st('Still settling — continues automatically'); return; }
  setLdPhase(ld, 'close'); st('Closing the one-time wallet…');
  const ops = [];
  for (const b of (acc.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
  ops.push(sdk.Operation.accountMerge({ destination: ld.sponsorG || bPub }));
  if (await stepOrTimeout(() => submitEph(kp, ops), (r) => { ld.hashes = { ...(ld.hashes || {}), burn: r.hash }; })) { st('Reshielded ✓ — finishing close…'); return; }
  doneLd(ld); st('Withdrawn + reshielded ✓');
}
// cross-asset unwind: pool-withdraw TARGET -> swap TARGET→SOURCE -> reshield SOURCE -> close. Each leg live-chain-driven + retry-safe.
async function _driveWithdrawX(ld, st) {
  st = st || (() => {});
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(ld.index); const bPub = kp.publicKey();
  const natStr = (acc) => (((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0';
  const srcBal = (acc) => ld.srcNative ? (xlmToStroops(natStr(acc)) - BigInt(ld.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.srcAsset && b.asset_issuer === ld.srcIssuer)) || {}).balance || '0');
  const tgtBal = (acc) => xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.toAsset && b.asset_issuer === ld.toIssuer)) || {}).balance || '0');
  // A — pull the full TARGET position out of the pool (skip if empty)
  let shares = 0n; try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); shares = supplyShares(pos, ld.assetIdx); } catch (e) {}
  if (shares > 0n) {
    setLdPhase(ld, 'pool'); st('Withdrawing from ' + (ld.poolName || 'pool') + '…');
    const a0 = scAddr(bPub);
    if (await stepOrTimeout(() => burnerInvoke(kp, ld.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(1, ld.assetSac, shares * 100n)])], st))) { st('Still confirming the withdrawal — continues automatically'); return; }
  }
  let acc = await server.loadAccount(bPub).catch(() => null);
  if (!acc) { doneLd(ld); return; }
  // B — swap TARGET → SOURCE (skip if already done / nothing held)
  if (!ld.swappedBack && tgtBal(acc) > 0n) {
    setLdPhase(ld, 'swap'); st('Swapping ' + ld.toAsset + ' → ' + ld.srcAsset + '…');
    if (await stepOrTimeout(() => burnerSwap(kp, asAsset({ native: ld.toNative, code: ld.toAsset, issuer: ld.toIssuer }), asAsset({ native: ld.srcNative, code: ld.srcAsset, issuer: ld.srcIssuer }), stroopsToAmt(tgtBal(acc)), ld.slippageBps || 200, st), (r) => { ld.hashes = { ...(ld.hashes || {}), swapBack: r.hash }; ld.swappedBack = true; })) { st('Still confirming the swap — continues automatically'); putSwap(ld); return; }
    putSwap(ld); acc = await server.loadAccount(bPub).catch(() => null); if (!acc) { doneLd(ld); return; }
  }
  // C — reshield SOURCE
  const fee = ld.srcNative ? RS_FEE : 0n; const got = srcBal(acc); const net = got > fee ? got - fee : got;
  if (net > 0n) {
    setLdPhase(ld, 'reshield'); st('Reshielding ' + fmt(net) + ' ' + ld.srcAsset + '…');
    if (await stepOrTimeout(() => depositAsBurner(ld, kp, net, () => {}), (h) => { ld.hashes = { ...(ld.hashes || {}), reshield: h }; ld.reshielded = (BigInt(ld.reshielded || '0') + net).toString(); })) { st('Still confirming the reshield — continues automatically'); putSwap(ld); return; }
    putSwap(ld); refresh().catch(() => {}); acc = await server.loadAccount(bPub).catch(() => null); if (!acc) { doneLd(ld); return; }
  }
  // D — close (never merge with a non-native balance still on the burner — reshield the remainder first)
  if (notCleanToClose(acc)) { setLdPhase(ld, 'reshield'); st('Still settling — continues automatically'); return; }
  setLdPhase(ld, 'close'); st('Closing the one-time wallet…');
  const ops = [];
  for (const b of (acc.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
  ops.push(sdk.Operation.accountMerge({ destination: ld.sponsorG || bPub }));
  if (await stepOrTimeout(() => submitEph(kp, ops), (r) => { ld.hashes = { ...(ld.hashes || {}), burn: r.hash }; })) { st('Reshielded ✓ — finishing close…'); return; }
  doneLd(ld); st('Withdrawn + reshielded ✓');
}
const LD_ACTIVE = ['new', 'funding', 'funded']; // supply drive; withdraw ('withdrawing') auto-continues via driveWithdraw below
function ldPoll() {
  clearTimeout(_ldPoll);
  const run = async () => {
    for (const ld of loadLends().filter((l) => LD_ACTIVE.includes(l.state))) { try { await driveLend(ld); } catch (e) { console.log('[lend]', ld.index, e.message); } }
    for (const ld of loadLends().filter((l) => l.state === 'withdrawing')) { try { await driveWithdraw(ld); } catch (e) { console.log('[lend wd]', ld.index, e.message); } } // auto-continue the withdraw stepper (survives timeouts/refresh)
    if (loadLends().some((l) => LD_ACTIVE.includes(l.state) || l.state === 'withdrawing')) _ldPoll = setTimeout(run, 8000);
  };
  _ldPoll = setTimeout(run, 6000);
}
async function loadPoolsForTarget() { // (re)discover pools holding the chosen target + refresh the pool list + quote
  const el = $('#lendPools'); if (el) el.innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  try { ldState.pools = await discoverPools(ldState.target); ldState.picked = ldState.pools[0] || null; renderPools(); ldQuote(); }
  catch (e) { if (el) { el.innerHTML = `<div class="errow"><b>Couldn't read the pools</b><small>${esc((e && e.message) || 'network error')}</small><div class="erracts"><button class="btn sm ghost" data-retry>Try again</button></div></div>`; const r = el.querySelector('[data-retry]'); if (r) r.onclick = () => loadPoolsForTarget(); } }
}
async function initEarnScreen() {
  renderLends();
  $('#lendBal') && ($('#lendBal').textContent = fmt(lastShieldedBal) + ' ' + A().label);
  $('#lendAmtAsset') && ($('#lendAmtAsset').textContent = A().label);
  if ($('#lendAmount')) $('#lendAmount').oninput = scheduleLdQuote;
  try { await xTargets(); } catch (e) {}
  // default target = active asset (same-asset, no swap); if active isn't a Blend reserve, fall back to the first reserve
  const ld0 = (ldState.targets || []).find((t) => t.code === A().label) || (ldState.targets || [])[0] || srcDesc();
  ldState.target = ld0; renderTargets();
  await loadPoolsForTarget();
  if (loadLends().some((l) => LD_ACTIVE.includes(l.state) || l.state === 'withdrawing')) ldPoll();
}
function renderTargets() {
  const el = $('#lendTargets'); if (!el) return; const ts = ldState.targets || [];
  if (!ts.length) { el.innerHTML = ''; return; }
  el.innerHTML = ts.map((t) => `<button class="xchip${ldState.target && ldState.target.code === t.code ? ' on' : ''}" data-code="${esc(t.code)}">${esc(t.code)}${t.code !== A().label ? '<i>swap</i>' : ''}</button>`).join('');
  el.querySelectorAll('.xchip').forEach((b) => (b.onclick = () => { ldState.target = (ldState.targets || []).find((x) => x.code === b.dataset.code) || ldState.target; renderTargets(); loadPoolsForTarget(); }));
}
function setMaxLend() {
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  const max = top2 > 20000000n ? top2 - 20000000n : 0n; // leave ~2 XLM headroom (relayer fee + change dust)
  if ($('#lendAmount')) $('#lendAmount').value = stroopsToAmt(max);
  ldQuote();
}
function renderPools() {
  const el = $('#lendPools'); if (!el) return;
  const ps = ldState.pools;
  if (!ps.length) { el.innerHTML = '<div class="empty">No pools with ' + esc(ldState.target ? ldState.target.code : A().label) + '</div>'; return; }
  el.innerHTML = ps.map((p) => `<button class="poolrow${ldState.picked && ldState.picked.pool === p.pool ? ' on' : ''}" data-pool="${p.pool}"><span class="pn">${esc(p.name)}</span><span class="papy">${(p.apy * 100).toFixed(2)}%<small>APY est.</small></span><span class="pu mono">${(p.util * 100).toFixed(0)}% used · ${fmtCompact(p.liquidity)} free</span></button>`).join('');
  el.querySelectorAll('.poolrow').forEach((b) => (b.onclick = () => { ldState.picked = ldState.pools.find((x) => x.pool === b.dataset.pool); renderPools(); ldQuote(); }));
}
// Live supply quote: projected yield on the entered amount at the picked pool's APY (cross-asset: quote the swap first).
let _ldqT = null, _ldqTok = 0;
function scheduleLdQuote() { clearTimeout(_ldqT); _ldqT = setTimeout(ldQuote, 250); }
async function ldQuote() {
  const det = $('#lendDetails'), p = ldState.picked, src = srcDesc(), tgt = ldState.target || src;
  let amt = 0; try { amt = Number(xlmToStroops(($('#lendAmount').value || '').trim() || '0')) / 1e7; } catch (e) {}
  if (!p || !(amt > 0)) { det && det.classList.add('hide'); return; }
  const xasset = tgt.code !== src.code, myTok = ++_ldqTok, f = (x) => (x < 10 ? x.toFixed(4) : x.toFixed(2));
  let tgtAmt = amt; // same-asset 1:1
  if (xasset) { tgtAmt = 0; try { const q = await quoteSwapG(asAsset(src), asAsset(tgt), String(amt)); if (myTok !== _ldqTok) return; tgtAmt = q ? Number(q.destination_amount) : 0; } catch (e) { if (myTok !== _ldqTok) return; tgtAmt = 0; } }
  const apy = p.apy || 0, yr = tgtAmt * apy;
  const gr = $('#ldGetRow'); if (gr) gr.style.display = xasset ? '' : 'none';
  $('#ldGet') && ($('#ldGet').textContent = xasset ? (tgtAmt > 0 ? '≈ ' + f(tgtAmt) + ' ' + tgt.code : 'no route') : '—');
  $('#ldApy') && ($('#ldApy').textContent = (apy * 100).toFixed(2) + '%');
  $('#ldYr') && ($('#ldYr').textContent = '+' + f(yr) + ' ' + tgt.code);
  $('#ldMo') && ($('#ldMo').textContent = '+' + f(yr / 12) + ' ' + tgt.code);
  $('#ldLiq') && ($('#ldLiq').textContent = fmtCompact(p.liquidity) + ' ' + tgt.code);
  det && det.classList.remove('hide');
}
async function renderLends() {
  const el = $('#lendList'); if (!el || !wallet) return;
  const a = loadLends();
  const changed = setList(el, a.length ? a.map(lendCardHtml).join('') : '<div class="empty"><b>No positions yet</b><small>Supply from your shielded balance to start earning.</small></div>');
  if (changed) el.querySelectorAll('button[data-act]').forEach((b) => (b.onclick = () => { const i = +b.dataset.i, act = b.dataset.act; if (act === 'wd') withdrawLend(i); else if (act === 'ck') checkLend(i); else if (act === 'force') forceUnwindLend(i); else if (act === 'rescue') rescueLend(i); else if (act === 'key') revealSwapKey(i); else if (act === 'dismissx') removeSwap(i); }));
  updateNavDots();
}
// live progress stepper: ✓ completed · ● in-progress (pulses) · ○ pending — driven by the on-chain-derived phase, so it survives refresh
function stepperHtml(steps, curKey) {
  const ci = Math.max(0, steps.findIndex((s) => s.key === curKey));
  return '<div class="wsteps">' + steps.map((s, i) => {
    const cls = i < ci ? 'done' : i === ci ? 'act' : 'pend', mark = i < ci ? '✓' : i === ci ? '●' : '○';
    return `<span class="wstep ${cls}"><i>${mark}</i>${s.t}</span>`;
  }).join('<b class="wsep"></b>') + '</div>';
}
function lendCardHtml(ld) {
  const L = { new: ['Starting…', 'live'], funding: ['Funding…', 'live'], funded: ['Supplying…', 'live'], earning: ['Earning ✓', 'ok'], withdrawing: ['Unwinding…', 'live'], done: ['Closed ✓', 'ok'], failed: ['Failed', 'bad'] };
  const [status, tone] = L[ld.state] || ['Working…', 'live'];
  const liveStroops = ld.bTokens && ld.bRate ? BigInt(ld.bTokens) * BigInt(ld.bRate) / BLEND.S12 : BigInt(ld.supplied || ld.supplyAmt || '0');
  const earned = liveStroops - BigInt(ld.supplied || ld.supplyAmt || '0'); // b-rate only grows, so this is accrued yield (guard sub-0.0001 rounding dust)
  const title = `${esc(ld.poolName || 'Pool')} · ${fmt(liveStroops)} ${esc(ld.toAsset)}`;
  const mbits = [];
  if (ld.state === 'earning') { if (ld.apy) mbits.push((ld.apy * 100).toFixed(2) + '% APY'); if (earned > 1000n) mbits.push('+' + fmt(earned) + ' ' + esc(ld.toAsset) + ' earned'); }
  if (ld.xasset) mbits.push('via ' + esc(ld.srcAsset));
  const meta = mbits.join(' · ');
  const wsteps = ld.xasset ? [{ key: 'pool', t: 'Withdraw' }, { key: 'swap', t: 'Swap' }, { key: 'reshield', t: 'Reshield' }, { key: 'close', t: 'Close' }] : [{ key: 'pool', t: 'Withdraw' }, { key: 'reshield', t: 'Reshield' }, { key: 'close', t: 'Close' }];
  const stepper = ld.state === 'withdrawing' ? stepperHtml(wsteps, ld.phase || 'pool') : '';
  // menu: advanced/dangerous only — Force retries the return swap at 10% slippage (stays private); Rescue de-shields to the public wallet (last resort)
  const menu = [KEY_ITEM()];
  if (ld.xasset && ['withdrawing', 'earning', 'failed'].includes(ld.state)) menu.push({ act: 'force', label: 'Force close', hint: 'Up to 10% slippage — stays private' }, { act: 'rescue', label: 'Rescue', hint: 'De-shields to your public wallet', danger: 1, confirm: 1 });
  if (ld.state === 'done') return orderCard({ i: ld.index, title, meta, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' } });
  if (ld.state === 'failed') { menu.push({ act: 'dismissx', label: 'Dismiss' }); return orderCard({ i: ld.index, title, meta, status, tone, primary: { act: 'ck', label: 'Retry' }, menu }); }
  if (ld.state === 'earning') return orderCard({ i: ld.index, title, meta, status, tone, primary: { act: 'wd', label: 'Withdraw' }, secondary: { act: 'ck', label: 'Check' }, menu });
  if (ld.state === 'withdrawing') return orderCard({ i: ld.index, title, meta, status, tone, stepper, secondary: { act: 'ck', label: 'Check' }, menu }); // auto-continues; Check just nudges it
  return orderCard({ i: ld.index, title, meta, status, tone, secondary: { act: 'ck', label: 'Check' }, menu });
}
// F3 escape hatch — Force: retry the cross-asset unwind accepting up to 10% slippage (clears a thin/illiquid return route, stays shielded)
async function forceUnwindLend(i) {
  const ld = loadSwaps().find((x) => x.index === i && x.dir === 'lend'); if (!ld) return;
  ld.slippageBps = 1000; putSwap(ld); toast('Forcing unwind at up to 10% slippage…', 2200); await withdrawLendX(ld);
}
// F3 escape hatch — Rescue (last resort): withdraw the stuck TARGET and send it to your main wallet G-address, then burn. DE-SHIELDS (links it).
async function rescueLend(i) {
  const ld = loadSwaps().find((x) => x.index === i && x.dir === 'lend'); if (!ld || !ld.xasset) return;
  if (_ldBusy.has(ld.index)) return toast('Busy — try again'); _ldBusy.add(ld.index);
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  try {
    toast('Rescue de-shields to your main wallet (links it) — recovering…', 3000);
    const kp = await ephKp(ld.index); const bPub = kp.publicKey();
    let shares = 0n; try { const pos = await blendRead(ld.pool, 'get_positions', scAddr(bPub)); shares = supplyShares(pos, ld.assetIdx); } catch (e) {}
    if (shares > 0n) { toast('Withdrawing from pool…'); const a0 = scAddr(bPub); await burnerInvoke(kp, ld.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(1, ld.assetSac, shares * 100n)])], (m) => toast(m, 1500)); }
    let acc = await server.loadAccount(bPub);
    const nStr = (a) => (((a.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0';
    const tgt = ld.toNative ? (xlmToStroops(nStr(acc)) - BigInt(ld.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === ld.toAsset && b.asset_issuer === ld.toIssuer)) || {}).balance || '0'); // F-rescue: native target has no asset_code — read native balance minus gas buffer, else the principal merges to the sponsor
    if (tgt > 0n) {
      toast('Sending ' + fmt(tgt) + ' ' + ld.toAsset + ' to your wallet…');
      try { await submitEph(kp, [sdk.Operation.payment({ destination: wallet.g, asset: ld.toNative ? sdk.Asset.native() : new sdk.Asset(ld.toAsset, ld.toIssuer), amount: stroopsToAmt(tgt) })]); ld.rescued = tgt.toString(); putSwap(ld); }
      catch (e) { const c = JSON.stringify((e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes) || ''); if (/no_trust|no_destination|no_issuer/.test(c)) throw new Error('your main wallet (' + wallet.g.slice(0, 6) + '…) must exist + trust ' + ld.toAsset + ' first, then Rescue again'); throw e; }
      acc = await server.loadAccount(bPub);
    }
    const ops = []; for (const b of (acc.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
    ops.push(sdk.Operation.accountMerge({ destination: ld.sponsorG || bPub }));
    try { const r = await submitEph(kp, ops); ld.hashes = { ...(ld.hashes || {}), burn: r.hash }; ld.state = 'done'; putSwap(ld); renderLends(); ovDone('Funds rescued', (ld.rescued ? `${fmt(ld.rescued)} ${esc(ld.toAsset)} sent to your main wallet <b>${shortG(wallet.g)}</b>.<br/>` : 'The one-time wallet was cleaned up and closed.<br/>') + '<span class="t-warn">De-shielded — these funds are now linked to your public wallet.</span>'); return; }
    catch (e) { toast('Rescued — close pending, tap Rescue again', 4000); }
    renderLends();
  } catch (e) { toast((e.message || '').slice(0, 100), 5000); }
  finally { _ldBusy.delete(ld.index); }
}

// ============ PRIVATE BORROW (hard mode) — borrow against shielded collateral via a disposable position-burner ============
// Proven on Blend V2 testnet (client/borrow_spike.mjs): atomic submit([SupplyCollateral, Borrow]) lands collateral+debt
// at the burner; reshield the borrowed asset to the user. Repay = submit([Repay, WithdrawCollateral]) -> reshield
// collateral -> burn. HONEST: UNLINKABLE, NOT confidential; the position is public; manage health actively (conservative
// LTV default). v1: collateral = the active vault asset, borrow = the OTHER vault asset (XLM<->USDC). ZERO contract change.
let _boBusy = new Set(), _boPoll = null, boState = { picked: null, pools: [] };
const otherAsset = () => A().native ? CFG.assets.USDC : CFG.assets.XLM;
const oraclePrice = async (oracle, sac) => { try { const p = await blendRead(oracle, 'lastprice', window.StellarSdk.xdr.ScVal.scvVec([window.StellarSdk.xdr.ScVal.scvSymbol('Stellar'), scAddr(sac)])); return p && p.price != null ? BigInt(p.price) : 0n; } catch (e) { return 0n; } };
const mapIdx = (m, idx) => { if (!m) return 0n; if (m instanceof Map) { for (const [k, v] of m) if (Number(k) === idx) return BigInt(v); return 0n; } return BigInt(m[idx] || 0n); };
// best-effort health read (display/alert only — no always-on key): HF = effectiveCollateral / effectiveLiabilities
async function readHealth(bo) {
  try {
    const pos = await blendRead(bo.pool, 'get_positions', scAddr(bo.ephG));
    const collSh = mapIdx(pos.collateral, bo.collIdx), debtSh = mapIdx(pos.liabilities, bo.borrowIdx);
    const cr = await blendRead(bo.pool, 'get_reserve', scAddr(bo.collSac)), brr = await blendRead(bo.pool, 'get_reserve', scAddr(bo.borrowSac));
    const cd = cr.data || cr, cc = cr.config || {}, bd = brr.data || brr, bc = brr.config || {};
    const cfg = await blendRead(bo.pool, 'get_config'); const oracle = String((cfg && cfg.oracle) || '');
    const pc = await oraclePrice(oracle, bo.collSac), pb = await oraclePrice(oracle, bo.borrowSac);
    const collU = collSh * BigInt(cd.b_rate || 0) / BLEND.S12, debtU = debtSh * BigInt(bd.d_rate || 0) / BLEND.S12;
    const effColl = Number(collU) * Number(pc) * (Number(cc.c_factor || 0) / 1e7);
    const effLiab = Number(debtU) * Number(pb) / (Number(bc.l_factor || 1e7) / 1e7);
    return { collU, debtU, hf: effLiab > 0 ? effColl / effLiab : Infinity };
  } catch (e) { return null; }
}
async function driveBorrow(bo, st) { if (_boBusy.has(bo.index)) return; _boBusy.add(bo.index); try { await (bo.xcoll ? _driveBorrowX : _driveBorrow)(bo, st || (() => {})); } finally { _boBusy.delete(bo.index); } }
// CROSS-COLLATERAL borrow: collateral = an exotic pool asset (swapped from your active vault asset); borrow stays the other vault asset.
// sponsor[≤2 tls: {USDC, collateral}] -> unshield SOURCE -> swap SOURCE→COLLATERAL -> submit[SupplyCollateral(actual) + Borrow(cap)] -> reshield borrowed. Idempotent.
async function _driveBorrowX(bo, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(bo.index); const bPub = kp.publicKey();
  const acctOf = async () => { try { return await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  const natStr = (acc) => (((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0';
  const bal = (acc, native, code, issuer) => native ? (xlmToStroops(natStr(acc)) - BigInt(bo.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === code && b.asset_issuer === issuer)) || {}).balance || '0');
  const srcBal = (acc) => bal(acc, bo.srcNative, bo.srcAsset, bo.srcIssuer);
  const collBal = (acc) => bal(acc, bo.collNative, bo.collAsset, bo.collIssuer); // collateral is always a non-native exotic here
  const borrowBal = (acc) => bal(acc, bo.borrowNative, bo.borrowAsset, bo.borrowIssuer);
  let acc = await acctOf();
  if (!acc) {                                                          // STEP 0: sponsor + deduped non-native trustlines (≤2: {USDC, collateral})
    st('preparing a private position wallet…');
    const seen = new Set(), tls = [];
    for (const a of [{ n: bo.srcNative, c: bo.srcAsset, i: bo.srcIssuer }, { n: bo.collNative, c: bo.collAsset, i: bo.collIssuer }, { n: bo.borrowNative, c: bo.borrowAsset, i: bo.borrowIssuer }]) { if (!a.n && !seen.has(a.c + a.i)) { seen.add(a.c + a.i); tls.push({ code: a.c, issuer: a.i }); } }
    const sp = await rsSponsor(bPub, tls, '2.5'); bo.sponsorG = sp.sponsor; putSwap(bo);
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await acctOf(); }
    if (!acc) throw new Error('position wallet not live yet — Check the card');
    bo.buffer = xlmToStroops(natStr(acc)).toString(); bo.state = 'funding'; putSwap(bo);
  }
  if (bo.buffer == null) { bo.buffer = (bo.srcNative || bo.borrowNative) ? '25000000' : '0'; putSwap(bo); } // backfill gas buffer if STEP 0 crashed pre-persist
  if (collBal(acc) > 0n && !bo.swapped) { bo.swapped = true; putSwap(bo); } // retry-safety: collateral already on burner ⇒ swap landed
  if (!bo.swapped && srcBal(acc) < BigInt(bo.collSrcAmt)) {            // STEP 1: unshield SOURCE to the burner
    if (A().label !== bo.srcAsset) { st('switch back to ' + bo.srcAsset + ' to fund this loan'); return; } // unshield proves against the ACTIVE vault tree
    st('moving collateral funds privately…');
    await unshieldOnce(bo, { unshieldAmt: bo.collSrcAmt, vaultContract: bo.srcVault }, bPub, BigInt(bo.collSrcAmt), async () => { acc = await acctOf(); return srcBal(acc); }, st, 'coll'); bo.state = 'funded'; putSwap(bo);
    for (let i = 0; i < 24; i++) { await sleep(2500); acc = await acctOf(); if (acc && srcBal(acc) >= BigInt(bo.collSrcAmt)) break; }
    if (!acc || srcBal(acc) < BigInt(bo.collSrcAmt)) throw new Error('funds not on the wallet yet — Check to retry');
  }
  if (!bo.swapped) {                                                  // STEP 2: swap SOURCE → COLLATERAL
    const send = srcBal(acc); if (send <= 0n) throw new Error('nothing to swap — Check to retry');
    const r = await burnerSwap(kp, asAsset({ native: bo.srcNative, code: bo.srcAsset, issuer: bo.srcIssuer }), asAsset({ native: bo.collNative, code: bo.collAsset, issuer: bo.collIssuer }), stroopsToAmt(send), bo.slippageBps || 200, st);
    bo.hashes = { ...(bo.hashes || {}), collSwap: r.hash }; bo.swapped = true; putSwap(bo);
    for (let i = 0; i < 8; i++) { await sleep(2000); acc = await acctOf(); if (collBal(acc) > 0n) break; }
  }
  if (!bo.opened) {                                                   // STEP 3: SupplyCollateral(actual) + Borrow(safe cap) atomic — cap recomputed from real post-swap collateral to avoid #1205
    acc = await acctOf(); const coll = collBal(acc);
    if (coll <= 0n) { // collateral consumed: the open may have already landed (crash before persist) — adopt the on-chain position instead of looping forever
      let adopted = false; try { const pos = await blendRead(bo.pool, 'get_positions', scAddr(bPub)); if (mapIdx(pos.liabilities, bo.borrowIdx) > 0n) adopted = true; } catch (e) {}
      if (adopted) { bo.opened = bo.opened || bo.borrowAmt; bo.state = 'borrowed'; putSwap(bo); }
      else throw new Error('collateral swap produced nothing yet — Check to retry');
    }
    if (!bo.opened) {
    bo.collAmt = coll.toString();
    let cap = BigInt(bo.borrowAmt);
    try { const cfg = await blendRead(bo.pool, 'get_config'); const oracle = String((cfg && cfg.oracle) || ''); const pc = Number(await oraclePrice(oracle, bo.collSac)), pb = Number(await oraclePrice(oracle, bo.borrowSac));
      const cr = await blendRead(bo.pool, 'get_reserve', scAddr(bo.collSac)), brr = await blendRead(bo.pool, 'get_reserve', scAddr(bo.borrowSac)); const cf = Number((cr.config || {}).c_factor || 0), lf = Number((brr.config || {}).l_factor || 0);
      if (pc > 0 && pb > 0 && cf && lf) { const maxB = BigInt(Math.floor(Number(coll) * (pc / pb) * (cf / 1e7) * (lf / 1e7) * 0.97)); if (cap > maxB) cap = maxB; } } catch (e) {}
    if (cap <= 0n) throw new Error('collateral too small to borrow against');
    st('supplying collateral + borrowing ' + fmt(cap) + ' ' + bo.borrowAsset + '…');
    const a0 = scAddr(bPub);
    const h = await burnerInvoke(kp, bo.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(2, bo.collSac, coll), blendRequest(4, bo.borrowSac, cap)])], st);
    bo.hashes = { ...(bo.hashes || {}), open: h }; bo.opened = cap.toString(); bo.borrowAmt = cap.toString(); bo.state = 'borrowed'; putSwap(bo);
    }
  }
  acc = await acctOf(); const got = borrowBal(acc);                   // STEP 4: reshield the borrowed (vault) asset to the user
  if (got > 0n && !bo.reshielded) { st('shielding the borrowed ' + bo.borrowAsset + '…'); let h; try { h = await depositAsBurner({ vaultContract: bo.borrowVault }, kp, got, st); } catch (e) { if (/TIMEOUT/i.test(String(e.message || ''))) { st('shield submitted — confirming…'); return; } throw e; } bo.hashes = { ...(bo.hashes || {}), borrowReshield: h }; bo.reshielded = got.toString(); putSwap(bo); refresh().catch(() => {}); }
  try { const hp = await readHealth(bo); if (hp) { bo.hf = isFinite(hp.hf) ? hp.hf.toFixed(2) : '∞'; bo.collU = hp.collU.toString(); bo.debtU = hp.debtU.toString(); putSwap(bo); } } catch (e) {}
}
async function _driveBorrow(bo, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(bo.index); const bPub = kp.publicKey();
  const acctOf = async () => { try { return await server.loadAccount(bPub); } catch (e) { if (e && e.response && e.response.status === 404) return null; throw e; } };
  const assetBal = (acc) => bo.collNative ? (xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0') - BigInt(bo.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === bo.collAsset && b.asset_issuer === bo.collIssuer)) || {}).balance || '0');
  const borrowBal = (acc) => bo.borrowNative ? (xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0') - BigInt(bo.buffer || '0')) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === bo.borrowAsset && b.asset_issuer === bo.borrowIssuer)) || {}).balance || '0');
  let acc = await acctOf();
  if (!acc) {                                                          // STEP 0: sponsor burner + trustlines (collateral-receive + borrow-receive)
    st('preparing a private position wallet…');
    const tls = []; if (!bo.collNative) tls.push({ code: bo.collAsset, issuer: bo.collIssuer }); if (!bo.borrowNative && !(bo.borrowAsset === bo.collAsset)) tls.push({ code: bo.borrowAsset, issuer: bo.borrowIssuer });
    const sp = await rsSponsor(bPub, tls, '2'); bo.sponsorG = sp.sponsor; putSwap(bo);
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await acctOf(); }
    if (!acc) throw new Error('position wallet not live yet — Check the card');
    bo.buffer = xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0').toString();
    bo.state = 'funding'; putSwap(bo);
  }
  if (!bo.opened) { try { const pos = await blendRead(bo.pool, 'get_positions', scAddr(bPub)); if (mapIdx(pos.liabilities, bo.borrowIdx) > 0n) { bo.opened = bo.opened || bo.borrowAmt; bo.state = 'borrowed'; putSwap(bo); } } catch (e) {} } // adopt a landed-but-unpersisted open instead of re-unshielding into a nullifier-reuse dead end
  if (!bo.opened && assetBal(acc) < BigInt(bo.collAmt)) {              // STEP 1: unshield collateral to the burner
    if (A().label !== bo.collAsset) { st('Switch your active asset to ' + bo.collAsset + ' to fund this loan'); return; } // unshield draws from the ACTIVE vault's notes — must match the collateral asset
    st('moving collateral privately to the position wallet…');
    await unshieldOnce(bo, { unshieldAmt: bo.collAmt, vaultContract: bo.collVault }, bPub, BigInt(bo.collAmt), async () => { acc = await acctOf(); return assetBal(acc); }, st, 'coll'); bo.state = 'funded'; putSwap(bo);
    for (let i = 0; i < 24; i++) { await sleep(2500); acc = await acctOf(); if (acc && assetBal(acc) >= BigInt(bo.collAmt)) break; }
    if (!acc || assetBal(acc) < BigInt(bo.collAmt)) throw new Error('collateral not on the wallet yet — Check to retry');
  }
  if (!bo.opened) {                                                    // STEP 2: SupplyCollateral + Borrow in ONE atomic submit
    st('supplying collateral + borrowing ' + fmt(bo.borrowAmt) + ' ' + bo.borrowAsset + '…');
    const a0 = scAddr(bPub);
    const reqVec = sdk.xdr.ScVal.scvVec([blendRequest(2, bo.collSac, BigInt(bo.collAmt)), blendRequest(4, bo.borrowSac, BigInt(bo.borrowAmt))]);
    let h; try { h = await burnerInvoke(kp, bo.pool, 'submit', [a0, a0, a0, reqVec], st); }
    catch (e) { const m = String((e && e.message) || ''); if (/Error\(Contract/.test(m)) { bo.state = 'failed'; bo.failReason = (/#(\d+)/.exec(m) || [])[0] || 'contract error'; putSwap(bo); st('open rejected (' + bo.failReason + ') — collateral is safe, tap Recover'); } throw e; } // deterministic revert (e.g. #1224 min-collateral): mark failed so the poller stops retrying and the card offers Recover
    bo.hashes = { ...(bo.hashes || {}), open: h }; bo.opened = bo.borrowAmt; bo.state = 'borrowed'; putSwap(bo);
  }
  acc = await acctOf();                                                // STEP 3: reshield the BORROWED asset to the user's vault for it
  const got = borrowBal(acc);
  if (got > 0n && !bo.reshielded) {
    st('shielding the borrowed ' + bo.borrowAsset + ' into your balance…');
    let h; try { h = await depositAsBurner({ vaultContract: bo.borrowVault }, kp, got, st); } catch (e) { if (/TIMEOUT/i.test(String(e.message || ''))) { st('shield submitted — confirming…'); return; } throw e; }
    bo.hashes = { ...(bo.hashes || {}), borrowReshield: h }; bo.reshielded = got.toString(); putSwap(bo);
    refresh().catch(() => {});
  }
  try { const hp = await readHealth(bo); if (hp) { bo.hf = isFinite(hp.hf) ? hp.hf.toFixed(2) : '∞'; bo.collU = hp.collU.toString(); bo.debtU = hp.debtU.toString(); putSwap(bo); } } catch (e) {}
}
async function startBorrow() {
  if (!wallet || proving) return;
  const pick = boState.picked; if (!pick) return toast('Pick a pool');
  const other = otherAsset(); const src = srcDesc(); const ct = boState.collTarget || src;
  if (ct.code === other.label) return toast('Collateral and borrow asset must differ — pick another collateral');
  const xcoll = ct.code !== src.code;
  let coll, borrow;
  try { coll = xlmToStroops(($('#boColl').value || '').trim() || '0'); borrow = xlmToStroops(($('#boBorrow').value || '').trim() || '0'); } catch { return toast('Enter amounts'); }
  if (coll <= 0n || borrow <= 0n) return toast('Enter collateral + borrow amounts');
  const effColl = xcoll ? BigInt(Math.floor(Number(coll) * (boState.collRate || 0))) : coll; // est post-swap collateral for the pre-check
  if (effColl > 0n) { const maxS = boMaxBorrowStroops(pick, effColl); if (maxS != null && Number(borrow) > maxS) return toast('Over the borrow limit — max right now: ' + (Math.floor(maxS / 1e5) / 100).toFixed(2) + ' ' + other.label + '. Tap 50% of max.'); }
  const mc = boMinCollShort(pick, effColl); if (mc) return toast('This pool needs ≥ $' + (mc.min / 1e7).toFixed(2) + ' of collateral (you have ≈ $' + (mc.have / 1e7).toFixed(2) + '). Supply more ' + ct.code + ' — e.g. ' + (mc.min / 1e7 / ((pick.priceC / 1e7) * (pick.cFactor / 1e7))).toFixed(1) + '+ ' + ct.code + '.'); // Blend V2 MinCollateralNotMet (#1224) — never strand collateral on a burner for a borrow that can't open
  const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n); // collateral is unshielded by ONE 2-in join-split → capped at the 2 largest notes. Gas is XLM-sponsored and the unshield takes NO collateral-asset fee (unshieldToBurner: publicAmount=-coll, change=sumIn-coll), so the true limit is exactly coll ≤ top2 — no envelope needed.
  if (coll > top2) return toast('Not enough shielded ' + src.code + ' in your 2 largest notes — max collateral now: ' + fmt(top2) + ' ' + src.code + '. Consolidate notes (send to yourself) to post more.');
  const hfNow = (($('#boHf') && $('#boHf').textContent) || '').trim() || '—';
  const okC = await confirmSheet({ title: 'Confirm private borrow', rows: [['Borrow', ($('#boBorrow').value || '') + ' ' + other.label], ['Collateral', ($('#boColl').value || '') + ' ' + src.code + (xcoll ? ' → ' + ct.code : '')], ['Health after', hfNow]], button: 'Borrow privately', note: 'You must watch the health factor and repay — there is no auto-defense against liquidation.' });
  if (!okC) return;
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const bo = { dir: 'borrow', index: idx, ephG: kp.publicKey(), pool: pick.pool, poolName: pick.name, borrowApr: pick.borrowApr, xcoll, slippageBps: 200,
    srcVault: src.contract, srcAsset: src.code, srcIssuer: src.issuer || null, srcNative: !!src.native, srcSac: BLEND.sac[src.code],
    collVault: src.contract, collAsset: ct.code, collIssuer: ct.issuer || null, collNative: !!ct.native, collSac: ct.sac || BLEND.sac[ct.code], collIdx: pick.collIdx,
    borrowVault: other.contract, borrowAsset: other.label, borrowIssuer: other.issuer || null, borrowNative: !!other.native, borrowSac: BLEND.sac[other.label], borrowIdx: pick.borrowIdx,
    collSrcAmt: coll.toString(), collAmt: xcoll ? '0' : coll.toString(), borrowAmt: borrow.toString(), state: 'new', hashes: {}, ts: Date.now() };
  putSwap(bo);
  const ov = ovOpen({ title: 'Private borrow', toK: 'Borrow', amtK: 'Collateral', doneH: 'Loan opened' });
  $('#ovTo').className = 'v'; $('#ovTo').textContent = 'borrow ' + other.label; $('#ovAmt').className = 'v'; $('#ovAmt').textContent = ($('#boColl').value || '') + ' ' + src.code + (xcoll ? ' → ' + ct.code : '') + ' collateral';
  const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await driveBorrow(bo, st);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `Borrowed ${esc(other.label)} against ${fmt(coll)} ${esc(src.code)}${xcoll ? ' (collateral swapped to ' + esc(ct.code) + ')' : ''}, via a one-time wallet.<br/>It's in your shielded balance. <b>Watch the health factor</b> and Repay before it drops.`;
    boPoll();
  } catch (e) { if (bo.state === 'new') { bo.state = 'failed'; putSwap(bo); } ovFail(e.message); }
  finally { proving = false; }
}
async function checkBorrow(i) { const bo = loadSwaps().find((x) => x.index === i && x.dir === 'borrow'); if (!bo) return; if (bo.state === 'done') return toast('Closed'); toast('Checking…'); try { await (bo.state === 'repaid' ? repayBorrow(bo.index, (m) => toast(m, 1600)) : driveBorrow(bo, (m) => toast(m, 1600))); toast('Status: ' + bo.state + (bo.hf ? ' · HF ' + bo.hf : '')); boPoll(); } catch (e) { toast((e.message || '').slice(0, 90), 4500); } }
// repay: unshield (debt+buffer) of the BORROWED asset (must be active) -> submit([Repay, WithdrawCollateral]) -> reshield collateral -> burn.
// Phase-tracked (stepper) + timeout-graceful; the post-repay unwind (reshield/close) auto-continues via the poller. `say` = quiet when poller-driven.
async function repayBorrow(i, say) {
  const bo = loadSwaps().find((x) => x.index === i && x.dir === 'borrow'); if (!bo) return;
  if (bo.xcoll) return repayBorrowX(bo, say);
  if (bo.state === 'done') return toast('Already closed'); if (_boBusy.has(bo.index)) return toast('Working…');
  if (bo.state !== 'repaid' && A().label !== bo.borrowAsset) return toast('Switch your active asset to ' + bo.borrowAsset + ' to repay');
  say = say || ((m) => toast(m, 1500));
  _boBusy.add(bo.index);
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  try {
    const kp = await ephKp(bo.index); const bPub = kp.publicKey();
    const debtNeed = (BigInt(bo.debtU || bo.borrowAmt) * 10100n / 10000n) + 1000000n; // UNSHIELD this much (debt + ~1% interest buffer + 0.1) so the burner has margin
    const debtCover = BigInt(bo.debtU || bo.borrowAmt);               // SUFFICIENCY threshold = the actual debt — Blend caps the repay to it + refunds excess, so this much on the burner is enough (debtNeed's padding must NOT gate repayability, or gas eating into the buffer wedges the flow ~0.006 short forever)
    const have = (() => { const u = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index))); return u.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n); })();
    const legBal = (acc, native, codeA, issuerA) => native ? (xlmToStroops((((acc && acc.balances) || []).find((b) => b.asset_type === 'native') || {}).balance || '0') - BigInt(bo.buffer || '0')) : xlmToStroops((((acc && acc.balances) || []).find((b) => b.asset_code === codeA && b.asset_issuer === issuerA) || {}).balance || '0');
    const borrowBal = (acc) => legBal(acc, bo.borrowNative, bo.borrowAsset, bo.borrowIssuer);
    let acc = await server.loadAccount(bPub).catch(() => null);
    let alreadyRepaid = bo.state === 'repaid';
    if (!alreadyRepaid) { try { const pos = await blendRead(bo.pool, 'get_positions', scAddr(bPub)); if (mapIdx(pos.liabilities, bo.borrowIdx) <= 0n) alreadyRepaid = true; } catch (e) {} } // adopt a landed-but-unpersisted repay instead of re-unshielding into a nullifier-reuse dead end
    if (alreadyRepaid) { if (bo.state !== 'repaid') { bo.state = 'repaid'; putSwap(bo); } }
    else {
      if (!acc || borrowBal(acc) < debtCover) {                        // only unshield if the burner can't already cover the DEBT (retry-safe — no double-unshield). NOTE: note-spend only on a user tap, never poller-driven.
        if (debtNeed > have) return toast('Need ~' + fmt(debtNeed) + ' shielded ' + bo.borrowAsset + ' to repay');
        bo.phase = 'fund'; putSwap(bo); say('Moving repay funds privately…');
        await unshieldOnce(bo, { unshieldAmt: debtNeed.toString(), vaultContract: bo.borrowVault }, bPub, debtCover, async () => { acc = await server.loadAccount(bPub).catch(() => null); return borrowBal(acc); }, say, 'repay');
        let landed = false; for (let i2 = 0; i2 < 24; i2++) { await sleep(2500); acc = await server.loadAccount(bPub).catch(() => null); if (acc && borrowBal(acc) >= debtCover) { landed = true; break; } }
        if (!landed) throw new Error('repay funds not on the wallet yet — tap Repay to retry');
      }
      bo.phase = 'repay'; putSwap(bo); say('Repaying + withdrawing collateral…');
      const a0 = scAddr(bPub);
      const repayAmt = borrowBal(acc);                                 // repay the full burner balance; Blend caps to the actual debt + refunds the excess -> fully clears, no InvalidHf on the MAX withdraw
      if (await stepOrTimeout(() => burnerInvoke(kp, bo.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(5, bo.borrowSac, repayAmt), blendRequest(3, bo.collSac, BigInt(bo.collAmt || '0') * 100n)])], say))) { say('Still confirming the repayment — continues automatically'); return; }
      bo.state = 'repaid'; putSwap(bo);
    }
    // reshield BOTH the withdrawn collateral AND any repay refund (excess borrowed asset) back to the user's vaults
    bo.phase = 'reshield'; putSwap(bo);
    for (const leg of [{ vault: bo.collVault || vaultForCode(bo.collAsset), native: bo.collNative, code: bo.collAsset, issuer: bo.collIssuer }, { vault: bo.borrowVault || vaultForCode(bo.borrowAsset), native: bo.borrowNative, code: bo.borrowAsset, issuer: bo.borrowIssuer }]) {
      const a2 = await server.loadAccount(bPub).catch(() => null); const amt = legBal(a2, leg.native, leg.code, leg.issuer);
      const floor = leg.native ? 10000000n : 0n;                      // native: a small refund (<1 XLM) rides the merge to the sponsor — reshielding it would cost more gas than it's worth AND wedges the close; non-native: drain fully so the trustline can close
      if (amt > floor) { say('Reshielding ' + fmt(amt) + ' ' + leg.code + '…'); if (await stepOrTimeout(() => depositAsBurner({ vaultContract: leg.vault }, kp, amt, () => {}), (h) => { bo.hashes = { ...(bo.hashes || {}), ['reshield_' + leg.code]: h }; })) { say('Reshield confirming — continues automatically'); putSwap(bo); return; } putSwap(bo); refresh().catch(() => {}); } // a TIMEOUT/error must NOT fall through to the merge (F1: that would sweep un-reshielded native to the sponsor)
    }
    const accF = await server.loadAccount(bPub).catch(() => null);
    if (!accF) { bo.phase = 'done'; bo.state = 'done'; putSwap(bo); return; }             // burner already merged => closed
    if (notCleanToClose(accF)) { bo.phase = 'reshield'; putSwap(bo); say('Still settling — continues automatically'); return; } // never merge with a non-native balance still on the burner
    bo.phase = 'close'; putSwap(bo); say('Closing the one-time wallet…');
    const ops = []; for (const b of (accF.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
    ops.push(sdk.Operation.accountMerge({ destination: bo.sponsorG || bPub }));
    if (await stepOrTimeout(() => submitEph(kp, ops), (r) => { bo.hashes = { ...(bo.hashes || {}), burn: r.hash }; })) { say('Reshielded ✓ — finishing close…'); return; }
    bo.phase = 'done'; bo.state = 'done'; putSwap(bo); toast('Repaid + reshielded ✓');
  } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
  finally { _boBusy.delete(bo.index); }
}
// cross-collateral repay: unshield debt -> Repay + WithdrawCollateral(MAX) -> swap COLLATERAL→SOURCE -> reshield source + refund -> burn. Phase-tracked + timeout-graceful; unwind auto-continues.
async function repayBorrowX(bo, say) {
  if (bo.state === 'done') return toast('Already closed'); if (_boBusy.has(bo.index)) return toast('Working…');
  if (!bo.repaid && A().label !== bo.borrowAsset) return toast('Switch your active asset to ' + bo.borrowAsset + ' to repay'); // active-asset only needed to unshield the debt; post-repay unwind doesn't
  say = say || ((m) => toast(m, 1500));
  _boBusy.add(bo.index);
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  try {
    const kp = await ephKp(bo.index); const bPub = kp.publicKey();
    const natStr = (acc) => (((acc && acc.balances) || []).find((b) => b.asset_type === 'native') || {}).balance || '0';
    const bal = (acc, native, code, issuer) => native ? (xlmToStroops(natStr(acc)) - BigInt(bo.buffer || '0')) : xlmToStroops((((acc && acc.balances) || []).find((b) => b.asset_code === code && b.asset_issuer === issuer) || {}).balance || '0');
    const borrowBal = (acc) => bal(acc, bo.borrowNative, bo.borrowAsset, bo.borrowIssuer);
    const collBal = (acc) => bal(acc, bo.collNative, bo.collAsset, bo.collIssuer);
    const srcBal = (acc) => bal(acc, bo.srcNative, bo.srcAsset, bo.srcIssuer);
    const debtNeed = (BigInt(bo.debtU || bo.borrowAmt) * 10100n / 10000n) + 1000000n; // UNSHIELD this much (debt + ~1% + 0.1) for margin
    const debtCover = BigInt(bo.debtU || bo.borrowAmt);               // SUFFICIENCY = the actual debt (Blend caps + refunds); padding must NOT gate repayability
    const haveShielded = (() => { const u = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index))); return u.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n); })();
    let acc = await server.loadAccount(bPub).catch(() => null);
    if (!bo.repaid) { let cleared = false; try { const pos = await blendRead(bo.pool, 'get_positions', scAddr(bPub)); if (mapIdx(pos.liabilities, bo.borrowIdx) <= 0n) cleared = true; } catch (e) {} if (cleared) { bo.repaid = true; bo.state = 'repaid'; putSwap(bo); acc = await server.loadAccount(bPub).catch(() => null); } } // adopt a landed-but-unpersisted repay instead of re-unshielding into a dead end
    if (!bo.repaid) {
      if (!acc || borrowBal(acc) < debtCover) {                        // unshield repay funds only if the burner can't cover the DEBT (retry-safe). NOTE: note-spend only on a user tap, never poller-driven.
        if (debtNeed > haveShielded) return toast('Need ~' + fmt(debtNeed) + ' shielded ' + bo.borrowAsset + ' to repay');
        bo.phase = 'fund'; putSwap(bo); say('Moving repay funds privately…');
        await unshieldOnce(bo, { unshieldAmt: debtNeed.toString(), vaultContract: bo.borrowVault }, bPub, debtCover, async () => { acc = await server.loadAccount(bPub).catch(() => null); return borrowBal(acc); }, say, 'repay');
        let landed = false; for (let i2 = 0; i2 < 24; i2++) { await sleep(2500); acc = await server.loadAccount(bPub).catch(() => null); if (acc && borrowBal(acc) >= debtCover) { landed = true; break; } }
        if (!landed) throw new Error('repay funds not on the wallet yet — tap Repay to retry');
      }
      bo.phase = 'repay'; putSwap(bo); say('Repaying + withdrawing collateral…');
      const a0 = scAddr(bPub); const repayAmt = borrowBal(acc);        // repay full burner balance; Blend caps to debt + refunds excess
      if (await stepOrTimeout(() => burnerInvoke(kp, bo.pool, 'submit', [a0, a0, a0, sdk.xdr.ScVal.scvVec([blendRequest(5, bo.borrowSac, repayAmt), blendRequest(3, bo.collSac, BigInt(bo.collAmt || '0') * 100n)])], say))) { say('Still confirming the repayment — continues automatically'); return; }
      bo.repaid = true; bo.state = 'repaid'; putSwap(bo); acc = await server.loadAccount(bPub).catch(() => null);
    }
    if (!acc) { bo.phase = 'done'; bo.state = 'done'; putSwap(bo); return; }
    if (!bo.collSwappedBack && collBal(acc) > 0n) {                    // swap the withdrawn COLLATERAL back to SOURCE
      bo.phase = 'swap'; putSwap(bo); say('Swapping ' + bo.collAsset + ' → ' + bo.srcAsset + '…');
      if (await stepOrTimeout(() => burnerSwap(kp, asAsset({ native: bo.collNative, code: bo.collAsset, issuer: bo.collIssuer }), asAsset({ native: bo.srcNative, code: bo.srcAsset, issuer: bo.srcIssuer }), stroopsToAmt(collBal(acc)), bo.slippageBps || 200, say), (r) => { bo.hashes = { ...(bo.hashes || {}), collSwapBack: r.hash }; bo.collSwappedBack = true; })) { say('Still confirming the swap — continues automatically'); putSwap(bo); return; }
      putSwap(bo); acc = await server.loadAccount(bPub).catch(() => null); if (!acc) { bo.phase = 'done'; bo.state = 'done'; putSwap(bo); return; }
    }
    bo.phase = 'reshield'; putSwap(bo);
    for (const leg of [{ vault: bo.srcVault || vaultForCode(bo.srcAsset), bal: srcBal, code: bo.srcAsset, native: bo.srcNative }, { vault: bo.borrowVault || vaultForCode(bo.borrowAsset), bal: borrowBal, code: bo.borrowAsset, native: bo.borrowNative }]) { // reshield source (from coll swap-back) + any debt refund
      const a2 = await server.loadAccount(bPub).catch(() => null); const amt = leg.bal(a2);
      const floor = leg.native ? 10000000n : 0n;                      // native: a small refund (<1 XLM) rides the merge — reshielding it costs more gas than it's worth AND wedges the close; non-native: drain fully so the trustline can close
      if (amt > floor) { say('Reshielding ' + fmt(amt) + ' ' + leg.code + '…'); if (await stepOrTimeout(() => depositAsBurner({ vaultContract: leg.vault }, kp, amt, () => {}), (h) => { bo.hashes = { ...(bo.hashes || {}), ['reshield_' + leg.code]: h }; })) { say('Reshield confirming — continues automatically'); putSwap(bo); return; } putSwap(bo); refresh().catch(() => {}); } // TIMEOUT/error must NOT fall through to the merge (F1)
    }
    const accF = await server.loadAccount(bPub).catch(() => null);
    if (!accF) { bo.phase = 'done'; bo.state = 'done'; putSwap(bo); return; }
    if (notCleanToClose(accF)) { bo.phase = 'reshield'; putSwap(bo); say('Still settling — continues automatically'); return; } // never merge with a non-native balance still on the burner
    bo.phase = 'close'; putSwap(bo); say('Closing the one-time wallet…');
    const ops = []; for (const b of (accF.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
    ops.push(sdk.Operation.accountMerge({ destination: bo.sponsorG || bPub }));
    if (await stepOrTimeout(() => submitEph(kp, ops), (r) => { bo.hashes = { ...(bo.hashes || {}), burn: r.hash }; })) { say('Reshielded ✓ — finishing close…'); return; }
    bo.phase = 'done'; bo.state = 'done'; putSwap(bo); toast('Repaid + reshielded ✓');
  } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
  finally { _boBusy.delete(bo.index); }
}
const BO_ACTIVE = ['new', 'funding', 'funded'];
function boPoll() {
  clearTimeout(_boPoll);
  const run = async () => {
    for (const bo of loadSwaps().filter((x) => x.dir === 'borrow' && BO_ACTIVE.includes(x.state))) { try { await driveBorrow(bo); } catch (e) { console.log('[bo]', bo.index, e.message); } }
    for (const bo of loadSwaps().filter((x) => x.dir === 'borrow' && x.state === 'repaid')) { try { await repayBorrow(bo.index, () => {}); } catch (e) { console.log('[bo rp]', bo.index, e.message); } } // auto-continue the post-repay unwind (reshield/close); never triggers a note-spend (bo.repaid already true)
    if (loadSwaps().some((x) => x.dir === 'borrow' && (BO_ACTIVE.includes(x.state) || x.state === 'repaid'))) _boPoll = setTimeout(run, 8000);
  };
  _boPoll = setTimeout(run, 6000);
}
async function initBorrowScreen() {
  renderBorrows();
  $('#boBal') && ($('#boBal').textContent = fmt(lastShieldedBal) + ' ' + A().label);
  $('#boBorrowAsset') && ($('#boBorrowAsset').textContent = otherAsset().label);
  $('#boBorrowPill') && ($('#boBorrowPill').textContent = otherAsset().label);
  boState.borrowTouched = false; boState.collRate = 0;
  { const ci = $('#boColl'), bi = $('#boBorrow'), sb = $('#boSafe'); if (ci) ci.oninput = onBoCollInput; if (bi) bi.oninput = onBoBorrowInput; if (sb) sb.onclick = setSafeBorrow; }
  try { await xTargets(); } catch (e) {}
  boState.collTarget = (ldState.targets || []).find((t) => t.code === A().label) || srcDesc(); // default collateral = active (same-asset, no swap)
  renderBoColls();
  await loadBorrowPools();
  if (loadSwaps().some((x) => x.dir === 'borrow' && (BO_ACTIVE.includes(x.state) || x.state === 'repaid'))) boPoll();
}
async function loadBorrowPools() { // discover pools holding the chosen collateral + the borrow (other vault) asset
  const el = $('#boPools'); if (el) el.innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  boState.collTarget = boState.collTarget || srcDesc(); boState.xcoll = boState.collTarget.code !== A().label;
  try {
    const other = otherAsset(); const cs = boState.collTarget.sac || BLEND.sac[boState.collTarget.code], bs = BLEND.sac[other.label]; const ps = [];
    for (const p of (await poolRegistry())) {
      try { const reserves = (await blendRead(p.id, 'get_reserve_list')).map(String); const ci = reserves.indexOf(cs), bi = reserves.indexOf(bs); if (ci < 0 || bi < 0) continue;
        const cr = await blendRead(p.id, 'get_reserve', scAddr(cs)); const ccfg = cr.config || {};
        const br = await blendRead(p.id, 'get_reserve', scAddr(bs)); const d = br.data || br, cfg = br.config || {};
        const dSup = BigInt(d.d_supply || 0), bSup = BigInt(d.b_supply || 0), dRate = BigInt(d.d_rate || 0), bRate = BigInt(d.b_rate || 0);
        const borrowed = dSup * dRate / BLEND.S12, supplied = bSup * bRate / BLEND.S12; const util = supplied > 0n ? Number(borrowed * 10000n / supplied) / 10000 : 0;
        let priceC = 0, priceD = 0, minColl = 0; try { const pc = await blendRead(p.id, 'get_config'); const oracle = String((pc && pc.oracle) || ''); minColl = Number((pc && pc.min_collateral) || 0); priceC = Number(await oraclePrice(oracle, cs)); priceD = Number(await oraclePrice(oracle, bs)); } catch (e) {}
        ps.push({ pool: p.id, name: p.name, collIdx: ci, borrowIdx: bi, util, liquidity: (supplied - borrowed).toString(),
          borrowApr: irModel(cfg, util), cFactor: Number(ccfg.c_factor || 0), lFactor: Number(cfg.l_factor || 0), priceC, priceD, minColl }); // minColl = pool's min effective collateral (oracle base units) required to open a borrow (Blend V2 MinCollateralNotMet=#1224)
      } catch (e) {}
    }
    ps.sort((a, b) => a.borrowApr - b.borrowApr); boState.pools = ps; boState.picked = ps[0] || null; renderBoPools(); boQuote();
  } catch (e) { if (el) { el.innerHTML = `<div class="errow"><b>Couldn't read the pools</b><small>${esc((e && e.message) || 'network error')}</small><div class="erracts"><button class="btn sm ghost" data-retry>Try again</button></div></div>`; const r = el.querySelector('[data-retry]'); if (r) r.onclick = () => loadBorrowPools(); } }
}
function renderBoColls() { // collateral picker: active asset (same-asset) + exotics; exclude the borrow asset
  const el = $('#boColls'); if (!el) return; const other = otherAsset().label;
  const opts = (ldState.targets || []).filter((t) => t.code !== other);
  if (!opts.length) { el.innerHTML = ''; return; }
  el.innerHTML = opts.map((t) => `<button class="xchip${boState.collTarget && boState.collTarget.code === t.code ? ' on' : ''}" data-code="${esc(t.code)}">${esc(t.code)}${t.code !== A().label ? '<i>swap</i>' : ''}</button>`).join('');
  el.querySelectorAll('.xchip').forEach((b) => (b.onclick = () => { boState.collTarget = (ldState.targets || []).find((x) => x.code === b.dataset.code) || boState.collTarget; boState.borrowTouched = false; boState.collRate = 0; renderBoColls(); loadBorrowPools(); }));
}
function renderBoPools() {
  const el = $('#boPools'); if (!el) return; const ps = boState.pools;
  if (!ps.length) { el.innerHTML = '<div class="empty">No pool with ' + esc((boState.collTarget || {}).code || A().label) + ' + ' + esc(otherAsset().label) + '</div>'; return; }
  el.innerHTML = ps.map((p) => `<button class="poolrow${boState.picked && boState.picked.pool === p.pool ? ' on' : ''}" data-pool="${p.pool}"><span class="pn">${esc(p.name)}</span><span class="papy">${(p.borrowApr * 100).toFixed(2)}%<small>borrow APR est.</small></span><span class="pu mono">${(p.util * 100).toFixed(0)}% used · ${fmtCompact(p.liquidity)} free</span></button>`).join('');
  el.querySelectorAll('.poolrow').forEach((b) => (b.onclick = () => { boState.picked = boState.pools.find((x) => x.pool === b.dataset.pool); renderBoPools(); if (!boState.borrowTouched) fillSafeBorrow(); boQuote(); }));
}
// Live borrow quote: max borrowable for the entered collateral, borrow APR, and the resulting health factor (cross-coll: quote the collateral swap first).
let _boqT = null, _boqTok = 0;
function scheduleBoQuote() { clearTimeout(_boqT); _boqT = setTimeout(boQuote, 240); }
// Blend V2 pools require a MIN effective (risk-adjusted) collateral to open a borrow. Returns {min, have} in oracle base units (7-dec USD) when below, else null.
function boMinCollShort(p, effCollStroops) {
  const min = Number((p && p.minColl) || 0); if (!(min > 0) || !(p && p.priceC > 0)) return null;
  const have = Number(effCollStroops) * p.priceC * ((p.cFactor || 0) / 1e7) / 1e7;
  return have < min ? { min, have } : null;
}
function boMaxBorrowStroops(p, collStroops) { // borrow-asset stroops at HF=1.0, capped by pool liquidity
  if (!p || !p.cFactor || !(p.priceC > 0) || !(p.priceD > 0)) return null;
  const cap = Number(collStroops) * (p.priceC / p.priceD) * (p.cFactor / 1e7) * (p.lFactor / 1e7);
  return Math.min(cap, Number(p.liquidity || '0'));
}
function boEffColl() { // estimated post-swap collateral (stroops): cross-coll uses the cached swap rate, same-asset is 1:1
  let Csrc = 0n; try { Csrc = xlmToStroops(($('#boColl').value || '').trim() || '0'); } catch (e) {}
  const src = srcDesc(), ct = boState.collTarget || src;
  return ct.code !== src.code ? BigInt(Math.floor(Number(Csrc) * (boState.collRate || 0))) : Csrc;
}
async function boQuote() {
  const det = $('#boDetails'), btn = $('#boStartBtn'), p = boState.picked, other = otherAsset().label, src = srcDesc(), ct = boState.collTarget || src, xcoll = ct.code !== src.code;
  let Csrc = 0n, D = 0n;
  try { Csrc = xlmToStroops(($('#boColl').value || '').trim() || '0'); } catch (e) {}
  if (!p || Csrc <= 0n) { det && det.classList.add('hide'); if (btn) btn.disabled = false; return; }
  let collStroops = Csrc; const myTok = ++_boqTok; const gr = $('#boGetRow');
  if (xcoll) { // quote source→collateral, cache the rate, refresh the safe auto-fill
    let est = 0; try { const q = await quoteSwapG(asAsset(src), asAsset({ native: ct.native, code: ct.code, issuer: ct.issuer }), String(Number(Csrc) / 1e7)); if (myTok !== _boqTok) return; est = q ? Number(q.destination_amount) : 0; } catch (e) { if (myTok !== _boqTok) return; est = 0; }
    boState.collRate = est > 0 ? est / (Number(Csrc) / 1e7) : 0; collStroops = BigInt(Math.floor(est * 1e7));
    if (gr) gr.style.display = ''; $('#boGet') && ($('#boGet').textContent = est > 0 ? '≈ ' + (est < 10 ? est.toFixed(4) : est.toFixed(2)) + ' ' + ct.code : 'no route');
  } else if (gr) gr.style.display = 'none';
  if (!boState.borrowTouched) fillSafeBorrow(); // auto-fill the safe borrow for BOTH same-asset AND cross-collateral, once the pool + (for xcoll) the swap rate are known — fixes borrow stuck at 0 when collateral is the active asset or was typed before the pool loaded
  try { D = xlmToStroops(($('#boBorrow').value || '').trim() || '0'); } catch (e) {}
  const maxS = boMaxBorrowStroops(p, collStroops);
  if (maxS == null || collStroops <= 0n) { det && det.classList.add('hide'); if (btn) btn.disabled = false; return; }
  const max = maxS / 1e7, dNum = Number(D) / 1e7, hf = dNum > 0 ? max / dNum : Infinity;
  const capped = Number(collStroops) * (p.priceC / p.priceD) * (p.cFactor / 1e7) * (p.lFactor / 1e7) > Number(p.liquidity || '0');
  const f4 = (x) => x.toLocaleString('en-US', { maximumFractionDigits: x < 10 ? 4 : 2 });
  $('#boMax') && ($('#boMax').textContent = (Math.floor(max * 100) / 100).toFixed(2) + ' ' + other + (capped ? ' · capped by liquidity' : '')); // max borrow floors DOWN — never promise more than clears
  $('#boApr') && ($('#boApr').textContent = (p.borrowApr * 100).toFixed(2) + '%');
  $('#boLiq') && ($('#boLiq').textContent = fmtCompact(p.liquidity) + ' ' + other);
  const hfEl = $('#boHf');
  if (hfEl) {
    hfEl.textContent = dNum > 0 ? (isFinite(hf) ? hf.toFixed(2) : '∞') + (hf < 1 ? '  ✕ over limit' : hf < 1.5 ? '  ⚠ risky' : '  ✓ safe') : '—';
    hfEl.className = 'dv mono ' + (dNum <= 0 ? '' : hf < 1 ? 'bad' : hf < 1.5 ? 'warn' : '');
  }
  const mc = boMinCollShort(p, collStroops); // pool minimum collateral (would revert #1224 MinCollateralNotMet)
  if (mc && hfEl) { hfEl.textContent = 'need ≥ $' + (mc.min / 1e7).toFixed(2) + ' collateral (≈ $' + (mc.have / 1e7).toFixed(2) + ')'; hfEl.className = 'dv mono bad'; }
  det && det.classList.remove('hide');
  if (btn) btn.disabled = !(Csrc > 0n && D > 0n && dNum <= max) || !!mc; // block over-borrow (#1205) AND below-min-collateral (#1224) client-side
}
function fillSafeBorrow() { // write the conservative (50% LTV, HF~2.0) borrowable amount into the Borrow field
  const inp = $('#boBorrow'); if (!inp) return;
  const C = boEffColl();
  const maxS = boMaxBorrowStroops(boState.picked, C);
  if (maxS == null || C <= 0n || maxS <= 0) { inp.value = ''; return; }
  const safe = (maxS * 0.5) / 1e7;
  inp.value = safe < 10 ? safe.toFixed(4) : safe.toFixed(2);
}
function onBoCollInput() { // collateral changed: auto-fill a safe borrow unless the user typed their own
  let C = 0n; try { C = xlmToStroops(($('#boColl').value || '').trim() || '0'); } catch (e) {}
  if (C <= 0n) boState.borrowTouched = false; // clearing collateral re-arms the auto-fill
  if (!boState.borrowTouched) fillSafeBorrow();
  scheduleBoQuote();
}
function onBoBorrowInput() { boState.borrowTouched = true; scheduleBoQuote(); } // user took manual control
function setSafeBorrow() { // SAFE 50% button: reset to the safe amount even after manual edits
  const p = boState.picked; if (!p) return toast('Pick a pool first');
  let C = 0n; try { C = xlmToStroops(($('#boColl').value || '').trim() || '0'); } catch (e) {}
  if (C <= 0n) return toast('Enter collateral first');
  boState.borrowTouched = false; fillSafeBorrow(); boQuote();
}
async function renderBorrows() {
  const el = $('#boList'); if (!el || !wallet) return;
  const a = loadSwaps().filter((x) => x.dir === 'borrow');
  const changed = setList(el, a.length ? a.map(borrowCardHtml).join('') : '<div class="empty"><b>No loans yet</b><small>Borrow against shielded collateral through a one-time wallet.</small></div>');
  if (changed) el.querySelectorAll('button[data-act]').forEach((b) => (b.onclick = () => { const i = +b.dataset.i, act = b.dataset.act; if (act === 'rp') repayBorrow(i); else if (act === 'ck') checkBorrow(i); else if (act === 'bforce') forceUnwindBorrow(i); else if (act === 'brescue') rescueBorrow(i); else if (act === 'brecover') recoverBorrow(i); else if (act === 'key') revealSwapKey(i); else if (act === 'dismissx') removeSwap(i); }));
  updateNavDots();
}
// F3 borrow escape hatch — Force: retry the repay/unwind accepting up to 10% slippage on the collateral return swap (stays private)
async function forceUnwindBorrow(i) {
  const bo = loadSwaps().find((x) => x.index === i && x.dir === 'borrow'); if (!bo) return;
  bo.slippageBps = 1000; putSwap(bo); toast('Forcing unwind at up to 10% slippage…', 2200); await repayBorrowX(bo);
}
// F3 borrow escape hatch — Rescue (last resort, post-repay): de-shield the leftover exotic collateral to your main wallet, then burn. DE-SHIELDS (links it).
async function rescueBorrow(i) {
  const bo = loadSwaps().find((x) => x.index === i && x.dir === 'borrow'); if (!bo || !bo.xcoll) return;
  if (bo.state !== 'repaid') return toast('Repay first (tap Repay/Force), then Rescue the leftover collateral');
  if (_boBusy.has(bo.index)) return toast('Busy — try again'); _boBusy.add(bo.index);
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  try {
    toast('Rescue de-shields collateral to your main wallet (links it) — recovering…', 3000);
    const kp = await ephKp(bo.index); const bPub = kp.publicKey();
    const nStr = (a) => (((a.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0';
    const legBal = (a, native, code, issuer) => native ? (xlmToStroops(nStr(a)) - BigInt(bo.buffer || '0')) : xlmToStroops((((a.balances || []).find((b) => b.asset_code === code && b.asset_issuer === issuer)) || {}).balance || '0');
    let acc = await server.loadAccount(bPub);
    const cBal = legBal(acc, bo.collNative, bo.collAsset, bo.collIssuer);
    if (cBal > 0n) {
      toast('Sending ' + fmt(cBal) + ' ' + bo.collAsset + ' to your wallet…');
      try { await submitEph(kp, [sdk.Operation.payment({ destination: wallet.g, asset: bo.collNative ? sdk.Asset.native() : new sdk.Asset(bo.collAsset, bo.collIssuer), amount: stroopsToAmt(cBal) })]); bo.rescued = cBal.toString(); putSwap(bo); }
      catch (e) { const c = JSON.stringify((e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes) || ''); if (/no_trust|no_destination|no_issuer/.test(c)) throw new Error('your main wallet (' + wallet.g.slice(0, 6) + '…) must exist + trust ' + bo.collAsset + ' first, then Rescue again'); throw e; }
      acc = await server.loadAccount(bPub);
    }
    for (const leg of [{ vault: bo.srcVault, native: bo.srcNative, code: bo.srcAsset, issuer: bo.srcIssuer }, { vault: bo.borrowVault, native: bo.borrowNative, code: bo.borrowAsset, issuer: bo.borrowIssuer }]) { // reshield any source/debt dust
      const a2 = await server.loadAccount(bPub).catch(() => null); if (!a2) break; const amt = legBal(a2, leg.native, leg.code, leg.issuer);
      if (amt > 100000n) { try { const h = await depositAsBurner({ vaultContract: leg.vault }, kp, amt, () => {}); bo.hashes = { ...(bo.hashes || {}), ['reshield_' + leg.code]: h }; putSwap(bo); refresh().catch(() => {}); } catch (e) {} }
    }
    acc = await server.loadAccount(bPub);
    const ops = []; for (const b of (acc.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
    ops.push(sdk.Operation.accountMerge({ destination: bo.sponsorG || bPub }));
    try { const r = await submitEph(kp, ops); bo.hashes = { ...(bo.hashes || {}), burn: r.hash }; bo.state = 'done'; putSwap(bo); renderBorrows(); ovDone('Collateral rescued', (bo.rescued ? `${fmt(bo.rescued)} ${esc(bo.collAsset)} sent to your main wallet <b>${shortG(wallet.g)}</b>.<br/>` : 'The leftover collateral was cleaned up and the one-time wallet closed.<br/>') + '<span class="t-warn">De-shielded — this collateral is now linked to your public wallet.</span>'); return; }
    catch (e) { toast('Rescued — close pending, tap Rescue again', 4000); }
    renderBorrows();
  } catch (e) { toast((e.message || '').slice(0, 100), 5000); }
  finally { _boBusy.delete(bo.index); }
}
// recover a borrow that funded a burner with collateral but could NOT open (e.g. below the pool's min_collateral #1224): reshield the collateral back to your vault + close. Stays private (no de-shield). Refuses if a real pool position exists.
async function recoverBorrow(i) {
  const bo = loadSwaps().find((x) => x.index === i && x.dir === 'borrow'); if (!bo) return;
  if (bo.opened || bo.state === 'borrowed' || bo.state === 'repaid') return toast('Loan is open — use Repay');
  if (_boBusy.has(bo.index)) return toast('Working…'); _boBusy.add(bo.index);
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  try {
    const kp = await ephKp(bo.index); const bPub = kp.publicKey();
    let acc = await server.loadAccount(bPub).catch(() => null);
    if (!acc) { bo.state = 'done'; bo.phase = 'done'; putSwap(bo); return toast('Nothing on the wallet — closed'); }
    try { const pos = await blendRead(bo.pool, 'get_positions', scAddr(bPub)); if (mapIdx(pos.liabilities, bo.borrowIdx) > 0n) { bo.opened = bo.opened || bo.borrowAmt; bo.state = 'borrowed'; putSwap(bo); return toast('Loan is actually open — use Repay'); } } catch (e) {} // safety: never treat a live loan as recoverable
    const collVault = bo.collVault || vaultForCode(bo.collAsset); if (!collVault) return toast('Cannot resolve the ' + bo.collAsset + ' vault — use Key to recover');
    const GAS_KEEP = bo.collNative ? (BigInt(bo.buffer || '0') > 5000000n ? BigInt(bo.buffer) : 15000000n) : 0n; // keep exactly the sponsor's gas buffer (rides the merge back to the sponsor); reshield ALL of your collateral above it. Floor 1.5 XLM if the buffer wasn't recorded.
    const nativeBal = xlmToStroops((((acc.balances || []).find((b) => b.asset_type === 'native')) || {}).balance || '0');
    const amt = bo.collNative ? (nativeBal > GAS_KEEP ? nativeBal - GAS_KEEP : 0n) : xlmToStroops((((acc.balances || []).find((b) => b.asset_code === bo.collAsset && b.asset_issuer === bo.collIssuer)) || {}).balance || '0');
    if (amt > 100000n) {
      toast('Reshielding ' + fmt(amt) + ' ' + bo.collAsset + ' back to your balance…');
      if (await stepOrTimeout(() => depositAsBurner({ vaultContract: collVault }, kp, amt, () => {}), (h) => { bo.hashes = { ...(bo.hashes || {}), recover: h }; bo.reshielded = amt.toString(); })) { toast('Reshield confirming — tap Recover again', 4000); return; }
      refresh().catch(() => {}); acc = await server.loadAccount(bPub).catch(() => null); if (!acc) { toast('Reshielded ✓ — closing…', 3500); return; } // burner can't be gone right after a deposit FROM it — a null is Horizon lag; stay re-drivable (do NOT mark done, or the close strands)
    }
    if (notCleanToClose(acc)) { toast('Still settling — tap Recover again', 4000); return; } // never merge with a non-native balance still on the burner
    const ops = []; for (const b of (acc.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
    ops.push(sdk.Operation.accountMerge({ destination: bo.sponsorG || bPub }));
    if (await stepOrTimeout(() => submitEph(kp, ops), (r) => { bo.hashes = { ...(bo.hashes || {}), burn: r.hash }; })) { toast('Collateral reshielded ✓ — finishing…', 4000); return; }
    bo.state = 'done'; bo.phase = 'done'; putSwap(bo); renderBorrows(); ovDone('Collateral recovered', (bo.reshielded ? `${fmt(bo.reshielded)} ${esc(bo.collAsset)} is back in your shielded balance` : 'Your collateral is back in your shielded balance') + ' — still private, never de-shielded.<br/>The one-time wallet was closed.');
  } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
  finally { _boBusy.delete(bo.index); }
}
function borrowCardHtml(bo) {
  const L = { new: ['Starting…', 'live'], funding: ['Funding…', 'live'], funded: ['Opening…', 'live'], borrowed: ['Borrowed ✓', 'ok'], repaid: ['Closing…', 'live'], done: ['Closed ✓', 'ok'], failed: ['Failed', 'bad'] };
  let [status, tone] = L[bo.state] || ['Working…', 'live'];
  const riskHf = bo.hf && bo.hf !== '∞' && Number(bo.hf) < 1.3;
  const metaBits = [];
  if (bo.state === 'borrowed') {
    const debt = BigInt(bo.debtU || bo.borrowAmt || '0');
    if (debt > 0n) metaBits.push('Owe ' + fmt(debt) + ' ' + esc(bo.borrowAsset));
    if (bo.hf) metaBits.push(riskHf ? `<span class="t-bad">Health ${bo.hf} — risky</span>` : 'Health ' + bo.hf);
    if (bo.borrowApr) metaBits.push((bo.borrowApr * 100).toFixed(2) + '% APR');
  }
  if (bo.xcoll) metaBits.push('collateral via ' + esc(bo.srcAsset));
  const meta = metaBits.join(' · ');
  const title = `${fmt(bo.borrowAmt)} ${esc(bo.borrowAsset)} ← ${fmt(bo.collAmt)} ${esc(bo.collAsset)}`;
  // full repay stepper (from the FIRST Repay tap through the post-repay unwind): Fund → Repay → [Swap] → Reshield → Close
  const wsteps = bo.xcoll ? [{ key: 'fund', t: 'Fund' }, { key: 'repay', t: 'Repay' }, { key: 'swap', t: 'Swap' }, { key: 'reshield', t: 'Reshield' }, { key: 'close', t: 'Close' }] : [{ key: 'fund', t: 'Fund' }, { key: 'repay', t: 'Repay' }, { key: 'reshield', t: 'Reshield' }, { key: 'close', t: 'Close' }];
  const inRepay = bo.phase && bo.phase !== 'done' && (bo.state === 'repaid' || bo.state === 'borrowed');
  const stepper = inRepay ? stepperHtml(wsteps, bo.phase) : '';
  if (inRepay && bo.state === 'borrowed') { status = 'Repaying…'; tone = 'live'; }
  const extra = (bo.state === 'borrowed' && !bo.repaid && A().label !== bo.borrowAsset) ? `<small class="t-hint" style="display:block;margin-top:6px">Switch your active asset to ${esc(bo.borrowAsset)} to repay</small>` : '';
  const menu = [KEY_ITEM()];
  if (bo.xcoll) menu.push({ act: 'bforce', label: 'Force close', hint: 'Up to 10% slippage — stays private' }, { act: 'brescue', label: 'Rescue', hint: 'De-shields to your public wallet', danger: 1, confirm: 1 });
  // pre-open recovery: collateral funded a one-time wallet but the loan couldn't open — bring it home. Also re-arms on a 'done' that reshielded but never merged.
  const unclosed = bo.state === 'done' && (bo.hashes || {}).recover && !(bo.hashes || {}).burn;
  const rec = !bo.opened && (bo.state === 'funded' || bo.state === 'funding' || bo.state === 'failed' || unclosed);
  if (bo.state === 'done') {
    if (rec) return orderCard({ i: bo.index, title, meta, status: 'Close pending', tone: 'live', primary: { act: 'brecover', label: 'Recover' }, secondary: { act: 'dismissx', label: 'Dismiss' } });
    return orderCard({ i: bo.index, title, meta, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' } });
  }
  if (bo.state === 'failed') { menu.push({ act: 'dismissx', label: 'Dismiss' }); return orderCard({ i: bo.index, title, meta, status, tone, primary: rec ? { act: 'brecover', label: 'Recover' } : { act: 'ck', label: 'Retry' }, secondary: rec ? { act: 'ck', label: 'Retry' } : null, menu }); }
  if (bo.state === 'borrowed') return orderCard({ i: bo.index, title, meta, status, tone, stepper, extra, primary: { act: 'rp', label: 'Repay' }, secondary: { act: 'ck', label: 'Check' }, menu });
  if (bo.state === 'repaid') return orderCard({ i: bo.index, title, meta, status, tone, stepper, primary: { act: 'rp', label: 'Continue' }, menu }); // unwind auto-continues; Continue nudges it
  if (rec) menu.push({ act: 'brecover', label: 'Recover', hint: 'Reshield the collateral back to you' });
  return orderCard({ i: bo.index, title, meta, status, tone, secondary: { act: 'ck', label: 'Check' }, menu });
}

// ============ PRIVATE BRIDGE — cross-chain in/out via NEAR Intents 1-Click ============
// UNLINKABLE, NOT confidential: the ZK unshield severs your identity BEFORE the burner touches 1-Click, and a fresh
// per-swap deposit address breaks the public source->dest edge that CCTP/Allbridge leave exposed. But the solver sees
// amounts/addresses/timing, it's CUSTODIAL in-transit, and it runs AML screening (can withhold flagged addresses).
// Stellar origin => depositType ORIGIN_CHAIN + depositMode MEMO; the burner makes ONE memo-tagged USDC payment
// (verified live, client/nibridge_spike.mjs). ZERO Soroban change — reuses ephKp/rsSponsor/unshieldToBurner/depositAsBurner.
const NI = { base: 'https://1click.chaindefuser.com' };
let _niTokens = null, _brBusy = new Set(), _brPoll = null;
let niState = { dir: 'out', srcAmt: '', pick: null, recipient: '' };
const loadBridges = () => loadSwaps().filter((x) => x.dir === 'bridge');
const BR_ACTIVE = ['new', 'funding', 'funded', 'quoted', 'paying', 'awaiting', 'pending'];
// authoritative 1-Click terminal statuses (STALE xchain enums KNOWN_DEPOSIT_TX/EXPIRED kept in the fail set defensively —
// a provider that parks a late deposit as EXPIRED must still route its refund through the reshield path, never a silent strand)
const NI_OK = ['SUCCESS'];
const NI_REFUND = ['REFUNDED'];
const NI_FAIL = ['FAILED', 'EXPIRED'];
const USDC_ISSUER = () => CFG.assets.USDC.issuer;
async function niGetTokens() { if (_niTokens) return _niTokens; _niTokens = await (await fetch(NI.base + '/v0/tokens')).json(); return _niTokens; }
async function niQuote(body) { const r = await fetch(NI.base + '/v0/quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json().catch(() => null); if (!r.ok) throw new Error((j && j.message) ? String(j.message).split('\n')[0] : 'quote HTTP ' + r.status); return j.quote || j; }
async function niStatus(dep, memo) { try { const u = NI.base + '/v0/status?depositAddress=' + encodeURIComponent(dep) + (memo ? '&depositMemo=' + encodeURIComponent(memo) : ''); return await (await fetch(u)).json(); } catch (e) { return null; } } // MEMO-mode (Stellar-origin) transfers share one deposit address — status 404s without the depositMemo discriminator
async function niStellarUSDC() { return (await niGetTokens()).find((t) => t.blockchain === 'stellar' && t.symbol === 'USDC').assetId; }
const niDeadline = () => new Date(Date.now() + 30 * 60 * 1000).toISOString();
const niToBase = (dec, decimals) => { const [w, f = ''] = String(dec).trim().split('.'); return BigInt((w || '0') + (f + '0'.repeat(decimals)).slice(0, decimals)); }; // decimal -> base-unit integer (no float)
const niFromBase = (n, decimals) => { const s = BigInt(n).toString().padStart(decimals + 1, '0'); return (s.slice(0, -decimals) + '.' + s.slice(-decimals)).replace(/\.?0+$/, ''); };
const usdcBalOf = (acc) => xlmToStroops((((acc.balances || []).find((b) => b.asset_code === 'USDC' && b.asset_issuer === USDC_ISSUER())) || {}).balance || '0');
// the ONE net-new op vs the swap engine: a memo-tagged USDC payment from a burner to the 1-Click deposit address
async function bridgePay(kp, destination, amountDec, memo) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const acct = await server.loadAccount(kp.publicKey());
  const tx = new sdk.TransactionBuilder(acct, { fee: '10000', networkPassphrase: sdk.Networks.PUBLIC })
    .addOperation(sdk.Operation.payment({ destination, asset: new sdk.Asset('USDC', USDC_ISSUER()), amount: amountDec }))
    .addMemo(sdk.Memo.id(String(memo))).setTimeout(150).build();
  tx.sign(kp); return (await server.submitTransaction(tx)).hash;
}
async function bridgeTeardown(br, kp) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon); const acc = await server.loadAccount(kp.publicKey()).catch(() => null); if (!acc) return;
  // NEVER merge a burner that still holds value: a Horizon-lag race (1-Click reports SUCCESS/REFUNDED before our node
  // surfaces the inbound USDC) could otherwise account-merge funds into the sponsor and strand them. Bail; the poller/Check
  // re-drives once the balance is visible (exactly like finishReverse @1058). This keeps the order recoverable.
  if ((acc.balances || []).some((b) => b.asset_type !== 'native' && Number(b.balance) > 0)) return;
  const ops = []; for (const b of (acc.balances || [])) { if (b.asset_type !== 'native' && Number(b.balance) === 0) ops.push(sdk.Operation.changeTrust({ asset: new sdk.Asset(b.asset_code, b.asset_issuer), limit: '0' })); }
  ops.push(sdk.Operation.accountMerge({ destination: br.sponsorG || kp.publicKey() }));
  try { const r = await submitEph(kp, ops); br.hashes = { ...(br.hashes || {}), burn: r.hash }; putSwap(br); } catch (e) {}
}
// idempotency backstop for the OUT deposit: has this burner ALREADY paid the 1-Click deposit address? Decide from the
// chain + provider, NEVER from br.state alone — persisting 'pending' happens AFTER the payment lands, so a crash in that
// async gap must not let a re-entry double-send to the shared pooled deposit address (unrecoverable — no refund path).
async function bridgeAlreadyPaid(server, br) {
  try { const s = await niStatus(br.depositAddress, br.depositMemo); if (s && s.status && s.status !== 'PENDING_DEPOSIT') return true; } catch (e) {} // 1-Click already saw a deposit
  try { const pays = await server.payments().forAccount(br.ephG).order('desc').limit(50).call();
    if ((pays.records || []).some((p) => p.type === 'payment' && p.from === br.ephG && p.to === br.depositAddress && p.asset_code === 'USDC')) return true; // burner already sent it
  } catch (e) {}
  return false;
}
// ---- BRIDGE OUT: shielded USDC -> asset Y on chain B, unlinked recipient ----
async function startBridgeOut() {
  if (!wallet || proving) return;
  const dst = niState.pick; if (!dst) return toast('Pick a destination asset');
  const recipient = (niState.recipient || '').trim(); if (!recipient) return toast('Enter the recipient address');
  if (A().label !== 'USDC') { toast('Switching to USDC…'); await switchAsset('USDC'); }
  let amt; try { amt = xlmToStroops((niState.srcAmt || '').trim() || '0'); } catch { return toast('Enter an amount'); }
  if (amt <= 0n) return toast('Enter an amount');
  const ENV = 25000000n; const unspent = state.notes.filter((n) => !state.spent.has(nullifierHex(n.index)));
  const top2 = unspent.slice().sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 2).reduce((s, n) => s + n.amount, 0n);
  if (amt + ENV > top2) return toast('Not enough shielded USDC — max right now: ' + fmt(top2 > ENV ? top2 - ENV : 0n) + ' USDC.');
  const recipShort = recipient.length > 18 ? recipient.slice(0, 10) + '…' + recipient.slice(-6) : recipient;
  const outEst = ($('#brOut') && $('#brOut').textContent && $('#brOut').textContent !== '—') ? $('#brOut').textContent : '';
  const okC = await confirmSheet({ title: 'Confirm private bridge', rows: [['You send', fmt(amt) + ' USDC'], ['They receive', (outEst || ('≈ ' + dst.symbol)) + ' on ' + chainName(dst.blockchain)], ['To', recipShort]], button: 'Bridge privately', note: 'Amounts, addresses and timing are visible to the bridge solver; funds are custodial in transit.' });
  if (!okC) return;
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const br = { dir: 'bridge', way: 'out', index: idx, ephG: kp.publicKey(), vaultContract: CFG.assets.USDC.contract,
    dstAsset: dst.assetId, dstSym: dst.symbol, dstChain: dst.blockchain, recipient, amount: amt.toString(), state: 'new', hashes: {}, ts: Date.now() };
  putSwap(br);
  const ov = ovOpen({ title: 'Private bridge', toK: 'To', amtK: 'Amount', doneH: 'Bridge started' });
  $('#ovTo').className = 'v'; $('#ovTo').textContent = dst.symbol + ' on ' + chainName(dst.blockchain); $('#ovAmt').className = 'v'; $('#ovAmt').textContent = fmt(amt) + ' USDC';
  const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await driveBridge(br, st);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `Bridging ${fmt(amt)} USDC → <b>${esc(dst.symbol)}</b> on ${esc(chainName(dst.blockchain))} via a one-time wallet, unlinked to your shielded identity.<br/>Track it in Transfers — usually under 5 minutes.`;
    brPoll();
  } catch (e) { if (br.state === 'new') { br.state = 'failed'; putSwap(br); } ovFail(e.message); }
  finally { proving = false; }
}
// ---- BRIDGE IN: asset Y on chain B -> USDC to a fresh burner -> shield (user pays from their own external wallet) ----
async function startBridgeIn() {
  if (!wallet || proving) return;
  const src = niState.pick; if (!src) return toast('Pick a source asset');
  const amtDec = (niState.srcAmt || '').trim(); if (!(Number(amtDec) > 0)) return toast('Enter an amount');
  if (!/^\d+(\.\d+)?$/.test(amtDec)) return toast('Enter a plain decimal amount');   // reject sci-notation/sign so niToBase (BigInt) can't throw and soft-lock the UI
  const refundExt = (niState.recipient || '').trim(); if (!refundExt) return toast('Enter a refund address on ' + chainName(src.blockchain));
  proving = true;
  const idx = nextSwapIndex(); const kp = await ephKp(idx);
  const br = { dir: 'bridge', way: 'in', index: idx, ephG: kp.publicKey(), vaultContract: CFG.assets.USDC.contract,
    srcAsset: src.assetId, srcSym: src.symbol, srcChain: src.blockchain, srcDecimals: src.decimals, refundExt,
    amountIn: niToBase(amtDec, src.decimals).toString(), state: 'new', hashes: {}, ts: Date.now() };
  putSwap(br);
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide');
  $('.ov-title') && ($('.ov-title').textContent = 'Private bridge in');
  $('#ovTo').className = 'v'; $('#ovTo').textContent = 'from ' + src.symbol + ' on ' + chainName(src.blockchain); $('#ovAmt').className = 'v'; $('#ovAmt').textContent = amtDec + ' ' + src.symbol;
  ov.classList.add('show'); const st = (m) => ($('#ovStatus').textContent = m);
  try {
    await driveBridge(br, st);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = `Send <b>${esc(amtDec)} ${esc(src.symbol)}</b> from your ${esc(chainName(src.blockchain))} wallet to the deposit address in Transfers → it arrives as shielded USDC, unlinked.`;
    brPoll(); go('activity');
  } catch (e) { if (br.state === 'new') { br.state = 'failed'; putSwap(br); } ovFail(e.message); }
  finally { proving = false; }
}
async function driveBridge(br, st) { if (_brBusy.has(br.index)) return; _brBusy.add(br.index); try { await (br.way === 'in' ? _driveBridgeIn : _driveBridgeOut)(br, st || (() => {})); } finally { _brBusy.delete(br.index); } }
async function _driveBridgeOut(br, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(br.index); const bG = kp.publicKey();
  let acc = await server.loadAccount(bG).catch(() => null);
  if (!acc) {                                                          // sponsor a fresh burner + USDC trustline
    st('preparing a one-time bridge wallet…');
    const sp = await rsSponsor(bG, [{ code: 'USDC', issuer: USDC_ISSUER() }], RS_BUFFER); br.sponsorG = sp.sponsor; putSwap(br);
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await server.loadAccount(bG).catch(() => null); } if (!acc) throw new Error('bridge wallet not live — Check the card'); br.state = 'funding'; putSwap(br);
  }
  if (br.state === 'new' || br.state === 'funding') {                  // ZK-unshield USDC -> burner (THE unlinkability cut)
    if (A().label !== 'USDC') { st('switch to USDC to fund this bridge'); return; }
    if (usdcBalOf(acc) < BigInt(br.amount)) { st('moving funds privately to the bridge wallet…'); const r = await unshieldToBurner({ unshieldAmt: br.amount, vaultContract: br.vaultContract }, bG, st); br.hashes = { ...(br.hashes || {}), unshield: r.hash }; putSwap(br);
      for (let i = 0; i < 24; i++) { await sleep(2500); acc = await server.loadAccount(bG).catch(() => null); if (acc && usdcBalOf(acc) >= BigInt(br.amount)) break; } if (!acc || usdcBalOf(acc) < BigInt(br.amount)) throw new Error('funds not on the bridge wallet yet — Check'); }
    br.state = 'funded'; putSwap(br);
  }
  if (!br.depositAddress) {                                            // 1-Click quote (Stellar origin: ORIGIN_CHAIN + MEMO); refund to this same trustlined burner
    st('getting a bridge quote…');
    const q = await niQuote({ dry: false, swapType: 'EXACT_INPUT', slippageTolerance: 100, amount: br.amount, deadline: niDeadline(), originAsset: await niStellarUSDC(), destinationAsset: br.dstAsset, depositType: 'ORIGIN_CHAIN', depositMode: 'MEMO', recipient: br.recipient, recipientType: 'DESTINATION_CHAIN', refundTo: bG, refundType: 'ORIGIN_CHAIN' });
    br.depositAddress = q.depositAddress; br.depositMemo = q.depositMemo; br.amountIn = q.amountIn; br.amountOut = q.amountOut; br.state = 'quoted'; putSwap(br);
  }
  if (br.state === 'quoted' || br.state === 'paying') {                // ONE memo-tagged USDC payment to the deposit address
    if (await bridgeAlreadyPaid(server, br)) { br.state = 'pending'; putSwap(br); }   // idempotency backstop: never double-send across the submit boundary
    else {
      // The Stellar-USDC deposit address is a SHARED pooled address disambiguated ONLY by the numeric memo. A missing/
      // non-numeric memo means the route is unusable — sending would strand or permanently lose the funds. Hard-gate.
      if (!br.depositMemo || !/^[0-9]+$/.test(String(br.depositMemo))) throw new Error('bridge quote returned no usable memo — not sending (funds are safe on the bridge wallet; use Rescue)');
      acc = await server.loadAccount(bG).catch(() => acc);             // reconcile the send against the LIVE burner balance
      const bal = usdcBalOf(acc); const need = BigInt(br.amountIn || br.amount);
      if (need > bal) throw new Error('bridge quote wants more than the wallet holds — not sending (use Rescue)');
      br.state = 'paying'; putSwap(br);                                // persist intent BEFORE the side effect (bridgeAlreadyPaid recovers a crash here)
      st('sending to the bridge…'); const h = await bridgePay(kp, br.depositAddress, stroopsToAmt(need), br.depositMemo); br.hashes = { ...(br.hashes || {}), deposit: h }; br.state = 'pending'; putSwap(br);
      try { await fetch(NI.base + '/v0/deposit/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ txHash: h, depositAddress: br.depositAddress }) }); } catch (e) {}
    }
  }
  await bridgePollOne(br, kp);
  refresh().catch(() => {});
}
async function _driveBridgeIn(br, st) {
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const kp = await ephKp(br.index); const bG = kp.publicKey();
  let acc = await server.loadAccount(bG).catch(() => null);
  if (!acc) {                                                          // sponsor burner + USDC trustline FIRST (quote enforces the recipient trustline)
    st('preparing a shielded receive wallet…');
    const sp = await rsSponsor(bG, [{ code: 'USDC', issuer: USDC_ISSUER() }], RS_BUFFER); br.sponsorG = sp.sponsor; putSwap(br);
    const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(kp);
    try { await server.submitTransaction(tx); } catch (e) { const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes; throw new Error('bootstrap failed — ' + JSON.stringify(c || e.message)); }
    for (let i = 0; i < 12 && !acc; i++) { await sleep(2000); acc = await server.loadAccount(bG).catch(() => null); } if (!acc) throw new Error('receive wallet not live — Check the card'); br.state = 'funding'; putSwap(br);
  }
  if (!br.depositAddress) {                                            // quote: origin=external asset, dest=Stellar USDC to the trustlined burner
    st('getting a bridge quote…');
    const q = await niQuote({ dry: false, swapType: 'EXACT_INPUT', slippageTolerance: 100, amount: br.amountIn, deadline: niDeadline(), originAsset: br.srcAsset, destinationAsset: await niStellarUSDC(), depositType: 'ORIGIN_CHAIN', recipient: bG, recipientType: 'DESTINATION_CHAIN', refundTo: br.refundExt, refundType: 'ORIGIN_CHAIN' });
    br.depositAddress = q.depositAddress; br.depositMemo = q.depositMemo || null; br.amountIn = q.amountIn; br.amountOut = q.amountOut; br.state = 'awaiting'; putSwap(br); // user now pays br.depositAddress from their external wallet
  }
  await bridgePollOne(br, kp);
  refresh().catch(() => {});
}
async function bridgeInGotUsdc(server, bPub) { // did the burner EVER receive USDC (the 1-Click delivery)? distinguishes "delivered + already reshielded" from "not delivered yet" when the live balance reads 0. Uses EFFECTS not payments: 1-Click delivers via a SAC contract transfer (invoke_host_function), which /payments omits — but it still emits an account_credited effect.
  try { const r = await server.effects().forAccount(bPub).order('desc').limit(50).call(); return (r.records || []).some((e) => e.type === 'account_credited' && e.asset_code === 'USDC'); } catch (e) { return false; }
}
async function bridgePollOne(br, kp) {                                 // shared status poll -> settle / reshield-in / refund
  if (!br.depositAddress || ['done', 'refunded'].includes(br.state)) return;  // 'failed' NO LONGER short-circuits: a late refund can still be swept via Check
  const s = await niStatus(br.depositAddress, br.depositMemo); if (!s || !s.status) return; br.niStatus = s.status; putSwap(br);
  const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
  const burnerUsdc = async () => { const acc = await server.loadAccount(kp.publicKey()).catch(() => null); return acc ? usdcBalOf(acc) : 0n; };
  const reshield = async (bal) => { try { const h = await depositAsBurner({ vaultContract: br.vaultContract }, kp, bal, () => {}); br.hashes = { ...(br.hashes || {}), reshield: h }; br.reshielded = bal.toString(); putSwap(br); refresh().catch(() => {}); } catch (e) { if (/^TIMEOUT:/.test((e && e.message) || '')) { br.reshielded = bal.toString(); putSwap(br); } else throw e; } }; // a confirm-timeout means the deposit almost certainly landed — record reshielded so the settle can complete instead of wedging on a 0-balance burner
  if (NI_OK.includes(s.status)) {                                      // 1-Click settled
    if (br.way === 'in' && !br.reshielded) {                          // IN: the WHOLE amount lands on the burner
      const bal = await burnerUsdc();
      if (bal > 0n) { br.delivered = true; putSwap(br); await reshield(bal); }
      else if (br.delivered || await bridgeInGotUsdc(server, kp.publicKey())) { br.reshielded = 'adopted'; putSwap(br); } // burner received the bridged USDC and is now empty — it can ONLY have gone to the vault (reshielded); settle instead of hanging
      else { br.state = 'pending'; putSwap(br); return; }             // 1-Click SUCCESS but the delivery isn't visible on the burner yet: DON'T teardown, keep polling (bridging…)
    } else if (br.way === 'out') { const bal = await burnerUsdc(); if (bal > 0n) await reshield(bal); }  // sweep any residual dust (amount - amountIn)
    br.state = 'done'; putSwap(br); await bridgeTeardown(br, kp);
  } else if (NI_REFUND.includes(s.status) || NI_FAIL.includes(s.status)) {
    // OUT refundTo = the burner itself (reshield it); IN refundTo = the user's external wallet (nothing lands here)
    if (br.way === 'out' && !br.reshielded) {
      const bal = await burnerUsdc();
      if (bal > 0n) { await reshield(bal); br.state = NI_REFUND.includes(s.status) ? 'refunded' : 'failed'; putSwap(br); await bridgeTeardown(br, kp); return; }
      if (NI_REFUND.includes(s.status)) { putSwap(br); return; }      // REFUNDED but the refund isn't on our node yet — keep polling, never teardown
      br.state = 'failed'; putSwap(br); return;                       // FAILED with nothing visible: keep the burner ALIVE (no merge) so a late refund is still recoverable via Check
    }
    br.state = NI_REFUND.includes(s.status) ? 'refunded' : 'failed'; putSwap(br); await bridgeTeardown(br, kp);
  }                                                                    // any other status (PENDING_DEPOSIT/PROCESSING/INCOMPLETE_DEPOSIT/…) -> stay in BR_ACTIVE, poller retries
}
async function checkBridge(i) { const br = loadSwaps().find((x) => x.index === i && x.dir === 'bridge'); if (!br) return; if (br.state === 'done') return toast('Done'); toast('Checking…'); try { await driveBridge(br, (m) => toast(m, 1500)); toast('Status: ' + (br.niStatus || br.state)); brPoll(); } catch (e) { toast((e.message || '').slice(0, 90), 4500); } }
// escape hatch: force-reshield any USDC stranded on an OUT bridge burner regardless of 1-Click status (memo throw, amount
// mismatch, EXPIRED/FAILED with a refund on the burner), then close it. Mirrors rescueLend/rescueBorrow — funds are always UI-recoverable.
async function rescueBridge(i) {
  const br = loadSwaps().find((x) => x.index === i && x.dir === 'bridge'); if (!br) return;
  toast('Rescuing…');
  try {
    const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon); const kp = await ephKp(br.index);
    const acc = await server.loadAccount(kp.publicKey()).catch(() => null); const bal = acc ? usdcBalOf(acc) : 0n;
    let rescued = 0n;
    if (bal > 0n) { const h = await depositAsBurner({ vaultContract: br.vaultContract }, kp, bal, () => {}); br.hashes = { ...(br.hashes || {}), reshield: h }; br.reshielded = bal.toString(); putSwap(br); refresh().catch(() => {}); rescued = bal; br.state = 'refunded'; putSwap(br); }
    await bridgeTeardown(br, kp); renderBridges();
    if (rescued > 0n) ovDone('Funds reshielded', `${fmt(rescued)} USDC is back in your shielded balance — still private, never de-shielded.<br/>The one-time bridge wallet was closed.`);
    else toast('Nothing on the bridge wallet to rescue', 3000);
  } catch (e) { toast((e.message || '').slice(0, 90), 4500); }
}
function brPoll() { clearTimeout(_brPoll); const run = async () => { for (const br of loadBridges().filter((b) => BR_ACTIVE.includes(b.state))) { try { const kp = await ephKp(br.index); await bridgePollOne(br, kp); } catch (e) {} } renderBridges(); if (loadBridges().some((b) => BR_ACTIVE.includes(b.state))) _brPoll = setTimeout(run, 15000); }; _brPoll = setTimeout(run, 8000); }
async function renderBridges() {
  const el = $('#brList'); if (!el || !wallet) return; const a = loadBridges();
  const changed = setList(el, a.length ? a.map(bridgeCardHtml).join('') : '<div class="empty"><b>No transfers yet</b><small>Cross-chain moves run through one-time wallets, unlinked to you.</small></div>');
  if (changed) el.querySelectorAll('button[data-act]').forEach((b) => (b.onclick = () => { const i = +b.dataset.i, act = b.dataset.act; if (act === 'ck') checkBridge(i); else if (act === 'rescue') rescueBridge(i); else if (act === 'dismissx') removeSwap(i); else if (act === 'cp') { navigator.clipboard.writeText(b.dataset.v); toast('Address copied'); } }));
  updateNavDots();
}
function bridgeCardHtml(br) {
  const refundLbl = br.way === 'in' ? 'Refunded to your wallet' : 'Refunded → reshielded'; // IN refunds go to the external wallet, not the shielded balance
  const L = { new: ['Starting…', 'live'], funding: ['Preparing…', 'live'], funded: ['Quoting…', 'live'], quoted: ['Sending…', 'live'], paying: ['Sending…', 'live'], awaiting: ['Awaiting deposit', 'live'], pending: ['Bridging…', 'live'], done: ['Delivered ✓', 'ok'], refunded: [refundLbl, 'ok'], failed: ['Failed', 'bad'] };
  const [status, tone] = L[br.state] || ['Working…', 'live'];
  const title = br.way === 'out' ? fmt(br.amount) + ' USDC → ' + esc(br.dstSym) + ' on ' + esc(chainName(br.dstChain)) : esc(br.srcSym) + ' on ' + esc(chainName(br.srcChain)) + ' → shielded USDC';
  // live progress: OUT Unshield → Bridge → Delivered · IN Deposit → Bridging → Delivered (derived from state, survives refresh)
  const steps = br.way === 'out' ? [{ key: 'unshield', t: 'Unshield' }, { key: 'bridge', t: 'Bridge' }, { key: 'delivered', t: 'Delivered' }] : [{ key: 'deposit', t: 'Deposit' }, { key: 'bridging', t: 'Bridging' }, { key: 'delivered', t: 'Delivered' }];
  const cur = br.way === 'out' ? (['new', 'funding', 'funded'].includes(br.state) ? 'unshield' : ['quoted', 'paying', 'pending'].includes(br.state) ? 'bridge' : null) : (br.state === 'awaiting' ? 'deposit' : br.state === 'pending' ? 'bridging' : null);
  const stepper = cur ? stepperHtml(steps, cur) : '';
  // surface the 1-Click sub-status when it explains something the state label doesn't (e.g. a short deposit that will auto-refund)
  const niHint = { INCOMPLETE_DEPOSIT: 'Partial deposit — short of the quote; it will be refunded', PROCESSING: 'Bridging — usually under 5 min', KNOWN_DEPOSIT_TX: 'Deposit seen — bridging…' }[br.niStatus];
  let extra = '';
  if (br.way === 'in' && br.state === 'awaiting' && br.depositAddress) extra = `<div class="brdep"><small>Send exactly ${esc(niFromBase(br.amountIn, br.srcDecimals))} ${esc(br.srcSym)} on ${esc(chainName(br.srcChain))} to:</small><code>${esc(br.depositAddress)}</code>${br.depositMemo ? '<small>memo: ' + esc(br.depositMemo) + '</small>' : ''}<button class="btn sm ghost" data-act="cp" data-v="${esc(br.depositAddress)}" data-i="${br.index}">Copy address</button></div>`;
  if (niHint && !['done', 'refunded', 'failed'].includes(br.state)) extra += `<small class="t-hint" style="display:block;margin-top:6px">${esc(niHint)}</small>`;
  // Rescue = force-reshield USDC stranded on an OUT one-time wallet so funds are never key-only-recoverable
  const canRescue = br.way === 'out' && ['quoted', 'paying', 'pending', 'failed'].includes(br.state);
  const menu = [];
  if (canRescue) menu.push({ act: 'rescue', label: 'Rescue', hint: 'Reshields stranded funds back to you', danger: 1, confirm: 1 });
  if (br.state === 'awaiting') menu.push({ act: 'dismissx', label: 'Dismiss', hint: 'Abandon this quote — nothing sent yet' });
  if (['done', 'refunded'].includes(br.state)) return orderCard({ i: br.index, title, status, tone, secondary: { act: 'dismissx', label: 'Dismiss' } });
  if (br.state === 'failed') { menu.push({ act: 'dismissx', label: 'Dismiss' }); return orderCard({ i: br.index, title, status, tone, primary: { act: 'ck', label: 'Retry' }, menu }); }
  return orderCard({ i: br.index, title, status, tone, stepper, extra, secondary: { act: 'ck', label: 'Check' }, menu });
}

let _brqT = null;
async function initBridgeScreen() {
  renderBridges();
  niState = { dir: niState.dir || 'out', srcAmt: '', pick: null, recipient: '' };
  document.querySelectorAll('#s-bridge .brtab').forEach((b) => (b.onclick = () => { niState.dir = b.dataset.way; niState.pick = null; niState.srcAmt = ''; if ($('#brAmount')) $('#brAmount').value = ''; if ($('#brRecipient')) $('#brRecipient').value = ''; document.querySelectorAll('#s-bridge .brtab').forEach((x) => x.classList.toggle('on', x === b)); bridgeApplyMode(); renderBrAssets(); $('#brDetails') && $('#brDetails').classList.add('hide'); }));
  if ($('#brAmount')) $('#brAmount').oninput = (e) => { niState.srcAmt = e.target.value; clearTimeout(_brqT); _brqT = setTimeout(brQuotePreview, 350); };
  if ($('#brRecipient')) $('#brRecipient').oninput = (e) => { niState.recipient = e.target.value; };
  if ($('#brSearch')) $('#brSearch').oninput = () => renderBrAssets();
  if ($('#brGoBtn')) $('#brGoBtn').onclick = () => (niState.dir === 'out' ? startBridgeOut() : startBridgeIn());
  bridgeApplyMode();
  const el = $('#brAssets'); if (el) el.innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  try { await niGetTokens(); if (niPending) { niState.pick = niPending; niState.dir = 'out'; niPending = null; } renderBrAssets(); bridgeApplyMode(); if (niState.pick) brQuotePreview(); } catch (e) { if (el) { el.innerHTML = `<div class="errow"><b>Couldn't load the chains</b><small>${esc((e && e.message) || 'network error')}</small><div class="erracts"><button class="btn sm ghost" data-retry>Try again</button></div></div>`; const r = el.querySelector('[data-retry]'); if (r) r.onclick = () => initBridgeScreen(); } }
  if (loadBridges().some((b) => BR_ACTIVE.includes(b.state))) brPoll();
}
function bridgeApplyMode() {
  const out = niState.dir === 'out';
  document.querySelectorAll('#s-bridge .brtab').forEach((x) => x.classList.toggle('on', x.dataset.way === niState.dir));
  $('#brAssetLbl') && ($('#brAssetLbl').textContent = out ? 'Send USDC as (asset · chain)' : 'Bring in (asset · chain)');
  $('#brAmtLbl') && ($('#brAmtLbl').textContent = out ? 'Amount (shielded USDC)' : 'Amount (source asset)');
  $('#brAmtSym') && ($('#brAmtSym').textContent = out ? 'USDC' : (niState.pick ? niState.pick.symbol : '—'));
  $('#brRecipLbl') && ($('#brRecipLbl').textContent = out ? 'Recipient address (destination chain)' : 'Refund address on the source chain (if it fails)');
  $('#brBal') && ($('#brBal').textContent = out ? fmt(lastShieldedBal) + ' USDC' : 'you pay from your own wallet');
  $('#brGoBtn') && ($('#brGoBtn').textContent = out ? 'Bridge out privately' : 'Get a deposit address');
}
function renderBrAssets() {
  const el = $('#brAssets'); if (!el || !_niTokens) return;
  $('#brChainCount') && ($('#brChainCount').textContent = new Set(_niTokens.map((t) => t.blockchain)).size + ' chains');
  if (niState.pick) {                                                  // collapsed: the chosen asset + a Change chip, so amount → recipient → CTA sit above the fold
    const t = niState.pick;
    el.innerHTML = `<button class="poolrow on" data-a="${esc(t.assetId)}"><span class="pn">${esc(t.symbol)}<small style="text-transform:uppercase;letter-spacing:.1em;color:var(--faint)"> ${esc(chainName(t.blockchain))}</small></span><span class="pu mono">$${(+t.price || 0).toFixed((+t.price || 0) < 10 ? 4 : 2)}</span></button><div class="xchips" style="margin-top:8px"><button class="xchip" id="brChange">Change asset</button></div>`;
    const c = el.querySelector('#brChange'); if (c) c.onclick = () => { niState.pick = null; renderBrAssets(); bridgeApplyMode(); $('#brDetails') && $('#brDetails').classList.add('hide'); };
    return;
  }
  const q = (($('#brSearch') && $('#brSearch').value) || '').toLowerCase().trim();
  let list = _niTokens.filter((t) => t.blockchain !== 'stellar');
  list = q ? list.filter((t) => (t.symbol + ' ' + t.blockchain).toLowerCase().includes(q)) : list.filter((t) => ['USDC', 'USDT', 'ETH', 'WBTC', 'BTC', 'SOL', 'NEAR', 'POL', 'ARB', 'XRP', 'TON', 'SUI', 'ZEC'].includes(t.symbol));
  list = list.slice(0, 50);
  if (!list.length) { el.innerHTML = '<div class="empty">No match</div>'; return; }
  el.innerHTML = list.map((t) => `<button class="poolrow" data-a="${esc(t.assetId)}"><span class="pn">${esc(t.symbol)}<small style="text-transform:uppercase;letter-spacing:.1em;color:var(--faint)"> ${esc(chainName(t.blockchain))}</small></span><span class="pu mono">$${(+t.price || 0).toFixed((+t.price || 0) < 10 ? 4 : 2)}</span></button>`).join('');
  el.querySelectorAll('.poolrow').forEach((b) => (b.onclick = () => { niState.pick = _niTokens.find((t) => t.assetId === b.dataset.a); renderBrAssets(); bridgeApplyMode(); brQuotePreview(); }));
}
async function brQuotePreview() {
  const det = $('#brDetails'); if (!niState.pick || !(Number(niState.srcAmt) > 0)) { det && det.classList.add('hide'); return; }
  try {
    const usdc = await niStellarUSDC(); const out = niState.dir === 'out';
    const body = out
      ? { dry: true, swapType: 'EXACT_INPUT', slippageTolerance: 100, amount: xlmToStroops(niState.srcAmt).toString(), originAsset: usdc, destinationAsset: niState.pick.assetId, depositType: 'ORIGIN_CHAIN', depositMode: 'MEMO', recipient: '0x000000000000000000000000000000000000dEaD', recipientType: 'DESTINATION_CHAIN' }
      : { dry: true, swapType: 'EXACT_INPUT', slippageTolerance: 100, amount: niToBase(niState.srcAmt, niState.pick.decimals).toString(), originAsset: niState.pick.assetId, destinationAsset: usdc, depositType: 'ORIGIN_CHAIN', recipient: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', recipientType: 'DESTINATION_CHAIN' };
    const q = await niQuote(body).catch(() => null);
    if (q && q.amountOut != null) {
      const dec = out ? niState.pick.decimals : 7, sym = out ? niState.pick.symbol : 'USDC';
      $('#brOut') && ($('#brOut').textContent = '≈ ' + niFromBase(q.amountOut, dec) + ' ' + sym);
      $('#brEta') && ($('#brEta').textContent = humanETA(q.timeEstimate));
      det && det.classList.remove('hide');
    } else det && det.classList.add('hide');
  } catch (e) { det && det.classList.add('hide'); }
}

// ---- DEPOSIT: shield real XLM into a private note, signed by the user's OWN derived key ----
async function deposit() {
  if (!wallet || proving) return;
  if (!wallet.kp) return toast('Account not ready');
  const xlm = ($('#depAmount').value.trim() || '0');
  const amount = xlmToStroops(xlm); // stroops
  if (!(amount > 0n)) return toast('Enter an amount');
  proving = true;
  const sdk = window.StellarSdk;
  const server = new sdk.rpc.Server(CFG.rpc);
  const sb = (hex) => sdk.xdr.ScVal.scvBytes(Uint8Array.from((hex || '').match(/../g)?.map((h) => parseInt(h, 16)) || []));
  const ov = $('#overlay'); $('#ovWork').classList.remove('hide'); $('#ovDone').classList.add('hide');
  const ovTo = $('#ovTo'), ovAmt = $('#ovAmt'), st = $('#ovStatus');
  $('.ov-title') && ($('.ov-title').textContent = 'Shielding funds');
  ovTo.className = 'v'; ovTo.textContent = 'your private balance'; ovAmt.className = 'v'; ovAmt.textContent = xlm + (' ' + A().label);
  st.textContent = 'minting a shielded note…'; ov.classList.add('show');
  try {
    const blinding = randBig() % FR, label = 0n, ak = wallet.akBig;
    const enc = nc.encryptNote({ amount, blinding, label }, wallet.encPkHex); // to self -> rediscovered with real index

    st.textContent = 'checking your account…';
    let source;
    try { source = await server.getAccount(wallet.g); }
    catch (e) { throw new Error(`UNFUNDED: send XLM to ${wallet.g} to activate it, then try again`); }
    const FEE_BUFFER = 2_000_000n, MIN_RESERVE = 10_000_000n; // ~0.2 XLM fees + ~1 XLM base reserve
    const bs = await assetBalance(wallet.g);
    if (A().native) {
      if (bs.bal < amount + FEE_BUFFER + MIN_RESERVE) throw new Error(`INSUFFICIENT: balance ${fmt(bs.bal)} ${A().label}, need ${fmt(amount + FEE_BUFFER + MIN_RESERVE)} (amount + fee + reserve)`);
    } else {
      if (!bs.trustline) throw new Error(`NOTRUST: tap “Enable ${A().label} deposits” on the Receive screen first (free, no XLM)`);
      if (bs.bal < amount) throw new Error(`INSUFFICIENT: ${A().label} balance ${fmt(bs.bal)}, need ${fmt(amount)}`);
      if (bs.xlm < FEE_BUFFER + MIN_RESERVE) throw new Error(`INSUFFICIENT: need ~1.2 XLM in your account for fees`);
    }

    // from == source == userG  => from.require_auth() covered by the envelope signature
    const contract = new sdk.Contract(A().contract);
    const op = contract.call('deposit',
      sdk.Address.fromString(wallet.g).toScVal(),
      sdk.nativeToScVal(amount, { type: 'i128' }),
      sb(hex32(ak)), sb(hex32(blinding)), sb(hex32(label)), sb(enc));
    let tx = new sdk.TransactionBuilder(source, { fee: '1000000', networkPassphrase: sdk.Networks.PUBLIC }).addOperation(op).setTimeout(60).build();

    st.textContent = 'preparing transaction…';
    try { tx = await server.prepareTransaction(tx); } catch (e) { throw classifyPrepareError(e); }
    tx.sign(wallet.kp); // single envelope sig — NO signAuthEntry (from == source)

    st.textContent = 'broadcasting to Stellar…';
    const prevBal = lastShieldedBal;
    let hash = null;
    // A confirm-poll TIMEOUT does NOT mean the deposit failed — the tx usually lands; let the indexer confirm it below.
    try { hash = await submitAndConfirm(server, tx, (s) => (st.textContent = s)); }
    catch (e) { if (!String(e.message || '').startsWith('TIMEOUT')) throw e; }

    $('#depAmount').value = '';                                        // clear the input so a re-tap can't re-submit / confuse
    st.textContent = 'syncing your shielded balance…';
    // The indexer polls the chain every ~10s, so a fresh note isn't visible on the first sync — poll until it lands.
    const grew = await refreshUntilGrows(prevBal, 8, 3000);
    $('#ovWork').classList.add('hide'); $('#ovDone').classList.remove('hide');
    $('#ovDoneMsg').innerHTML = grew
      ? `${xlm} ${A().label} shielded ✓<br/>now spendable privately`
      : `${xlm} ${A().label} shield submitted${hash ? ' · tx ' + hash.slice(0, 8) + '…' : ''}.<br/>Your balance will update in a few seconds.`;
  } catch (e) {
    ovFail(friendly(e.message));
  } finally { proving = false; }
}

// ---- on-ramp / submission helpers ----
// Returns the ACTIVE asset's balance on account g: { bal, xlm, trustline }. Throws UNFUNDED if no account.
async function assetBalance(g) {
  const a = await fetch(`${CFG.horizon}/accounts/${g}`).then((r) => r.ok ? r.json() : Promise.reject(new Error('UNFUNDED')));
  const bals = a.balances || [];
  const nat = bals.find((b) => b.asset_type === 'native');
  const xlm = nat ? xlmToStroops(nat.balance) : 0n;
  if (A().native) return { bal: xlm, xlm, trustline: true };
  const line = bals.find((b) => b.asset_code === A().label && b.asset_issuer === A().issuer);
  return { bal: line ? xlmToStroops(line.balance) : 0n, xlm, trustline: !!line };
}
async function accountStatus() {
  try { const b = await assetBalance(wallet.g); return { funded: true, native: b.bal, trustline: b.trustline }; }
  catch (e) { if ((e.message || '').includes('UNFUNDED')) return { funded: false, native: 0n, trustline: false }; throw e; }
}
async function submitAndConfirm(server, tx, onStatus) {
  let sent;
  try { sent = await server.sendTransaction(tx); } catch (e) { throw new Error('NETWORK: could not reach RPC — ' + e.message); }
  if (sent.status === 'ERROR') throw new Error('SUBMIT: ' + decodeSubmitError(sent));
  for (let i = 0; i < 30; i++) {
    onStatus(`confirming… (${i * 2}s)`);
    const g = await server.getTransaction(sent.hash).catch(() => ({ status: 'NOT_FOUND' }));
    if (g.status === 'SUCCESS') return sent.hash;
    if (g.status === 'FAILED') throw new Error('FAILED: ' + decodeTxResult(g));
    await sleep(2000);
  }
  throw new Error(`TIMEOUT: tx ${sent.hash.slice(0, 12)}… submitted but unconfirmed — it may still land.`);
}
function classifyPrepareError(e) {
  const m = (e.message || '') + (e.cause?.message || '');
  if (/restore|archiv|ENTRY_ARCHIVED/i.test(m)) return new Error('ARCHIVED: pool state needs a restore — retry.');
  if (/account not found|not found/i.test(m)) return new Error(`UNFUNDED: account ${wallet.g} not on-chain yet`);
  return new Error('PREPARE: ' + m.slice(0, 120));
}
function decodeSubmitError(sent) { try { return JSON.stringify(sent.errorResult); } catch { return sent.status; } }
function decodeTxResult(g) { try { return g.resultXdr?.result?.()?.switch?.()?.name || 'tx failed'; } catch { return 'tx failed'; } }
function friendly(msg) {
  if (msg.startsWith('UNFUNDED')) return 'Account not funded. ' + msg.replace('UNFUNDED: ', '');
  if (msg.startsWith('NOTRUST')) return msg.replace('NOTRUST: ', '');
  if (msg.startsWith('INSUFFICIENT')) return 'Not enough funds. ' + msg.replace('INSUFFICIENT: ', '');
  if (msg.startsWith('NEWACCT')) return msg.replace('NEWACCT: ', '');
  if (msg.startsWith('SUBMIT')) return /insufficient_fee|too_late/i.test(msg) ? 'Network busy — retry in a moment.' : 'Rejected — ' + msg.replace('SUBMIT: ', '');
  if (msg.startsWith('TIMEOUT')) return 'Network busy — ' + msg.replace('TIMEOUT: ', '');
  if (msg.startsWith('ARCHIVED')) return msg.replace('ARCHIVED: ', '');
  return msg.slice(0, 90);
}

// ---- on-ramp polling (only while on Receive) ----
async function refreshGStatus() {
  if (!wallet) return;
  try {
    const s = await accountStatus();
    const noTrust   = !A().native && !s.trustline;                    // USDC vault, address can't receive USDC yet
    const canEnable = noTrust && s.funded;                            // account is live -> one relayer-sponsored tap adds the (recoverable) trustline
    const fundFirst = noTrust && !s.funded;                           // brand-new address -> self-fund ~1.5 XLM first (needed for deposit gas anyway; no S gift)
    const eb = $('#enableTrustBtn'); if (eb) { eb.classList.toggle('hide', !canEnable); if (!eb.disabled) eb.textContent = 'Enable ' + A().label + ' deposits'; }
    $('#copyG') && $('#copyG').classList.toggle('hide', noTrust);     // don't expose a USDC-dead address to copy/scan into a bridge
    $('#gBal') && ($('#gBal').textContent = noTrust ? `${A().label} not enabled yet` : !s.funded ? '— unfunded' : fmt(s.native) + ' ' + A().label);
    $('#gStatus') && ($('#gStatus').textContent =
        canEnable ? `One free tap enables ${A().label} deposits — no XLM needed. Then send ${A().label} here from any wallet, bridge, or exchange.`
      : fundFirst ? `Send at least 1.5 XLM to this address to activate it, then tap Enable ${A().label} deposits.`
      : !s.funded ? `Send at least 1.5 XLM to this address to activate it.`
      : A().native ? 'Funded — about 1 XLM stays reserved by Stellar.' : `Ready — send ${A().label} here, then tap Shield funds.`);
    $('#onramp') && $('#onramp').classList.toggle('locked', A().native && !s.funded);
    $('#depositBtn') && ($('#depositBtn').disabled = noTrust || !s.funded);
  } catch (e) { $('#gStatus') && ($('#gStatus').textContent = "Couldn't reach Stellar — retry."); }
}
function startGPoll() { if (_gPoll) return; refreshGStatus(); _gPoll = setInterval(refreshGStatus, 5000); }
function stopGPoll() { if (_gPoll) { clearInterval(_gPoll); _gPoll = null; } }
// One-tap, relayer-SPONSORED trustline on the user's OWN deposit address. The sponsor pays the 0.5 XLM reserve (and
// creates+funds the account if it isn't live yet), so the user needs ZERO XLM and never sees a raw trustline error.
// Co-signed in-memory with wallet.kp — no passkey prompt. This is what lets "Your Stellar deposit address" receive
// USDC from any bridge/CEX/wallet. (The private cross-chain path is Bridge → Bring in, which trustlines a burner.)
async function enableTrustlineG() {
  if (!wallet || proving || A().native) return;
  const btn = $('#enableTrustBtn'); if (btn) { btn.disabled = true; btn.textContent = 'Enabling…'; }
  try {
    const sdk = window.StellarSdk; const server = new sdk.Horizon.Server(CFG.horizon);
    const acc = await server.loadAccount(wallet.g).catch(() => null);
    if (!acc) { toast('Send ~1.5 XLM to your address first to activate it', 4500); return; } // persistent path: relayer never S-creates/gifts the permanent address
    const sp = await rsSponsor(wallet.g, [{ code: A().label, issuer: A().issuer }], '0', { persistent: true });
    if (!sp.noop) { const tx = sdk.TransactionBuilder.fromXDR(sp.xdr, sdk.Networks.PUBLIC); tx.sign(wallet.kp); await server.submitTransaction(tx); }
    for (let i = 0; i < 14; i++) { const b = await assetBalance(wallet.g).catch(() => null); if (b && b.trustline) break; await sleep(1500); }
    toast(A().label + ' deposits enabled ✓ — send ' + A().label + ' to your address', 3500);
    refreshGStatus();
  } catch (e) {
    const c = e && e.response && e.response.data && e.response.data.extras && e.response.data.extras.result_codes;
    toast((c ? JSON.stringify(c) : (e.message || '').slice(0, 90)), 5000);
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Enable ' + A().label + ' deposits'; } }
}

// ---- wiring ----
document.querySelectorAll('#assetSw button').forEach((b) => (b.onclick = () => switchAsset(b.dataset.asset)));
$('#unlockBtn').onclick = login;
$('#newWalletBtn') && ($('#newWalletBtn').onclick = newWallet);
$('#lockBtn').onclick = () => { wallet = null; stopGPoll(); go('lock'); $('#nav').classList.add('hide'); };
$('#reviewSend').onclick = send;
$('#depositBtn') && ($('#depositBtn').onclick = deposit);
$('#enableTrustBtn') && ($('#enableTrustBtn').onclick = enableTrustlineG);
$('#withdrawBtn') && ($('#withdrawBtn').onclick = unshield);
$('#pubSendBtn') && ($('#pubSendBtn').onclick = sendPublic);
$('#swapBtn') && ($('#swapBtn').onclick = startPrivateSwap);
$('#scanBurnersBtn') && ($('#scanBurnersBtn').onclick = scanLostBurners);
$('#swapAmount') && ($('#swapAmount').oninput = scheduleQuote);
$('#swapRecvAsset') && ($('#swapRecvAsset').onclick = openSwapPicker);
$('#swapPickClose') && ($('#swapPickClose').onclick = closeSwapPicker);
$('#swapSearch') && ($('#swapSearch').oninput = scheduleSearch);
$('#swapMax') && ($('#swapMax').onclick = setMaxSwap);
$('#rsFromAsset') && ($('#rsFromAsset').onclick = openRsPicker);
$('#rsPickClose') && ($('#rsPickClose').onclick = closeRsPicker);
$('#rsSearch') && ($('#rsSearch').oninput = rsScheduleSearch);
$('#rsStartBtn') && ($('#rsStartBtn').onclick = startReverseSwap);
$('#lendStartBtn') && ($('#lendStartBtn').onclick = startLend);
$('#lendMax') && ($('#lendMax').onclick = setMaxLend);
$('#lendAmount') && ($('#lendAmount').oninput = scheduleLdQuote);
$('#boStartBtn') && ($('#boStartBtn').onclick = startBorrow);
$('#ovClose').onclick = () => { $('#overlay').classList.remove('show'); $('#sendAmount').value = ''; $('#sendTo').value = ''; $('#depAmount') && ($('#depAmount').value = ''); $('#wAmount') && ($('#wAmount').value = ''); $('#wTo') && ($('#wTo').value = ''); $('#pubAmount') && ($('#pubAmount').value = ''); $('#pubTo') && ($('#pubTo').value = ''); $('#pubMemo') && ($('#pubMemo').value = ''); go('home'); };
$('#bal').onclick = () => $('#bal').classList.toggle('shown');
document.querySelectorAll('[data-go]').forEach((el) => { el.onclick = () => wallet && go(el.dataset.go); });
const copyVeil = () => { navigator.clipboard?.writeText(wallet.addr); toast('Shielded address copied'); };
$('#copyAddr').onclick = copyVeil; $('#copyAddr2') && ($('#copyAddr2').onclick = copyVeil);
$('#copyG') && ($('#copyG').onclick = () => { navigator.clipboard?.writeText(wallet.g); toast('Stellar address copied'); });
// account screen
$('#acctName') && ($('#acctName').onchange = () => { const v = $('#acctName').value.trim(); v ? localStorage.setItem(nameKey(), v) : localStorage.removeItem(nameKey()); setHomeName(); toast('Wallet name saved'); });
$('#acctCopyVeil') && ($('#acctCopyVeil').onclick = copyVeil);
$('#acctCopyG') && ($('#acctCopyG').onclick = () => { navigator.clipboard?.writeText(wallet.g); toast('Stellar address copied'); });
$('#acctShielded') && ($('#acctShielded').onclick = () => $('#acctShielded').classList.toggle('shown'));
// press-and-hold (~700ms) to reveal a secret; it shows blurred behind the brand's veil until you tap it; then the button copies
function bindHoldReveal(btnId, fieldId, warnId, getVal, copyLabel, copyMsg) {
  const btn = $('#' + btnId); if (!btn) return;
  const f = $('#' + fieldId), warn = warnId ? $('#' + warnId) : null; let timer = null;
  const reveal = () => { btn.dataset.revealed = '1'; btn.classList.remove('holding'); f.textContent = getVal(); f.classList.add('reveal-veil'); f.style.display = 'block'; f.onclick = () => f.classList.toggle('shown'); if (warn) warn.style.display = 'block'; btn.textContent = copyLabel; };
  const start = (e) => { if (btn.dataset.revealed) return; e.preventDefault(); btn.classList.add('holding'); timer = setTimeout(reveal, 700); };
  const cancel = () => { if (!btn.dataset.revealed) { btn.classList.remove('holding'); clearTimeout(timer); } };
  btn.addEventListener('pointerdown', start); ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancel));
  btn.addEventListener('click', () => { if (btn.dataset.revealed) { navigator.clipboard?.writeText(getVal()); toast(copyMsg); } });
}
bindHoldReveal('revealSkBtn', 'skField', 'skWarn', () => wallet.kp.secret(), 'Copy secret key', 'Secret key copied — keep it safe');
bindHoldReveal('revealPhraseBtn', 'phraseField', 'phraseWarn', () => seedToPhrase(wallet._seed), 'Copy recovery phrase', 'Recovery phrase copied — store it safely');
$('#restoreToggle') && ($('#restoreToggle').onclick = () => $('#restoreBox').classList.toggle('hide'));
$('#restoreBtn') && ($('#restoreBtn').onclick = restore);
$('#switchWalletBtn') && ($('#switchWalletBtn').onclick = switchWallet);
$('#acctLockBtn') && ($('#acctLockBtn').onclick = () => { wallet = null; stopGPoll(); go('lock'); $('#nav').classList.add('hide'); });
$('#nav').classList.add('hide');
