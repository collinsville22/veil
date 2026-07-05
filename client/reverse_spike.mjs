// REVERSE PRIVATE SWAP — testnet spike. Proves the two genuinely-new mechanics of the
// private on-ramp (external token -> burner swaps -> deposit shielded to the USER's key):
//   STAGE 1 (the crux): a fresh burner B funds deposit() while the note is OWNED by a
//            separate user key (ak = H([1, ask_user])). Cross-checked on-chain via test_commit
//            and the user's nullifier shown unspent => owned + spendable by the user, not B.
//   STAGE 2 (sponsorship): a sponsor S creates burner B2 + a TOKEN_X trustline with B2 holding
//            ZERO of its own reserve (CAP-0033), then tears it down returning reserves to S.
// The swap leg (burner path-payment) + burn are already proven by the forward swap (swap_lifecycle.mjs);
// the reverse routes (token->XLM) were verified live this session. Run: node client/reverse_spike.mjs
import { readFileSync } from 'fs';
import { randomBytes } from 'node:crypto';
import { makePoseidon2, akOf, nkOf, cmOf } from '../web/veil-browser.js';

// ---- load the vendored Stellar SDK (UMD bundle) ----
const sdkCode = readFileSync(new URL('../web/vendor/stellar-sdk.min.js', import.meta.url), 'utf8');
const g = {}, mod = { exports: {} };
new Function('module', 'exports', 'window', 'self', 'globalThis', 'global', sdkCode)(mod, mod.exports, g, g, g, g);
const SDK = g.StellarSdk || (mod.exports && mod.exports.Contract ? mod.exports : g);

const HORIZON = 'https://horizon-testnet.stellar.org';
const RPC = 'https://soroban-testnet.stellar.org';
const VAULT = 'CD5GSQA73SXCWRLBIZCSYBVJOMNED65WISDKNHOCWK7CNES4JE5ROOTZ'; // testnet XLM vault (native token, VK set)
const NET = SDK.Networks.TESTNET;

const P = JSON.parse(readFileSync(new URL('../web/params.json', import.meta.url), 'utf8'));
const H = makePoseidon2(P).hash;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randKp = () => SDK.Keypair.fromRawEd25519Seed(randomBytes(32)); // node PRNG (bundle's Keypair.random has no PRNG here)
const hex32 = (b) => BigInt(b).toString(16).padStart(64, '0');
const sb = (hex) => SDK.xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
const i128 = (v) => SDK.nativeToScVal(v, { type: 'i128' });
let PASS = true;
const ok = (cond, msg) => { console.log((cond ? '  PASS ' : '  FAIL ') + msg); if (!cond) PASS = false; };

async function friendbot(pub) {
  const r = await fetch('https://friendbot.stellar.org/?addr=' + pub);
  if (!r.ok && r.status !== 400) throw new Error('friendbot ' + r.status);
  await sleep(1500);
}
// Raw soroban-rpc JSON — bypasses the vendored SDK's XDR meta parser (older bundle != current testnet protocol).
async function rpcCall(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return (await r.json()).result;
}
const scv = (b64) => SDK.scValToNative(SDK.xdr.ScVal.fromXDR(b64, 'base64')); // parse a single small return SCVal

async function stage1() {
  console.log('\n=== STAGE 1 — deposit-as-user (the crux): burner funds, user owns ===');
  const rpc = new SDK.rpc.Server(RPC);

  // user identity — small ask so the on-chain test_commit (i128 args) can cross-check
  const askUser = 11n, amount = 25000000n, blinding = 501n, label = 0n;
  const akUser = akOf(H, askUser), nkUser = nkOf(H, askUser);
  const cmClient = cmOf(H, amount, akUser, blinding, label);
  console.log('  user ak  =', hex32(akUser));
  console.log('  cm(client) =', hex32(cmClient));

  // fresh burner B funds the deposit; B does NOT know ask_user
  const B = randKp();
  console.log('  burner B =', B.publicKey());
  await friendbot(B.publicKey());

  // build + submit deposit(from=B, ak=akUser, ...) — note owned by user, funded+signed by B
  let src = await rpc.getAccount(B.publicKey());
  const c = new SDK.Contract(VAULT);
  const op = c.call('deposit',
    SDK.Address.fromString(B.publicKey()).toScVal(),
    i128(amount), sb(hex32(akUser)), sb(hex32(blinding)), sb(hex32(label)), sb('00'));
  let tx = new SDK.TransactionBuilder(src, { fee: '2000000', networkPassphrase: NET }).addOperation(op).setTimeout(60).build();
  tx = await rpc.prepareTransaction(tx);
  tx.sign(B);
  const sent = await rpc.sendTransaction(tx);
  console.log('  deposit tx', sent.hash, 'status', sent.status);
  let res;
  for (let i = 0; i < 30; i++) { res = await rpcCall('getTransaction', { hash: sent.hash }); if (res && res.status && res.status !== 'NOT_FOUND') break; await sleep(2000); }
  ok(res && res.status === 'SUCCESS', 'deposit SUCCESS (burner-funded, ak=user)  [' + (res && res.status) + ']');
  if (!res || res.status !== 'SUCCESS') { if (res && res.resultXdr) console.log('  resultXdr', res.resultXdr); return; }
  let pos = null;
  if (res.returnValue) { pos = scv(res.returnValue); console.log('  inserted leaf index =', pos); }
  else console.log('  (no returnValue field in RPC result)');

  // (A) on-chain cross-check: test_commit(amount, ask_user, blinding, label) == cm(client)
  src = await rpc.getAccount(B.publicKey());
  const opTC = c.call('test_commit', i128(amount), i128(askUser), i128(blinding), i128(label));
  const txTC = new SDK.TransactionBuilder(src, { fee: '200000', networkPassphrase: NET }).addOperation(opTC).setTimeout(30).build();
  const simTC = await rpcCall('simulateTransaction', { transaction: txTC.toXDR() });
  const cmChainHex = Buffer.from(scv(simTC.results[0].xdr)).toString('hex');
  console.log('  cm(on-chain test_commit) =', cmChainHex);
  ok(cmChainHex === hex32(cmClient), 'on-chain commit == client commit (note binds to USER ak)');

  // (B) the note is unspent and spendable only by the holder of nk_user
  if (pos !== null) {
    const nf = H([3n, nkUser, BigInt(pos)]);
    console.log('  user nullifier nf =', hex32(nf));
    src = await rpc.getAccount(B.publicKey());
    const opNF = c.call('nullifier_used', sb(hex32(nf)));
    const txNF = new SDK.TransactionBuilder(src, { fee: '200000', networkPassphrase: NET }).addOperation(opNF).setTimeout(30).build();
    const simNF = await rpcCall('simulateTransaction', { transaction: txNF.toXDR() });
    ok(scv(simNF.results[0].xdr) === false, "user's nullifier is UNSPENT (note spendable by user)");
  }
}

async function stage2() {
  console.log('\n=== STAGE 2 — sponsored bootstrap + reclaim (CAP-0033) ===');
  const hz = new SDK.Horizon.Server(HORIZON);
  const S = randKp(), ISS = randKp(), B2 = randKp();
  console.log('  sponsor S =', S.publicKey());
  console.log('  burner B2 =', B2.publicKey(), '(created by sponsorship, 0 own reserve)');
  await friendbot(S.publicKey()); await friendbot(ISS.publicKey());
  const TT = new SDK.Asset('TT', ISS.publicKey());
  const natBal = (a) => a.balances.find((b) => b.asset_type === 'native').balance;

  // ---- bootstrap: begin[S] -> createAccount[S] -> changeTrust[B2] -> end[B2] ----
  let sa = await hz.loadAccount(S.publicKey());
  const sStart = Number(natBal(sa));
  let tx = new SDK.TransactionBuilder(sa, { fee: '400', networkPassphrase: NET })
    .addOperation(SDK.Operation.beginSponsoringFutureReserves({ sponsoredId: B2.publicKey() }))
    .addOperation(SDK.Operation.createAccount({ destination: B2.publicKey(), startingBalance: '0' }))
    .addOperation(SDK.Operation.changeTrust({ asset: TT, source: B2.publicKey() }))
    .addOperation(SDK.Operation.endSponsoringFutureReserves({ source: B2.publicKey() }))
    .setTimeout(120).build();
  tx.sign(S); tx.sign(B2);
  try { const r = await hz.submitTransaction(tx); console.log('  bootstrap tx', r.hash); }
  catch (e) { console.log('  bootstrap FAILED', JSON.stringify(e?.response?.data?.extras?.result_codes || e.message)); PASS = false; return; }

  const b2 = await hz.loadAccount(B2.publicKey());
  ok(true, 'B2 account created via sponsorship');
  ok(Number(natBal(b2)) === 0, 'B2 holds 0 XLM of its own (reserve sponsored by S)  [' + natBal(b2) + ']');
  ok(b2.balances.some((b) => b.asset_code === 'TT' && b.asset_issuer === ISS.publicKey()), 'B2 has the TOKEN_X (TT) trustline');

  // ---- teardown: revokeTrustline[S] -> changeTrust0[B2] -> revokeAccount[S] -> merge[B2] ----
  let sa2 = await hz.loadAccount(S.publicKey());
  let td = new SDK.TransactionBuilder(sa2, { fee: '400', networkPassphrase: NET })
    .addOperation(SDK.Operation.revokeTrustlineSponsorship({ account: B2.publicKey(), asset: TT }))
    .addOperation(SDK.Operation.changeTrust({ asset: TT, limit: '0', source: B2.publicKey() }))
    .addOperation(SDK.Operation.revokeAccountSponsorship({ account: B2.publicKey() }))
    .addOperation(SDK.Operation.accountMerge({ destination: S.publicKey(), source: B2.publicKey() }))
    .setTimeout(120).build();
  td.sign(S); td.sign(B2);
  let teardownOk = false;
  try { const r = await hz.submitTransaction(td); console.log('  teardown tx', r.hash); teardownOk = true; }
  catch (e) {
    console.log('  teardown(order A) failed:', JSON.stringify(e?.response?.data?.extras?.result_codes || e.message));
    // fallback order B: changeTrust0[B2] -> merge[B2] (rely on auto-release of sponsored entries on removal)
    try {
      let sa3 = await hz.loadAccount(S.publicKey());
      let td2 = new SDK.TransactionBuilder(sa3, { fee: '400', networkPassphrase: NET })
        .addOperation(SDK.Operation.changeTrust({ asset: TT, limit: '0', source: B2.publicKey() }))
        .addOperation(SDK.Operation.accountMerge({ destination: S.publicKey(), source: B2.publicKey() }))
        .setTimeout(120).build();
      td2.sign(S); td2.sign(B2);
      const r2 = await hz.submitTransaction(td2); console.log('  teardown(order B) tx', r2.hash); teardownOk = true;
    } catch (e2) { console.log('  teardown(order B) failed:', JSON.stringify(e2?.response?.data?.extras?.result_codes || e2.message)); }
  }
  ok(teardownOk, 'teardown submitted (trustline + account removed)');

  let gone = false;
  try { await hz.loadAccount(B2.publicKey()); } catch (e) { gone = (e?.response?.status === 404); }
  ok(gone, 'B2 deleted (merged back into S)');
  const sEnd = Number(natBal(await hz.loadAccount(S.publicKey())));
  console.log('  S balance: start', sStart, '-> end', sEnd, '(reserves returned minus fees)');
  ok(sEnd > sStart - 1, 'S reserves reclaimed (no material loss)');
}

(async () => {
  console.log('REVERSE PRIVATE SWAP SPIKE — testnet');
  try { await stage1(); } catch (e) { console.log('  STAGE 1 ERROR', e.message); PASS = false; }
  try { await stage2(); } catch (e) { console.log('  STAGE 2 ERROR', e.message); PASS = false; }
  console.log('\n==== ' + (PASS ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED') + ' ====');
  process.exit(PASS ? 0 : 1);
})();
