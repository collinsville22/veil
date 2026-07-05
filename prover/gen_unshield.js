// Veil UNSHIELD witness: spend 2 shielded notes, keep change, and withdraw value
// to a transparent recipient (publicAmount < 0). Demonstrates money LEAVING the pool.
//   spend 200 + 100 = 300 ; output 250 change + 0 dummy ; publicAmount = -50 -> recipient gets 50.
const { hash, r } = require('./poseidon2');
const { keccak256 } = require('js-sha3');
const fs = require('fs');

const TAG_PK = 1n, TAG_CM = 2n, TAG_NF = 3n, TAG_NK = 7n, DEPTH = 20, ZERO = 0n;
const ak = (a) => hash([TAG_PK, a]);
const nk = (a) => hash([TAG_NK, a]);
const commitment = (amt, akv, b, l) => hash([TAG_CM, amt, akv, b, l]);
const nullifier = (nkv, i) => hash([TAG_NF, nkv, BigInt(i)]);
const node = (l, rr) => hash([l, rr]);
const zeros = [ZERO]; for (let i = 1; i <= DEPTH; i++) zeros[i] = node(zeros[i - 1], zeros[i - 1]);
function nodeAt(f, lvl, idx) { const sp = 2 ** lvl, s = idx * sp, e = s + sp; if (!Object.keys(f).some((k) => +k >= s && +k < e)) return zeros[lvl]; if (lvl === 0) return f[idx]; return node(nodeAt(f, lvl - 1, 2 * idx), nodeAt(f, lvl - 1, 2 * idx + 1)); }
function authPath(f, p) { const el = [], ix = []; let idx = p; for (let l = 0; l < DEPTH; l++) { el.push(nodeAt(f, l, idx ^ 1).toString()); ix.push((idx & 1).toString()); idx >>= 1; } return { el, ix }; }

const in0 = { ask: 11n, amount: 200n, blinding: 701n, label: 0n };
const in1 = { ask: 11n, amount: 100n, blinding: 702n, label: 0n };
const out0 = { ask: 11n, amount: 250n, blinding: 703n, label: 0n }; // change to self
const out1 = { ask: 11n, amount: 0n, blinding: 704n, label: 0n };   // dummy
const withdrawAmt = 50n;
const publicAmountField = (r - withdrawAmt); // field_signed(-50) = r - 50

const extData = Buffer.from('cafe'.repeat(16) + '00112233445566778899aabbccddeeff', 'hex');
const extDataHash = BigInt('0x' + keccak256(extData)) % r;

const cm0 = commitment(in0.amount, ak(in0.ask), in0.blinding, in0.label);
const cm1 = commitment(in1.amount, ak(in1.ask), in1.blinding, in1.label);
const f = { 0: cm0, 1: cm1 };
const root = nodeAt(f, DEPTH, 0);
const p0 = authPath(f, 0), p1 = authPath(f, 1);
const oc0 = commitment(out0.amount, ak(out0.ask), out0.blinding, out0.label);
const oc1 = commitment(out1.amount, ak(out1.ask), out1.blinding, out1.label);
const nf0 = nullifier(nk(in0.ask), 0), nf1 = nullifier(nk(in1.ask), 1);

const input = {
  root: root.toString(), publicAmount: publicAmountField.toString(), extDataHash: extDataHash.toString(),
  inAsk: ['11', '11'], inAmount: ['200', '100'], inBlinding: ['701', '702'], inLabel: ['0', '0'],
  inPathElements: [p0.el, p1.el], inPathIndex: [p0.ix, p1.ix],
  outAmount: ['250', '0'], outAk: [ak(out0.ask).toString(), ak(out1.ask).toString()],
  outBlinding: ['703', '704'], outLabel: ['0', '0'],
};
fs.writeFileSync(__dirname + '/unshield_input.json', JSON.stringify(input, null, 2));
fs.writeFileSync(__dirname + '/unshield_extdata.hex', extData.toString('hex'));
const expected = [nf0, nf1, oc0, oc1, root, publicAmountField, extDataHash].map((x) => x.toString());
fs.writeFileSync(__dirname + '/unshield_expected.json', JSON.stringify(expected, null, 2));
// deposit params: amounts + blindings for the 2 input notes (to set up the tree)
fs.writeFileSync(__dirname + '/unshield_deposits.json', JSON.stringify({
  ak11: ak(11n).toString(16).padStart(64, '0'),
  notes: [{ amount: 200, blinding: '701' }, { amount: 100, blinding: '702' }],
  root: root.toString(16).padStart(64, '0'),
}, null, 2));
console.log('wrote unshield_input.json  (publicAmount=-50, withdraw 50)');
console.log('root:', root.toString(16).padStart(64, '0'));
console.log('nf0:', nf0.toString(16).slice(0, 16));
