// Browser-side Veil: Poseidon2 (params injected) + witness builder for a 2-in/2-out
// transfer. Pure JS (BigInt) — no Node deps. Builds the same witness as prover/gen_transfer.js.

export function makePoseidon2(P) {
  const r = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
  const RC = P.RC.map(BigInt), DIAG = P.DIAG.map(BigInt);
  const mod = (x) => ((x % r) + r) % r;
  const pow5 = (x) => { const a = mod(x * x); const b = mod(a * a); return mod(b * x); };
  const matE = (s) => { const sum = mod(s[0] + s[1] + s[2]); return [mod(sum + s[0]), mod(sum + s[1]), mod(sum + s[2])]; };
  const extR = (s, rd) => { const k = [mod(s[0] + RC[rd * 3]), mod(s[1] + RC[rd * 3 + 1]), mod(s[2] + RC[rd * 3 + 2])]; return matE([pow5(k[0]), pow5(k[1]), pow5(k[2])]); };
  const intR = (s, rd) => { const k0 = mod(s[0] + RC[rd * 3]); const ss = [pow5(k0), s[1], s[2]]; const sum = mod(ss[0] + ss[1] + ss[2]); return [mod(sum + mod(DIAG[0] * ss[0])), mod(sum + mod(DIAG[1] * ss[1])), mod(sum + mod(DIAG[2] * ss[2]))]; };
  const perm = (inp) => { let s = matE([mod(inp[0]), mod(inp[1]), mod(inp[2])]); const hF = P.RF / 2, tot = P.RF + P.RP; for (let rd = 0; rd < tot; rd++) s = (rd < hF || rd >= hF + P.RP) ? extR(s, rd) : intR(s, rd); return s; };
  const hash = (inp) => { const RATE = 2; const IV = mod(BigInt(inp.length) << 64n); let st = [0n, 0n, IV], idx = 0; for (let i = 0; i < inp.length; i++) { if (idx === RATE) { st = perm(st); idx = 0; } st[idx] = mod(st[idx] + mod(inp[i])); idx++; } st = perm(st); return st[0]; };
  return { hash, r };
}

const TAG_PK = 1n, TAG_CM = 2n, TAG_NF = 3n, TAG_NK = 7n, DEPTH = 20;
const FR = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;

// Derive the shielded identity (ask -> ak) from a 32-byte seed (e.g. passkey PRF output).
// Uses WebCrypto SHA-512 + Poseidon2, matching the client key hierarchy.
export async function deriveIdentity(H, seedHex) {
  const seed = Uint8Array.from(seedHex.match(/../g).map((h) => parseInt(h, 16)));
  const buf = new Uint8Array([...seed, ...new TextEncoder().encode('veil-spend')]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', buf));
  const ask = BigInt('0x' + [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')) % FR;
  const ak = H([TAG_PK, ask]);
  const nk = H([TAG_NK, ask]);
  return { ask: ask.toString(16).padStart(64, '0'), ak: ak.toString(16).padStart(64, '0'), nk: nk.toString(16).padStart(64, '0') };
}

// Derive the user's on-chain Stellar (ed25519) account from the SAME passkey seed,
// domain-separated from the shielded keys ('veil-spend'/'veil-enc'). Mirrors deriveIdentity:
// WebCrypto SHA-512(seed || 'veil-stellar' || indexByte), first 32 bytes = ed25519 raw seed.
// index defaults to 0; reserved for future multi-account-per-passkey without new deps.
export async function deriveStellarSeed(seedHex, index = 0) {
  const seed = Uint8Array.from(seedHex.match(/../g).map((h) => parseInt(h, 16)));
  const tag = new TextEncoder().encode('veil-stellar');
  const buf = new Uint8Array([...seed, ...tag, index & 0xff]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', buf));
  return digest.slice(0, 32); // 32-byte ed25519 seed
}

// Derive a SINGLE-USE ephemeral Stellar account for a private swap, domain-separated from the user's
// main account ('veil-eph-swap'). Recoverable from the seed (a stuck swap can always be re-derived and
// swept) yet on-chain just a fresh, unlinkable G-address with no relation to the user. index = a
// monotonic per-swap counter (8-byte little-endian, room for 2^64 swaps). NEVER reuse an index.
export async function deriveEphemeralSeed(seedHex, index = 0) {
  const seed = Uint8Array.from(seedHex.match(/../g).map((h) => parseInt(h, 16)));
  const tag = new TextEncoder().encode('veil-eph-swap');
  const idx = new Uint8Array(8);
  new DataView(idx.buffer).setBigUint64(0, BigInt(index), true);
  const buf = new Uint8Array([...seed, ...tag, ...idx]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', buf));
  return digest.slice(0, 32); // 32-byte ed25519 seed for a fresh Keypair.fromRawEd25519Seed
}

// Tree helpers over a sparse leaf map (bigint commitments by index).
function makeTree(H) {
  const node = (l, rr) => H([l, rr]);
  const z = [0n]; for (let i = 1; i <= DEPTH; i++) z[i] = node(z[i - 1], z[i - 1]);
  const nodeAt = (f, lvl, idx) => { const sp = 2 ** lvl, s = idx * sp, e = s + sp; if (!Object.keys(f).some((k) => +k >= s && +k < e)) return z[lvl]; if (lvl === 0) return f[idx]; return node(nodeAt(f, lvl - 1, 2 * idx), nodeAt(f, lvl - 1, 2 * idx + 1)); };
  const authPath = (f, p) => { const el = [], ix = []; let idx = p; for (let l = 0; l < DEPTH; l++) { el.push(nodeAt(f, l, idx ^ 1).toString()); ix.push((idx & 1).toString()); idx >>= 1; } return { el, ix }; };
  return { node, nodeAt, authPath, root: (f) => nodeAt(f, DEPTH, 0) };
}
const akOf = (H, ask) => H([1n, ask]);
const nkOf = (H, ask) => H([7n, ask]);
const cmOf = (H, amt, akv, b, l) => H([2n, amt, akv, b, l]);
const nfOf = (H, nkv, i) => H([3n, nkv, BigInt(i)]);

// DYNAMIC transfer: build a witness against an arbitrary on-chain tree (leaves by index).
// inputs/outputs: 2 each. This is the real-wallet path (send to any address).
export function buildTransferDyn(H, leaves, inputs, outputs, publicAmountField, extDataHash) {
  const T = makeTree(H);
  const f = { ...leaves };
  const rt = T.root(f);
  const s = (x) => x.toString();
  const inAsk = [], inAmount = [], inBlinding = [], inLabel = [], inPathElements = [], inPathIndex = [];
  for (const i of inputs) { inAsk.push(s(i.ask)); inAmount.push(s(i.amount)); inBlinding.push(s(i.blinding)); inLabel.push(s(i.label)); const ap = T.authPath(f, i.index); inPathElements.push(ap.el); inPathIndex.push(ap.ix); }
  const outAmount = [], outAk = [], outBlinding = [], outLabel = [];
  for (const o of outputs) { outAmount.push(s(o.amount)); outAk.push(s(o.ak)); outBlinding.push(s(o.blinding)); outLabel.push(s(o.label)); }
  const input = { root: rt.toString(), publicAmount: publicAmountField.toString(), extDataHash: extDataHash.toString(), inAsk, inAmount, inBlinding, inLabel, inPathElements, inPathIndex, outAmount, outAk, outBlinding, outLabel };
  const nf0 = nfOf(H, nkOf(H, BigInt(inputs[0].ask)), inputs[0].index);
  const nf1 = nfOf(H, nkOf(H, BigInt(inputs[1].ask)), inputs[1].index);
  const oc0 = cmOf(H, BigInt(outputs[0].amount), BigInt(outputs[0].ak), BigInt(outputs[0].blinding), BigInt(outputs[0].label));
  const oc1 = cmOf(H, BigInt(outputs[1].amount), BigInt(outputs[1].ak), BigInt(outputs[1].blinding), BigInt(outputs[1].label));
  return { input, root: rt, expected: [nf0, nf1, oc0, oc1, rt, publicAmountField, extDataHash].map((x) => x.toString()) };
}
export { akOf, nkOf, cmOf };

// Build the demo witness (Alice spends two notes -> Bob 120 + change 30, publicAmount 0).
export function buildWitness(H, extDataHash) {
  const ak = (ask) => H([TAG_PK, ask]);
  const nk = (ask) => H([TAG_NK, ask]);
  const cm = (a, akv, b, l) => H([TAG_CM, a, akv, b, l]);
  const nf = (nkv, i) => H([TAG_NF, nkv, BigInt(i)]);
  const node = (l, rr) => H([l, rr]);
  const zeros = [0n]; for (let i = 1; i <= DEPTH; i++) zeros[i] = node(zeros[i - 1], zeros[i - 1]);
  const nodeAt = (f, lvl, idx) => { const sp = 2 ** lvl, s = idx * sp, e = s + sp; if (!Object.keys(f).some((k) => +k >= s && +k < e)) return zeros[lvl]; if (lvl === 0) return f[idx]; return node(nodeAt(f, lvl - 1, 2 * idx), nodeAt(f, lvl - 1, 2 * idx + 1)); };
  const authPath = (f, p) => { const el = [], ix = []; let idx = p; for (let l = 0; l < DEPTH; l++) { el.push(nodeAt(f, l, idx ^ 1).toString()); ix.push((idx & 1).toString()); idx >>= 1; } return { el, ix }; };

  const in0 = { ask: 11n, amount: 100n, blinding: 501n, label: 0n };
  const in1 = { ask: 11n, amount: 50n, blinding: 502n, label: 0n };
  const out0 = { ask: 22n, amount: 120n, blinding: 601n, label: 0n };
  const out1 = { ask: 11n, amount: 30n, blinding: 602n, label: 0n };
  const cm0 = cm(in0.amount, ak(in0.ask), in0.blinding, in0.label);
  const cm1 = cm(in1.amount, ak(in1.ask), in1.blinding, in1.label);
  const f = { 0: cm0, 1: cm1 };
  const root = nodeAt(f, DEPTH, 0);
  const p0 = authPath(f, 0), p1 = authPath(f, 1);
  const input = {
    root: root.toString(), publicAmount: '0', extDataHash: extDataHash.toString(),
    inAsk: ['11', '11'], inAmount: ['100', '50'], inBlinding: ['501', '502'], inLabel: ['0', '0'],
    inPathElements: [p0.el, p1.el], inPathIndex: [p0.ix, p1.ix],
    outAmount: ['120', '30'], outAk: [ak(out0.ask).toString(), ak(out1.ask).toString()],
    outBlinding: ['601', '602'], outLabel: ['0', '0'],
  };
  const expected = [nf(nk(in0.ask), 0), nf(nk(in1.ask), 1), cm(out0.amount, ak(out0.ask), out0.blinding, out0.label), cm(out1.amount, ak(out1.ask), out1.blinding, out1.label), root, 0n, extDataHash];
  return { input, expectedRoot: root.toString(), expected: expected.map((x) => x.toString()) };
}
