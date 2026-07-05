// Veil receive layer: read the contract's `note` events and trial-decrypt each
// ciphertext to discover notes addressed to me. Demonstrates RECEIVE end-to-end.
//   usage: node sync.js <contractId> [rpcUrl]
const sdk = require('@stellar/stellar-sdk');
const { deriveKeys, decryptNote } = require('./crypto');
const enc = require('./enc_values.json');

const rpcNS = sdk.rpc || sdk.SorobanRpc; // name changed across sdk versions
const scValToNative = sdk.scValToNative;

async function main() {
  const CID = process.argv[2];
  const RPC = process.argv[3] || 'https://soroban-testnet.stellar.org';
  if (!CID) { console.error('usage: node sync.js <contractId> [rpcUrl]'); process.exit(1); }

  const bob = deriveKeys(enc.bobSeed);
  const alice = deriveKeys(enc.aliceSeed);
  const server = new rpcNS.Server(RPC, { allowHttp: RPC.startsWith('http://') });

  // Learn the valid retention range by probing with a too-old start, then scan
  // a safe recent margin (our events are all in the last ~150 ledgers).
  const filters = [{ type: 'contract', contractIds: [CID] }];
  let start;
  try {
    await server.getEvents({ startLedger: 1, filters, limit: 1 });
    const latest = await server.getLatestLedger();
    start = Math.max(1, latest.sequence - 2000);
  } catch (e) {
    const m = /ledger range:\s*(\d+)\s*-\s*(\d+)/.exec(e.message || '');
    if (m) start = parseInt(m[2], 10) - 2000; else throw e;
  }

  const found = { bob: [], alice: [] };
  let cursor = undefined;
  for (let page = 0; page < 20; page++) {
    const req = cursor
      ? { cursor, limit: 200 }
      : { startLedger: start, filters, limit: 200 };
    const res = await server.getEvents(req);
    for (const ev of res.events || []) {
      const topic = (ev.topic || []).map(scValToNative);
      if (topic[0] !== 'note') continue;
      const index = topic[1];
      const val = scValToNative(ev.value); // [Buffer cm, Buffer enc]
      const encHex = Buffer.from(val[1]).toString('hex');
      const nb = decryptNote(encHex, bob.encSk);
      if (nb) found.bob.push({ index, amount: nb.amount.toString(), blinding: nb.blinding.toString() });
      const na = decryptNote(encHex, alice.encSk);
      if (na) found.alice.push({ index, amount: na.amount.toString() });
    }
    cursor = res.cursor;
    if (!cursor || (res.events || []).length === 0) break;
  }

  console.log('=== Veil receive scan ===');
  console.log('Bob   discovered:', JSON.stringify(found.bob));
  console.log('Alice discovered:', JSON.stringify(found.alice));
  const bobGot120 = found.bob.some((n) => n.amount === '120');
  console.log(bobGot120 ? 'RECEIVE OK — Bob found his shielded 120 payment on-chain' : 'FAIL — Bob did not find his note');
  process.exit(bobGot120 ? 0 : 1);
}
main().catch((e) => { console.error('error:', e.message); process.exit(2); });
