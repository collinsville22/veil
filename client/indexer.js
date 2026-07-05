// Veil note-discovery indexer: durably mirrors the pool's public events so wallets can
// discover notes even after the RPC's ~7-day getEvents retention window expires.
// Stores ONLY public on-chain data (commitment, ciphertext, nullifiers) — it CANNOT decrypt
// anything; wallets still trial-decrypt locally, so privacy is preserved.
//   env: CONTRACT, RPC, PORT, POLL_MS
const http = require('http');
const fs = require('fs');
const path = require('path');
const sdk = require('@stellar/stellar-sdk');

const RPC = process.env.RPC || 'https://mainnet.sorobanrpc.com';
const CONTRACT = process.env.CONTRACT || 'CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2'; // hardened XLM vault (USDC: CONTRACT=CANNERRP… PORT=8793)
const PORT = process.env.PORT || 8792;
const POLL_MS = +(process.env.POLL_MS || 10000);
const DB = path.join(__dirname, `indexer_${CONTRACT.slice(0, 8)}.json`);

const server = new sdk.rpc.Server(RPC, { allowHttp: RPC.startsWith('http://') });
const toHex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

let db = { notes: {}, spent: {}, scannedTo: 0 };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch (e) {}
const save = () => fs.writeFileSync(DB, JSON.stringify(db));

async function poll() {
  try {
    const filters = [{ type: 'contract', contractIds: [CONTRACT] }];
    let floor = 1, latest = 0;
    try { await server.getEvents({ startLedger: 1, filters, limit: 1 }); }
    catch (e) { const m = /ledger range:\s*(\d+)\s*-\s*(\d+)/.exec(e.message || ''); if (m) { floor = +m[1]; latest = +m[2]; } }
    const CHUNK = 8000;
    // re-scan one chunk of overlap for safety; backfill from retention floor on first run.
    let start = db.scannedTo ? Math.max(floor, db.scannedTo - CHUNK) : floor;
    let added = 0;
    for (let s = start, i = 0; s <= latest && i < 200; s += CHUNK, i++) {
      const res = await server.getEvents({ startLedger: s, filters, limit: 200 });
      for (const ev of res.events || []) {
        const topic = (ev.topic || []).map(sdk.scValToNative);
        if (topic[0] === 'note') {
          const idx = topic[1], v = sdk.scValToNative(ev.value);
          const cm = Array.isArray(v) ? v[0] : v;
          const enc = Array.isArray(v) && v[1] ? toHex(v[1]) : '';
          if (db.notes[idx] === undefined) { db.notes[idx] = { cm: toHex(cm), enc }; added++; }
        } else if (topic[0] === 'transact') {
          const v = sdk.scValToNative(ev.value); db.spent[toHex(v[0])] = 1; db.spent[toHex(v[1])] = 1;
        }
      }
    }
    db.scannedTo = latest || db.scannedTo;
    save();
    if (added) console.log(`[indexer] +${added} notes (total ${Object.keys(db.notes).length}), spent ${Object.keys(db.spent).length}, ledger ${latest}`);
  } catch (e) { console.log('[indexer] poll error:', e.message); }
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (req.url.startsWith('/events')) {
    const notes = Object.entries(db.notes).map(([index, n]) => ({ index: +index, cm: n.cm, enc: n.enc }));
    res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
    return res.end(JSON.stringify({ contract: CONTRACT, latestLedger: db.scannedTo, count: notes.length, notes, spent: Object.keys(db.spent) }));
  }
  res.writeHead(404, CORS); res.end('GET /events');
}).listen(PORT, () => console.log(`Veil indexer on :${PORT} (contract ${CONTRACT.slice(0, 8)}…, db ${path.basename(DB)})`));
poll(); setInterval(poll, POLL_MS);
