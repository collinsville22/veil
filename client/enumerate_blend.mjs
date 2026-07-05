// Enumerate Blend mainnet pools + their assets, live. Pools = seed (known) + factory `deploy` events (getEvents,
// limited by RPC retention). For each pool: get_reserve_list -> SAC ids -> SAC.name() -> asset code:issuer.
import { readFileSync } from 'fs';
const code = readFileSync(new URL('../web/vendor/stellar-sdk.min.js', import.meta.url), 'utf8');
const g = {}, mod = { exports: {} };
new Function('module', 'exports', 'window', 'self', 'globalThis', 'global', code)(mod, mod.exports, g, g, g, g);
const SDK = g.StellarSdk || (mod.exports && mod.exports.Contract ? mod.exports : g);
const RPC = 'https://mainnet.sorobanrpc.com', NET = SDK.Networks.PUBLIC;
const DUMMY = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB';
const FACTORIES = ['CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU', 'CCZD6ESMOGMPWH2KRO4O7RGTAPGTUPFWFQBELQSS7ZUK63V3TZWETGAG'];
const SEED = { // known named pools (blend-utils mainnet)
  'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD': 'Fixed V2',
  'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS': 'YieldBlox V2',
  'CDVQVKOY2YSXS2IC7KN6MNASSHPAO7UN2UR2ON4OI2SKMFJNVAMDX6DP': 'Fixed V1',
  'CBP7NO6F7FRDHSOFQBT2L2UWYIZ2PU76JKVRYAQTG3KZSQLYAOKIF2WB': 'YieldBlox V1',
};
async function rc(method, params) { const r = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return (await r.json()); }
async function read(contract, method, ...args) {
  const c = new SDK.Contract(contract);
  const tx = new SDK.TransactionBuilder(new SDK.Account(DUMMY, '0'), { fee: '100', networkPassphrase: NET }).addOperation(c.call(method, ...args)).setTimeout(30).build();
  const s = (await rc('simulateTransaction', { transaction: tx.toXDR() })).result;
  if (!s || s.error || !s.results) throw new Error((s && s.error) ? String(s.error).slice(0, 60) : 'no result');
  return SDK.scValToNative(SDK.xdr.ScVal.fromXDR(s.results[0].xdr, 'base64'));
}
const nameCache = new Map();
async function sacName(sac) { if (nameCache.has(sac)) return nameCache.get(sac); let n = sac.slice(0, 6) + '…'; try { n = String(await read(sac, 'name')); } catch (e) {} nameCache.set(sac, n); return n; }

(async () => {
  const pools = new Map(Object.entries(SEED));
  // factory enumeration via getEvents (retention-limited -> recent pools only)
  const latest = (await rc('getLatestLedger', {})).result.sequence;
  console.log('latest ledger', latest, '— scanning factory deploy events (RPC retention-limited)…');
  for (const factory of FACTORIES) {
    for (const back of [17280, 120000, 500000]) { // ~1d, ~7d, ~30d windows (RPC clamps if beyond retention)
      try {
        let cursor = null, pages = 0, got = 0;
        do {
          const params = cursor ? { filters: [{ type: 'contract', contractIds: [factory] }], pagination: { cursor, limit: 200 } } : { startLedger: Math.max(1, latest - back), filters: [{ type: 'contract', contractIds: [factory] }], pagination: { limit: 200 } };
          const res = await rc('getEvents', params); const r = res.result;
          if (!r) { if (res.error) { /* retention/range error */ } break; }
          for (const ev of (r.events || [])) for (const xv of [...(ev.topic || []), ev.value].filter(Boolean)) { try { const sname = String(SDK.scValToNative(SDK.xdr.ScVal.fromXDR(xv, 'base64'))); if (/^C[A-Z2-7]{55}$/.test(sname) && !FACTORIES.includes(sname) && !pools.has(sname)) { pools.set(sname, 'discovered'); got++; } } catch (e) {} }
          cursor = (r.cursor && (r.events || []).length) ? r.cursor : null; pages++;
        } while (cursor && pages < 8);
        break; // this window worked; don't try wider
      } catch (e) {}
    }
  }
  console.log('\ncandidate pools:', pools.size, '\n');
  const allAssets = new Set(); let live = 0;
  for (const [id, label] of pools) {
    try {
      const reserves = (await read(id, 'get_reserve_list')).map(String);
      const names = []; for (const sac of reserves) { const nm = await sacName(sac); names.push(nm); allAssets.add(nm.split(':')[0]); }
      console.log(`✓ ${label.padEnd(13)} ${id.slice(0, 8)}…  (${reserves.length}) ${names.join(', ')}`);
      live++;
    } catch (e) { console.log(`✗ ${label.padEnd(13)} ${id.slice(0, 8)}…  unreadable (${e.message})`); }
  }
  console.log('\nLIVE/readable pools:', live, '| distinct asset codes across them:', [...allAssets].sort().join(', '));
})().catch((e) => console.log('ERR', e.message));
