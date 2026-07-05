// Read-only verification of the mainnet Blend registry the lending engine targets.
import { readFileSync } from 'fs';
const code = readFileSync(new URL('../web/vendor/stellar-sdk.min.js', import.meta.url), 'utf8');
const g = {}, mod = { exports: {} };
new Function('module', 'exports', 'window', 'self', 'globalThis', 'global', code)(mod, mod.exports, g, g, g, g);
const SDK = g.StellarSdk || (mod.exports && mod.exports.Contract ? mod.exports : g);

const RPC = 'https://mainnet.sorobanrpc.com';
const NET = SDK.Networks.PUBLIC;
const DUMMY = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB'; // any valid G as sim source
const XLM = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';
const FACTORY_V2 = 'CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU';
const POOLS = [
  { id: 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD', name: 'Fixed (V2)' },
  { id: 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS', name: 'YieldBlox (V2)' },
  { id: 'CDVQVKOY2YSXS2IC7KN6MNASSHPAO7UN2UR2ON4OI2SKMFJNVAMDX6DP', name: 'Fixed (V1)' },
  { id: 'CBP7NO6F7FRDHSOFQBT2L2UWYIZ2PU76JKVRYAQTG3KZSQLYAOKIF2WB', name: 'YieldBlox (V1)' },
];
const scAddr = (a) => SDK.Address.fromString(a).toScVal();
async function read(contract, method, ...args) {
  const c = new SDK.Contract(contract);
  const tx = new SDK.TransactionBuilder(new SDK.Account(DUMMY, '0'), { fee: '100', networkPassphrase: NET }).addOperation(c.call(method, ...args)).setTimeout(30).build();
  const res = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: { transaction: tx.toXDR() } }) }).then((x) => x.json());
  const r = res.result; if (!r || r.error || !r.results) throw new Error((r && r.error) ? String(r.error).slice(0, 80) : 'no result');
  return SDK.scValToNative(SDK.xdr.ScVal.fromXDR(r.results[0].xdr, 'base64'));
}
(async () => {
  console.log('VERIFY mainnet Blend registry\n  XLM SAC ', XLM, '\n  USDC SAC', USDC);
  console.log('\n=== factory V2 reachable? ===');
  try { const fee = await read(FACTORY_V2, 'is_pool', scAddr(POOLS[0].id)); console.log('  is_pool(Fixed) =', fee, '(factory responds)'); } catch (e) { console.log('  factory read err:', e.message); }
  for (const p of POOLS) {
    console.log('\n=== ' + p.name + ' ' + p.id.slice(0, 8) + '… ===');
    try {
      const reserves = (await read(p.id, 'get_reserve_list')).map(String);
      console.log('  reserves:', reserves.map((a) => a.slice(0, 5) + '…').join(', '), '(' + reserves.length + ')');
      for (const [sym, sac] of [['XLM', XLM], ['USDC', USDC]]) {
        const idx = reserves.indexOf(sac);
        if (idx < 0) { console.log('  ' + sym + ': not a reserve'); continue; }
        try { const r = await read(p.id, 'get_reserve', scAddr(sac)); const d = r.data || r; console.log('  ' + sym + ': reserve idx ' + idx + ', b_rate ' + ((d.b_rate || d.bRate || '?')).toString()); }
        catch (e) { console.log('  ' + sym + ': idx ' + idx + ' but get_reserve err: ' + e.message); }
      }
    } catch (e) { console.log('  POOL UNREACHABLE / not a pool:', e.message); }
  }
})().catch((e) => { console.log('ERR', e.message); });
