// M2 negative suite + clean prove timing.
// Negatives: tamper the valid witness inputs; `wtns check` (or witness calc) MUST fail.
// Timing: time ONLY snarkjs.groth16.prove (excludes node startup / zkey load).

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const snarkjs = require('C:/Users/USER/AppData/Roaming/npm/node_modules/snarkjs');
const { hash } = require('./poseidon2');

const BUILD = path.join(__dirname, '..', 'circuits', 'build');
const WASM = path.join(BUILD, 'transfer_js', 'transfer.wasm');
const R1CS = path.join(BUILD, 'transfer.r1cs');
const ZKEY = path.join(BUILD, 'transfer_final.zkey');

const TAG_PK = 1n, TAG_CM = 2n, TAG_NK = 7n;
const DEPTH = 20, ZERO = 0n;
const ak = (a) => hash([TAG_PK, a]);
const commitment = (amt, akv, b, l) => hash([TAG_CM, amt, akv, b, l]);
const node = (l, rr) => hash([l, rr]);
const zeros = [ZERO];
for (let i = 1; i <= DEPTH; i++) zeros[i] = node(zeros[i - 1], zeros[i - 1]);
function nodeAt(f, lvl, idx) {
  const span = 2 ** lvl, s = idx * span, e = s + span;
  if (!Object.keys(f).some((k) => +k >= s && +k < e)) return zeros[lvl];
  if (lvl === 0) return f[idx];
  return node(nodeAt(f, lvl - 1, 2 * idx), nodeAt(f, lvl - 1, 2 * idx + 1));
}
function authPath(f, p) {
  const el = [], ix = []; let idx = p;
  for (let l = 0; l < DEPTH; l++) { el.push(nodeAt(f, l, idx ^ 1).toString()); ix.push((idx & 1).toString()); idx >>= 1; }
  return { el, ix };
}
function baseInput() {
  const in0 = { ask: 11n, amount: 100n, blinding: 501n, label: 0n };
  const in1 = { ask: 11n, amount: 50n, blinding: 502n, label: 0n };
  const cm0 = commitment(in0.amount, ak(in0.ask), in0.blinding, in0.label);
  const cm1 = commitment(in1.amount, ak(in1.ask), in1.blinding, in1.label);
  const f = { 0: cm0, 1: cm1 };
  const root = nodeAt(f, DEPTH, 0);
  const p0 = authPath(f, 0), p1 = authPath(f, 1);
  return {
    root: root.toString(), publicAmount: '0', extDataHash: '123456789',
    inAsk: ['11', '11'], inAmount: ['100', '50'], inBlinding: ['501', '502'], inLabel: ['0', '0'],
    inPathElements: [p0.el, p1.el], inPathIndex: [p0.ix, p1.ix],
    outAmount: ['120', '30'], outAk: [ak(22n).toString(), ak(11n).toString()],
    outBlinding: ['601', '602'], outLabel: ['0', '0'],
  };
}

async function tryWitnessAndCheck(name, input) {
  const inPath = path.join(__dirname, `neg_${name}.json`);
  const wtPath = path.join(BUILD, `neg_${name}.wtns`);
  fs.writeFileSync(inPath, JSON.stringify(input));
  try {
    await snarkjs.wtns.calculate(input, WASM, wtPath);
  } catch (e) {
    return { name, rejected: true, where: 'witness-calc', msg: String(e.message || e).split('\n')[0] };
  }
  try {
    await snarkjs.wtns.check(R1CS, wtPath);
    return { name, rejected: false }; // BAD: tampered witness passed
  } catch (e) {
    return { name, rejected: true, where: 'wtns-check', msg: String(e.message || e).split('\n')[0] };
  }
}

(async () => {
  console.log('=== NEGATIVE SUITE (each tampered case MUST be rejected) ===');
  const results = [];

  // 1. conservation violation: inflate an output (sumOut 160 != sumIn 150)
  let c = baseInput(); c.outAmount = ['130', '30'];
  results.push(await tryWitnessAndCheck('conservation', c));

  // 2. membership: corrupt a sibling on input 0's path
  let m = baseInput(); m.inPathElements[0][5] = '999999999';
  results.push(await tryWitnessAndCheck('membership', m));

  // 3. double-spend same note (identical leafIndex 0 => nf0==nf1 => 1/0)
  let d = baseInput();
  d.inAmount = ['100', '100']; d.inBlinding = ['501', '501'];
  d.inPathElements[1] = d.inPathElements[0]; d.inPathIndex[1] = d.inPathIndex[0];
  d.outAmount = ['100', '100'];
  results.push(await tryWitnessAndCheck('double_spend_eq_nf', d));

  // 4. forged ownership: spend a note you don't own (wrong ask for the committed ak)
  // build tree with a note owned by ask=99 but try to spend with ask=11
  let o = baseInput();
  o.inAsk = ['12', '11']; // ask 12 doesn't open cm0 (which was built with ask 11)
  results.push(await tryWitnessAndCheck('forged_ownership', o));

  let allRejected = true;
  for (const r of results) {
    allRejected = allRejected && r.rejected;
    console.log(`  ${r.rejected ? 'REJECTED ✓' : 'ACCEPTED ✗ (BUG!)'}  ${r.name}` +
      (r.rejected ? `  [${r.where}] ${r.msg || ''}` : ''));
  }
  console.log(allRejected ? 'NEGATIVE SUITE: ALL REJECTED ✓' : 'NEGATIVE SUITE: A TAMPERED CASE PASSED ✗');

  // === clean prove timing (exclude startup/zkey-load: load once, prove N times) ===
  console.log('\n=== CLEAN PROVE TIMING (algorithmic, zkey preloaded) ===');
  const wc = baseInput();
  const wtMain = path.join(BUILD, 'transfer.wtns');
  await snarkjs.wtns.calculate(wc, WASM, wtMain);
  const zkey = fs.readFileSync(ZKEY);
  const times = [];
  for (let i = 0; i < 5; i++) {
    const t0 = process.hrtime.bigint();
    await snarkjs.groth16.prove(new Uint8Array(zkey), fs.readFileSync(wtMain));
    const t1 = process.hrtime.bigint();
    times.push(Number(t1 - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  console.log('  prove ms (5 runs): ' + times.map((x) => x.toFixed(0)).join(', '));
  console.log('  median prove ms: ' + times[2].toFixed(0));
})();
