// PRIVATE SUPPLY LENDING — testnet spike. Proves the load-bearing choreography of private yield:
//   a fresh BURNER dynamically reads a Blend pool, supplies XLM (submit[Supply]), holds the bToken
//   position AT ITS OWN address, then withdraws principal+yield (submit[Withdraw]). The burner-signs-
//   Soroban-call + reshield legs are already proven (reverse_spike.mjs / depositAsBurner); this proves
//   the NEW bits: dynamic reserve reads + the submit/Request ScVal encoding + position-at-burner.
// Run: node client/lend_spike.mjs
import { readFileSync } from 'fs';
import { randomBytes } from 'node:crypto';

const sdkCode = readFileSync(new URL('../web/vendor/stellar-sdk.min.js', import.meta.url), 'utf8');
const g = {}, mod = { exports: {} };
new Function('module', 'exports', 'window', 'self', 'globalThis', 'global', sdkCode)(mod, mod.exports, g, g, g, g);
const SDK = g.StellarSdk || (mod.exports && mod.exports.Contract ? mod.exports : g);

const RPC = 'https://soroban-testnet.stellar.org';
const NET = SDK.Networks.TESTNET;
const POOL = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF'; // Blend V2 testnet "TestnetV2" pool
const XLM_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'; // native XLM SAC (trustline-free)
const SCALAR12 = 1000000000000n; // V2 b_rate scaling
const SUPPLY = 50000000n;        // 5 XLM
const I128_MAX = (1n << 127n) - 1n;

const rpc = new SDK.rpc.Server(RPC);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randKp = () => SDK.Keypair.fromRawEd25519Seed(randomBytes(32));
const i128 = (v) => SDK.nativeToScVal(v, { type: 'i128' });
const addr = (a) => SDK.Address.fromString(a).toScVal();
const scv = (b64) => SDK.scValToNative(SDK.xdr.ScVal.fromXDR(b64, 'base64'));
let PASS = true; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) PASS = false; };

async function rpcCall(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return (await r.json()).result;
}
async function fundAndWait(pub) {
  await fetch('https://friendbot.stellar.org/?addr=' + pub).catch(() => {});
  for (let i = 0; i < 25; i++) { try { await rpc.getAccount(pub); return; } catch (e) { /* not on RPC yet */ } await sleep(2000); }
  throw new Error('account not funded/visible after wait');
}

// Request = #[contracttype] struct -> scvMap with scvSymbol keys, fields ALPHABETICAL (address, amount, request_type)
function requestScVal(rt, asset, amount) {
  return SDK.xdr.ScVal.scvMap([
    new SDK.xdr.ScMapEntry({ key: SDK.xdr.ScVal.scvSymbol('address'), val: addr(asset) }),
    new SDK.xdr.ScMapEntry({ key: SDK.xdr.ScVal.scvSymbol('amount'), val: i128(amount) }),
    new SDK.xdr.ScMapEntry({ key: SDK.xdr.ScVal.scvSymbol('request_type'), val: SDK.xdr.ScVal.scvU32(rt) }),
  ]);
}
// read-only contract call via raw simulate (avoids the vendored SDK's meta XDR parser)
async function read(srcPub, contractId, method, ...args) {
  const c = new SDK.Contract(contractId);
  const src = await rpc.getAccount(srcPub);
  const tx = new SDK.TransactionBuilder(src, { fee: '100', networkPassphrase: NET }).addOperation(c.call(method, ...args)).setTimeout(30).build();
  const sim = await rpcCall('simulateTransaction', { transaction: tx.toXDR() });
  if (!sim || sim.error || !sim.results) throw new Error('sim error: ' + (sim && (sim.error || JSON.stringify(sim).slice(0, 160))));
  return scv(sim.results[0].xdr);
}
// burner-signed Soroban invocation (generalized depositAsBurner): build -> prepare -> sign -> submit -> raw-poll
async function burnerInvoke(kp, contractId, method, args, label) {
  const c = new SDK.Contract(contractId);
  let tx, prepared = false;
  for (let attempt = 0; attempt < 8 && !prepared; attempt++) {        // retry prepare on the just-funded-account simulation-snapshot lag
    tx = new SDK.TransactionBuilder(await rpc.getAccount(kp.publicKey()), { fee: '3000000', networkPassphrase: NET })
      .addOperation(c.call(method, ...args)).setTimeout(60).build();
    try { tx = await rpc.prepareTransaction(tx); prepared = true; } // simulates + attaches footprint/auth (incl. the SAC transfer sub-invocation)
    catch (e) { if (/missing|not found/i.test(e.message || '')) { await sleep(3000); continue; } throw e; }
  }
  if (!prepared) throw new Error(label + ' prepare failed (account not settled)');
  tx.sign(kp);                            // from==spender==source burner => envelope sig covers require_auth
  const sent = await rpc.sendTransaction(tx);
  let res; for (let i = 0; i < 30; i++) { res = await rpcCall('getTransaction', { hash: sent.hash }); if (res && res.status && res.status !== 'NOT_FOUND') break; await sleep(2000); }
  if (!res || res.status !== 'SUCCESS') throw new Error(label + ' ' + (res && res.status) + ' ' + ((res && res.resultXdr) || ''));
  return sent.hash;
}
const supplyOf = (positions, idx) => {
  const m = positions && positions.supply; if (!m) return 0n;
  if (m instanceof Map) { for (const [k, v] of m) if (Number(k) === idx) return BigInt(v); return 0n; }
  return BigInt(m[idx] || 0n);
};

(async () => {
  console.log('PRIVATE SUPPLY LENDING SPIKE — Blend V2 testnet');
  const B = randKp();
  console.log('  burner B =', B.publicKey());
  await fundAndWait(B.publicKey());
  await sleep(5000); // let the soroban-rpc simulation snapshot catch up to the freshly-funded account

  // ---- DYNAMIC DISCOVERY (read-only) ----
  console.log('\n=== discovery: read the pool live ===');
  const reserves = await read(B.publicKey(), POOL, 'get_reserve_list');
  const list = (reserves || []).map(String);
  console.log('  reserves:', list.map((a) => a.slice(0, 6) + '…').join(', '));
  const xi = list.indexOf(XLM_SAC);
  ok(xi >= 0, 'XLM is a reserve in pool ' + POOL.slice(0, 8) + '… (index ' + xi + ')');
  if (xi < 0) { console.log('  (XLM not a reserve — adapt asset)'); process.exit(1); }
  const reserve = await read(B.publicKey(), POOL, 'get_reserve', addr(XLM_SAC));
  const bRate = BigInt((reserve && reserve.data && reserve.data.b_rate) || (reserve && reserve.b_rate) || 0n);
  console.log('  XLM reserve b_rate =', bRate.toString(), '(1 bToken =', (Number(bRate) / 1e12).toFixed(6), 'XLM)');
  ok(bRate > 0n, 'read live b_rate (dynamic rate read works)');

  // ---- SUPPLY (burner submits [Supply]) ----
  console.log('\n=== supply: burner submits [Supply 5 XLM] ===');
  const reqSupply = SDK.xdr.ScVal.scvVec([requestScVal(0, XLM_SAC, SUPPLY)]);
  const a = addr(B.publicKey());
  const h1 = await burnerInvoke(B, POOL, 'submit', [a, a, a, reqSupply], 'supply');
  ok(true, 'supply SUCCESS tx ' + h1.slice(0, 10) + '…');

  // ---- position is AT THE BURNER ADDRESS ----
  const pos1 = await read(B.publicKey(), POOL, 'get_positions', a);
  const shares = supplyOf(pos1, xi);
  console.log('  burner position supply[XLM] =', shares.toString(), 'bTokens ≈', (Number(shares * bRate / 1000000n) / 1e6).toFixed(4), 'XLM');
  ok(shares > 0n, 'position held AT THE BURNER ADDRESS (bToken supply > 0) — unlinked to any identity');

  // ---- WITHDRAW (full exit with yield) ----
  console.log('\n=== withdraw: burner submits [Withdraw MAX] ===');
  const reqWithdraw = SDK.xdr.ScVal.scvVec([requestScVal(1, XLM_SAC, I128_MAX)]);
  const h2 = await burnerInvoke(B, POOL, 'submit', [a, a, a, reqWithdraw], 'withdraw');
  ok(true, 'withdraw SUCCESS tx ' + h2.slice(0, 10) + '…');
  const pos2 = await read(B.publicKey(), POOL, 'get_positions', a);
  ok(supplyOf(pos2, xi) === 0n, 'position closed after withdraw (supply[XLM] == 0)');

  console.log('\n==== ' + (PASS ? 'ALL CHECKS PASSED — private supply lending is real' : 'SOME CHECKS FAILED') + ' ====');
  process.exitCode = PASS ? 0 : 1; // clean exit (avoid the libuv teardown assertion from abrupt process.exit)
})().catch((e) => { console.log('SPIKE ERROR', e.message); process.exitCode = 1; });
