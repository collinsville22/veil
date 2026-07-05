// Veil dynamic wallet core: sync the live tree from chain, then build a transfer
// witness against the ACTUAL on-chain state (any positions, any prior notes).
// This is what makes one contract reusable forever (a real wallet), and what lets
// us spend on a contract that already has notes in it.
const sdk = require('@stellar/stellar-sdk');
const { hash, r } = require('../prover/poseidon2');
const rpcNS = sdk.rpc || sdk.SorobanRpc;
const scValToNative = sdk.scValToNative;

const TAG_PK = 1n, TAG_CM = 2n, TAG_NF = 3n, TAG_NK = 7n, DEPTH = 20, ZERO = 0n;
const ak = (a) => hash([TAG_PK, a]);
const nk = (a) => hash([TAG_NK, a]);
const commitment = (amt, akv, b, l) => hash([TAG_CM, amt, akv, b, l]);
const nullifier = (nkv, i) => hash([TAG_NF, nkv, BigInt(i)]);
const node = (l, rr) => hash([l, rr]);
const zeros = [ZERO]; for (let i = 1; i <= DEPTH; i++) zeros[i] = node(zeros[i - 1], zeros[i - 1]);

function nodeAt(f, lvl, idx) {
  const sp = 2 ** lvl, s = idx * sp, e = s + sp;
  if (!Object.keys(f).some((k) => +k >= s && +k < e)) return zeros[lvl];
  if (lvl === 0) return f[idx];
  return node(nodeAt(f, lvl - 1, 2 * idx), nodeAt(f, lvl - 1, 2 * idx + 1));
}
function authPath(f, p) { const el = [], ix = []; let idx = p; for (let l = 0; l < DEPTH; l++) { el.push(nodeAt(f, l, idx ^ 1).toString()); ix.push((idx & 1).toString()); idx >>= 1; } return { el, ix }; }
function treeRoot(f) { return nodeAt(f, DEPTH, 0); }

// Read all note commitments (by leaf index) + spent nullifiers from the chain.
async function sync(rpcUrl, CID) {
  const server = new rpcNS.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') });
  const filters = [{ type: 'contract', contractIds: [CID] }];
  // Start from the OLDEST retained ledger and paginate forward, so we find events
  // anywhere in the retention window (not just the last few hours).
  let start = 1;
  try {
    await server.getEvents({ startLedger: 1, filters, limit: 1 });
  } catch (e) { const m = /ledger range:\s*(\d+)\s*-\s*(\d+)/.exec(e.message || ''); if (m) start = parseInt(m[1], 10); }
  const leaves = {}, encs = {}, spent = new Set(); let cursor;
  for (let pg = 0; pg < 40; pg++) {
    const req = cursor ? { cursor, limit: 200 } : { startLedger: start, filters, limit: 200 };
    const res = await server.getEvents(req);
    for (const ev of res.events || []) {
      const topic = (ev.topic || []).map(scValToNative);
      if (topic[0] === 'note') {
        const idx = topic[1]; const val = scValToNative(ev.value);
        // new format: [cm, enc] tuple; old format: cm only
        const cm = Array.isArray(val) ? val[0] : val;
        leaves[idx] = BigInt('0x' + Buffer.from(cm).toString('hex'));
        encs[idx] = Array.isArray(val) && val[1] ? Buffer.from(val[1]).toString('hex') : null;
      } else if (topic[0] === 'transact') {
        const v = scValToNative(ev.value);
        spent.add(Buffer.from(v[0]).toString('hex')); spent.add(Buffer.from(v[1]).toString('hex'));
      }
    }
    cursor = res.cursor; if (!cursor) break;
  }
  const idxs = Object.keys(leaves).map(Number);
  const nextIndex = idxs.length ? Math.max(...idxs) + 1 : 0;
  return { leaves, encs, spent, nextIndex };
}

// Build a transfer witness against the synced `leaves` (bigint commitments by index).
// inputs/outputs: exactly 2 each. dummy inputs have amount=0 (membership auto-skipped).
function buildTransfer(leaves, inputs, outputs, publicAmountField, extDataHash) {
  const f = { ...leaves };
  const rt = treeRoot(f);
  const sBig = (x) => (typeof x === 'bigint' ? x.toString() : x.toString());
  const inAsk = [], inAmount = [], inBlinding = [], inLabel = [], inPathElements = [], inPathIndex = [];
  for (const i of inputs) {
    inAsk.push(sBig(i.ask)); inAmount.push(sBig(i.amount)); inBlinding.push(sBig(i.blinding)); inLabel.push(sBig(i.label));
    const ap = authPath(f, i.index); inPathElements.push(ap.el); inPathIndex.push(ap.ix);
  }
  const outAmount = [], outAk = [], outBlinding = [], outLabel = [];
  for (const o of outputs) { outAmount.push(sBig(o.amount)); outAk.push(sBig(o.ak)); outBlinding.push(sBig(o.blinding)); outLabel.push(sBig(o.label)); }
  const input = {
    root: rt.toString(), publicAmount: publicAmountField.toString(), extDataHash: extDataHash.toString(),
    inAsk, inAmount, inBlinding, inLabel, inPathElements, inPathIndex, outAmount, outAk, outBlinding, outLabel,
  };
  const nf0 = nullifier(nk(BigInt(inputs[0].ask)), inputs[0].index);
  const nf1 = nullifier(nk(BigInt(inputs[1].ask)), inputs[1].index);
  const oc0 = commitment(BigInt(outputs[0].amount), BigInt(outputs[0].ak), BigInt(outputs[0].blinding), BigInt(outputs[0].label));
  const oc1 = commitment(BigInt(outputs[1].amount), BigInt(outputs[1].ak), BigInt(outputs[1].blinding), BigInt(outputs[1].label));
  return { input, root: rt, expected: [nf0, nf1, oc0, oc1, rt, publicAmountField, extDataHash].map((x) => x.toString()) };
}

module.exports = { sync, buildTransfer, treeRoot, authPath, ak, nk, commitment, nullifier, hash, r, zeros, DEPTH };
