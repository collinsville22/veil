// Veil transfer witness generator (SEAM v2). Builds a depth-20 plain Merkle tree,
// spends 2 input notes, creates 2 output notes, writes input.json for snarkjs, and
// prints the EXPECTED public signals in SEAM order to confirm circom's layout.

const { hash, r } = require('./poseidon2');
const { keccak256 } = require('js-sha3');
const fs = require('fs');

const TAG_PK = 1n, TAG_CM = 2n, TAG_NF = 3n, TAG_NK = 7n;
const DEPTH = 20;
const ZERO = 0n;

const ak = (ask) => hash([TAG_PK, ask]);
const nk = (ask) => hash([TAG_NK, ask]);
const commitment = (amount, akv, blinding, label) => hash([TAG_CM, amount, akv, blinding, label]);
const nullifier = (nkv, leafIndex) => hash([TAG_NF, nkv, BigInt(leafIndex)]);
const node = (l, rr) => hash([l, rr]);

// precompute zeros[level]
const zeros = [ZERO];
for (let i = 1; i <= DEPTH; i++) zeros[i] = node(zeros[i - 1], zeros[i - 1]);

// node value at (level,index) over sparse `filled` (pos->value), using zero shortcut
function nodeAt(filled, level, index) {
  const span = 2 ** level;
  const start = index * span, end = start + span;
  const has = Object.keys(filled).some((k) => { const p = +k; return p >= start && p < end; });
  if (!has) return zeros[level];
  if (level === 0) return filled[index];
  return node(nodeAt(filled, level - 1, 2 * index), nodeAt(filled, level - 1, 2 * index + 1));
}
function authPath(filled, p) {
  const elements = [], indices = [];
  let idx = p;
  for (let level = 0; level < DEPTH; level++) {
    elements.push(nodeAt(filled, level, idx ^ 1).toString());
    indices.push((idx & 1).toString());
    idx = idx >> 1;
  }
  return { elements, indices };
}

// ---- scenario: internal transfer (publicAmount = 0), same owner spends 2 notes ----
const askA = 11n, askB = 22n;       // A = sender, B = recipient
const in0 = { ask: askA, amount: 100n, blinding: 501n, label: 0n };
const in1 = { ask: askA, amount: 50n,  blinding: 502n, label: 0n };
const out0 = { ask: askB, amount: 120n, blinding: 601n, label: 0n }; // to recipient B
const out1 = { ask: askA, amount: 30n,  blinding: 602n, label: 0n }; // change to self
const publicAmount = 0n;            // 100+50 == 120+30

// real extData blob + extDataHash = keccak256(extData) mod r (matches contract)
const extData = Buffer.from('7'.repeat(64) + '0'.repeat(64) + '00112233445566778899aabbccddeeff', 'hex');
const extDataHash = BigInt('0x' + keccak256(extData)) % r;
fs.writeFileSync(__dirname + '/extdata.hex', extData.toString('hex'));

const cm0 = commitment(in0.amount, ak(in0.ask), in0.blinding, in0.label);
const cm1 = commitment(in1.amount, ak(in1.ask), in1.blinding, in1.label);
const filled = { 0: cm0, 1: cm1 };
const root = nodeAt(filled, DEPTH, 0);

const p0 = authPath(filled, 0), p1 = authPath(filled, 1);

const oc0 = commitment(out0.amount, ak(out0.ask), out0.blinding, out0.label);
const oc1 = commitment(out1.amount, ak(out1.ask), out1.blinding, out1.label);
const nf0 = nullifier(nk(in0.ask), 0);
const nf1 = nullifier(nk(in1.ask), 1);

const input = {
  root: root.toString(),
  publicAmount: publicAmount.toString(),
  extDataHash: extDataHash.toString(),
  inAsk: [in0.ask.toString(), in1.ask.toString()],
  inAmount: [in0.amount.toString(), in1.amount.toString()],
  inBlinding: [in0.blinding.toString(), in1.blinding.toString()],
  inLabel: [in0.label.toString(), in1.label.toString()],
  inPathElements: [p0.elements, p1.elements],
  inPathIndex: [p0.indices, p1.indices],
  outAmount: [out0.amount.toString(), out1.amount.toString()],
  outAk: [ak(out0.ask).toString(), ak(out1.ask).toString()],
  outBlinding: [out0.blinding.toString(), out1.blinding.toString()],
  outLabel: [out0.label.toString(), out1.label.toString()],
};

fs.writeFileSync(__dirname + '/input.json', JSON.stringify(input, null, 2));

const expectedPublic = [nf0, nf1, oc0, oc1, root, publicAmount, extDataHash].map((x) => x.toString());
fs.writeFileSync(__dirname + '/expected_public.json', JSON.stringify(expectedPublic, null, 2));

console.log('wrote input.json');
console.log('EXPECTED public signals (SEAM order [nf0,nf1,oc0,oc1,root,publicAmount,extDataHash]):');
expectedPublic.forEach((x, i) => console.log('  [' + i + '] ' + x));
