// Dynamic mainnet unshield: reconstruct the live contract's tree (known leaves 0-3),
// add 2 new deposits (4,5), and build an unshield proof (withdraw 50) against the
// real 6-leaf tree using the dynamic builder. Uses the OLD contract ABI (no enc).
const path = require('path');
const { buildTransfer, ak, commitment, r } = require('../client/wallet');
const { keccak256 } = require('js-sha3');
const fs = require('fs');

// existing on-chain leaves 0-3 (verified: 6-leaf... actually 4-leaf root == live root)
const leaves = {
  0: commitment(100n, ak(11n), 501n, 0n),
  1: commitment(50n, ak(11n), 502n, 0n),
  2: commitment(120n, ak(22n), 601n, 0n),
  3: commitment(30n, ak(11n), 602n, 0n),
};
// new notes I deposit at positions 4,5
const in0 = { ask: 11n, amount: 200n, blinding: 801n, label: 0n, index: 4 };
const in1 = { ask: 11n, amount: 100n, blinding: 802n, label: 0n, index: 5 };
leaves[4] = commitment(in0.amount, ak(in0.ask), in0.blinding, in0.label);
leaves[5] = commitment(in1.amount, ak(in1.ask), in1.blinding, in1.label);

const outputs = [
  { amount: 250n, ak: ak(11n), blinding: 803n, label: 0n }, // change to self
  { amount: 0n, ak: ak(11n), blinding: 804n, label: 0n },   // dummy
];
const extData = Buffer.from('beef'.repeat(16), 'hex');
const extDataHash = BigInt('0x' + keccak256(extData)) % r;
const publicAmountField = r - 50n; // withdraw 50

const { input, root } = buildTransfer(leaves, [in0, in1], outputs, publicAmountField, extDataHash);
fs.writeFileSync(path.join(__dirname, 'mu_input.json'), JSON.stringify(input));
fs.writeFileSync(path.join(__dirname, 'mu_extdata.hex'), extData.toString('hex'));
const h64 = (n) => n.toString(16).padStart(64, '0');
fs.writeFileSync(path.join(__dirname, 'mu_meta.json'), JSON.stringify({
  ak11: h64(ak(11n)), b801: h64(801n), b802: h64(802n), zero: h64(0n),
  root: h64(root),
}, null, 2));
console.log('6-leaf root (after my deposits):', h64(root));
console.log('cm4:', h64(leaves[4]).slice(0, 16), ' cm5:', h64(leaves[5]).slice(0, 16));
