// Generate 2 DISTINCT real transfer proofs against a shared 4-leaf tree, for the testnet
// batched_transact e2e. Outputs batch_args.json: vk + the 4 deposit notes + 2 transfers
// (proof bytes + public signals in the contract's format).
import { createRequire } from 'module';
import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { makePoseidon2, buildTransferDyn, akOf, cmOf } from '../web/veil-browser.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SNK = 'C:/Users/USER/AppData/Roaming/npm/node_modules/snarkjs/build/cli.cjs';
const WASM = join(ROOT, 'web', 'transfer.wasm');
const ZKEY = join(ROOT, 'web', 'transfer_final.zkey');

const FR = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
const H = makePoseidon2(JSON.parse(readFileSync(join(ROOT, 'web', 'params.json')))).hash;
const toHex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const b32 = (x) => BigInt(x).toString(16).padStart(64, '0');
const beHex = (dec, w) => BigInt(dec).toString(16).padStart(w * 2, '0');
const g1 = (p) => beHex(p[0], 48) + beHex(p[1], 48);
const g2 = (p) => beHex(p[0][1], 48) + beHex(p[0][0], 48) + beHex(p[1][1], 48) + beHex(p[1][0], 48);

const ASK = 11n, AK = akOf(H, ASK);
// 4 input notes at indices 0..3
const notes = [
  { amount: 100n, blinding: 501n, label: 0n, index: 0 },
  { amount: 50n, blinding: 502n, label: 0n, index: 1 },
  { amount: 200n, blinding: 503n, label: 0n, index: 2 },
  { amount: 100n, blinding: 504n, label: 0n, index: 3 },
];
const leaves = {};
for (const n of notes) leaves[n.index] = cmOf(H, n.amount, AK, n.blinding, n.label);

function mkTransfer(inIdxs, outs, extDataHex, tag) {
  const ins = inIdxs.map((i) => ({ ask: ASK, amount: notes[i].amount, blinding: notes[i].blinding, label: notes[i].label, index: i }));
  const extHash = BigInt('0x' + toHex(keccak_256(unhex(extDataHex)))) % FR;
  const { input } = buildTransferDyn(H, leaves, ins, outs, 0n, extHash);
  writeFileSync(join(HERE, `_b_in_${tag}.json`), JSON.stringify(input));
  execSync(`node "${SNK}" groth16 fullprove "${join(HERE, `_b_in_${tag}.json`)}" "${WASM}" "${ZKEY}" "${join(HERE, `_b_p_${tag}.json`)}" "${join(HERE, `_b_pub_${tag}.json`)}"`, { stdio: 'pipe' });
  const proof = JSON.parse(readFileSync(join(HERE, `_b_p_${tag}.json`)));
  const pub = JSON.parse(readFileSync(join(HERE, `_b_pub_${tag}.json`))); // [nf0,nf1,out0,out1,root,pubAmt,extHash]
  return { proofA: g1(proof.pi_a), proofB: g2(proof.pi_b), proofC: g1(proof.pi_c),
    root: b32(pub[4]), publicAmount: '0', extData: extDataHex,
    nf0: b32(pub[0]), nf1: b32(pub[1]), out0: b32(pub[2]), out1: b32(pub[3]) };
}

const t1 = mkTransfer([0, 1], [{ amount: 120n, ak: akOf(H, 22n), blinding: 601n, label: 0n }, { amount: 30n, ak: AK, blinding: 602n, label: 0n }], 'aa'.repeat(20), '1');
const t2 = mkTransfer([2, 3], [{ amount: 250n, ak: akOf(H, 33n), blinding: 603n, label: 0n }, { amount: 50n, ak: AK, blinding: 604n, label: 0n }], 'bb'.repeat(20), '2');

const vk = JSON.parse(readFileSync(join(ROOT, 'circuits', 'build', 'conv', 'args.json')));
const out = {
  vk: { alpha: vk.vk_alpha, beta: vk.vk_beta, gamma: vk.vk_gamma, delta: vk.vk_delta, ic: vk.vk_ic },
  akHex: b32(AK),
  notes: notes.map((n) => ({ amount: n.amount.toString(), blindingHex: b32(n.blinding), labelHex: b32(n.label) })),
  root: t1.root,
  transfers: [t1, t2],
};
writeFileSync(join(HERE, 'batch_args.json'), JSON.stringify(out, null, 2));
console.log('roots equal (both proofs vs 4-leaf tree):', t1.root === t2.root);
console.log('t1 nf0', t1.nf0.slice(0, 12), 't2 nf0', t2.nf0.slice(0, 12), '(distinct:', t1.nf0 !== t2.nf0, ')');
console.log('wrote batch_args.json — root', t1.root.slice(0, 16), '… 4 notes, 2 transfers');
