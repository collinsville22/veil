// Phase 2-4 on-chain proof: a derived ephemeral wallet establishes a trustline, executes a REAL
// path-payment swap (XLM -> TUSD) through a testnet market we set up, then BURNS itself (empty -> drop
// trustline -> account-merge). Signs with the deterministic ephemeral key. Testnet, SDK-based.
import * as sdk from '@stellar/stellar-sdk';
import { deriveEphemeralSeed } from '../web/veil-browser.js';

const HZ = 'https://horizon-testnet.stellar.org';
const server = new sdk.Horizon.Server(HZ);
const NET = sdk.Networks.TESTNET;
const native = sdk.Asset.native();
const fund = async (g) => { const r = await fetch(`https://friendbot.stellar.org?addr=${g}`); if (!r.ok && r.status !== 400) throw new Error('friendbot ' + r.status); };
const bal = async (g, code, iss) => {
  const a = await server.loadAccount(g);
  const b = a.balances.find((x) => code === 'XLM' ? x.asset_type === 'native' : (x.asset_code === code && x.asset_issuer === iss));
  return b ? b.balance : '0';
};
async function submit(kp, label, ...ops) {
  const acct = await server.loadAccount(kp.publicKey());
  let b = new sdk.TransactionBuilder(acct, { fee: '1000', networkPassphrase: NET }).setTimeout(60);
  for (const op of ops) b = b.addOperation(op);
  const tx = b.build(); tx.sign(kp);
  try { const r = await server.submitTransaction(tx); console.log(`  ${label}: ok ${r.hash.slice(0, 10)}…`); return r; }
  catch (e) { const c = e?.response?.data?.extras?.result_codes; console.log(`  ${label}: FAIL`, JSON.stringify(c) || e.message); throw e; }
}

// ephemeral burner (fresh: '22'-seed index 1; index 0 was the Phase-1 unshield)
const eph = sdk.Keypair.fromRawEd25519Seed(Buffer.from(await deriveEphemeralSeed('22'.repeat(32), 1)));
const iss = sdk.Keypair.random();   // test-asset issuer
const mm = sdk.Keypair.random();    // market maker
const TUSD = new sdk.Asset('TUSD', iss.publicKey());
console.log('ephemeral burner:', eph.publicKey());

console.log('=== fund accounts (friendbot) ===');
await Promise.all([fund(eph.publicKey()), fund(iss.publicKey()), fund(mm.publicKey())]);
await new Promise((r) => setTimeout(r, 4000));

console.log('=== set up a TUSD market (mm sells TUSD for XLM) ===');
await submit(mm, 'mm trust TUSD', sdk.Operation.changeTrust({ asset: TUSD }));
await submit(iss, 'iss -> mm 1000 TUSD', sdk.Operation.payment({ destination: mm.publicKey(), asset: TUSD, amount: '1000' }));
await submit(mm, 'mm sell offer (1 TUSD = 1 XLM)', sdk.Operation.manageSellOffer({ selling: TUSD, buying: native, amount: '1000', price: '1' }));

console.log('=== PHASE 2: burner establishes trustline (self-gas) ===');
await submit(eph, 'eph trust TUSD', sdk.Operation.changeTrust({ asset: TUSD }));

console.log('=== PHASE 3: burner SWAPS 1 XLM -> TUSD via path payment (best-route) ===');
const paths = await server.strictSendPaths(native, '1', [TUSD]).call();
const best = paths.records?.[0];
console.log('  best route dest_amount:', best ? best.destination_amount : '(none)');
await submit(eph, 'eph path-pay 1 XLM -> TUSD', sdk.Operation.pathPaymentStrictSend({
  sendAsset: native, sendAmount: '1', destination: eph.publicKey(), destAsset: TUSD, destMin: '0.5', path: [],
}));
const got = await bal(eph.publicKey(), 'TUSD', iss.publicKey());
console.log('  burner now holds:', got, 'TUSD  => SWAP', Number(got) > 0 ? 'WORKS ✓' : 'FAILED ✗');

console.log('=== PHASE 4: BURN the burner (empty -> drop trustline -> account-merge) ===');
await submit(eph, 'burn (refund TUSD, drop trustline, merge)',
  sdk.Operation.payment({ destination: iss.publicKey(), asset: TUSD, amount: got }),
  sdk.Operation.changeTrust({ asset: TUSD, limit: '0' }),
  sdk.Operation.accountMerge({ destination: mm.publicKey() }));
let burned = false;
try { await server.loadAccount(eph.publicKey()); } catch (e) { burned = e?.response?.status === 404; }
console.log('  burner account gone:', burned ? 'YES ✓ (merged, reserves reclaimed)' : 'NO ✗');
console.log('\\nLIFECYCLE', Number(got) > 0 && burned ? 'PROVEN ✓ — trustline + swap + burn all work from the ephemeral wallet' : 'INCOMPLETE');
