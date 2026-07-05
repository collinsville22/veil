// Veil NEAR-Intents bridge — SPIKE 1 (read-only, NO funds move; dry:false only issues a deposit target that expires).
// Resolves the Stellar-origin deposit-param discrepancy (INTENTS vs ORIGIN_CHAIN+MEMO) + captures the real quote shape.
const BASE = 'https://1click.chaindefuser.com';
const post = (path, body) => fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => r.text()) }));
const SPONSOR = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB'; // a real Stellar account (no USDC trustline — expect trustline errors where relevant)
const EVM_DUMMY = '0x000000000000000000000000000000000000dEaD';

const tokens = await (await fetch(BASE + '/v0/tokens')).json();
const find = (chain, sym) => tokens.find((t) => t.blockchain === chain && t.symbol === sym);
const STELLAR_USDC = find('stellar', 'USDC').assetId;
const BASE_USDC = (find('base', 'USDC') || find('arb', 'USDC')).assetId;
console.log('Stellar USDC:', STELLAR_USDC);
console.log('dest (Base/Arb) USDC:', BASE_USDC, '\n');

// openapi: what are the real depositType / depositMode enums?
try { const oa = await (await fetch(BASE + '/docs/v0/openapi.yaml')).text();
  for (const k of ['depositType', 'depositMode']) { const m = oa.match(new RegExp(k + '[\\s\\S]{0,220}?enum:[\\s\\S]{0,180}?(?=\\n\\s{0,8}\\w+:)')); if (m) console.log('OPENAPI ' + k + ':', m[0].replace(/\s+/g, ' ').slice(0, 200)); }
} catch (e) { console.log('openapi fetch err', e.message); }
console.log('');

const deadline = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const base = { dry: false, swapType: 'EXACT_INPUT', slippageTolerance: 100, amount: '10000000', deadline }; // 10.0 USDC (7dp)

// === BRIDGE-OUT combos: Stellar USDC -> Base USDC, recipient on Base ===
const outCombos = [
  ['A: xchain INTENTS', { ...base, originAsset: STELLAR_USDC, destinationAsset: BASE_USDC, depositType: 'INTENTS', recipient: EVM_DUMMY, recipientType: 'DESTINATION_CHAIN', refundTo: SPONSOR, refundType: 'INTENTS' }],
  ['B: ORIGIN_CHAIN + depositMode MEMO', { ...base, originAsset: STELLAR_USDC, destinationAsset: BASE_USDC, depositType: 'ORIGIN_CHAIN', depositMode: 'MEMO', recipient: EVM_DUMMY, recipientType: 'DESTINATION_CHAIN', refundTo: SPONSOR, refundType: 'INTENTS' }],
  ['C: ORIGIN_CHAIN no mode (expect error)', { ...base, originAsset: STELLAR_USDC, destinationAsset: BASE_USDC, depositType: 'ORIGIN_CHAIN', recipient: EVM_DUMMY, recipientType: 'DESTINATION_CHAIN', refundTo: SPONSOR, refundType: 'INTENTS' }],
];
for (const [label, body] of outCombos) {
  const r = await post('/v0/quote', body);
  const q = r.body && r.body.quote ? r.body.quote : null;
  console.log(`OUT ${label} -> HTTP ${r.status}`);
  if (q) console.log('   depositAddress:', q.depositAddress, '| depositMemo:', q.depositMemo, '| amountOut:', q.amountOut, '| fees w/r:', q.withdrawFee, q.refundFee, '| ETA:', q.timeEstimate, '| conf:', r.body.confidentiality || q.confidentiality);
  else console.log('   ->', typeof r.body === 'string' ? r.body.slice(0, 140) : JSON.stringify(r.body).slice(0, 200));
  if (q && q.depositAddress) { const s = await fetch(BASE + '/v0/status?depositAddress=' + encodeURIComponent(q.depositAddress)).then((x) => x.json()).catch((e) => ({ e: e.message })); console.log('   status:', s.status || JSON.stringify(s).slice(0, 100)); }
}

// === BRIDGE-IN shape: Base USDC -> Stellar USDC, recipient a Stellar addr (no trustline -> expect trustline 400) ===
console.log('\nIN: Base-USDC -> Stellar-USDC to a NON-trustlined G (expect trustline enforcement):');
const rin = await post('/v0/quote', { ...base, originAsset: BASE_USDC, destinationAsset: STELLAR_USDC, depositType: 'ORIGIN_CHAIN', recipient: SPONSOR, recipientType: 'DESTINATION_CHAIN', refundTo: EVM_DUMMY, refundType: 'ORIGIN_CHAIN' });
console.log('   HTTP', rin.status, '->', typeof rin.body === 'string' ? rin.body.slice(0, 160) : (rin.body.quote ? ('depositAddress ' + rin.body.quote.depositAddress + ' amountOut ' + rin.body.quote.amountOut) : JSON.stringify(rin.body).slice(0, 200)));
