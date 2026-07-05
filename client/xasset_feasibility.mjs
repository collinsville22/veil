// READ-ONLY mainnet feasibility for cross-asset supply. Moves NO funds. For each extra Blend asset:
//  (1) is there a DEX route XLM->asset and USDC->asset (strictSendPaths), and the rate for a sample size?
//  (2) which verified pools hold it (get_reserve_list)?
import { readFileSync } from 'fs';
const code = readFileSync(new URL('../web/vendor/stellar-sdk.min.js', import.meta.url), 'utf8');
const g = {}, mod = { exports: {} };
new Function('module', 'exports', 'window', 'self', 'globalThis', 'global', code)(mod, mod.exports, g, g, g, g);
const SDK = g.StellarSdk || (mod.exports && mod.exports.Contract ? mod.exports : g);
const HORIZON = 'https://horizon.stellar.org', RPC = 'https://mainnet.sorobanrpc.com', NET = SDK.Networks.PUBLIC;
const server = new SDK.Horizon.Server(HORIZON);
const DUMMY = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB';
// the 6 extra YieldBlox-V2 reserve assets (code:issuer) read live earlier, + EURC (also in Fixed V2)
const TARGETS = {
  EURC: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
  AQUA: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
  USDGLO: 'GBBS25EGYQPGEZCGCFBKG4OAGFXU6DSOQBGTHELLJT3HZXZJ34HWS6XV',
  USTRY: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC',
  CETES: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC',
  PYUSD: 'GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5',
};
const USDC_ISS = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const POOLS = { 'Fixed V2': 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD', 'YieldBlox V2': 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS' };
async function rc(method, params) { const r = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return await r.json(); }
async function read(contract, method, ...args) {
  const c = new SDK.Contract(contract);
  const tx = new SDK.TransactionBuilder(new SDK.Account(DUMMY, '0'), { fee: '100', networkPassphrase: NET }).addOperation(c.call(method, ...args)).setTimeout(30).build();
  const s = (await rc('simulateTransaction', { transaction: tx.toXDR() })).result;
  if (!s || s.error || !s.results) throw new Error('read fail');
  return SDK.scValToNative(SDK.xdr.ScVal.fromXDR(s.results[0].xdr, 'base64'));
}
async function route(fromAsset, toCode, toIssuer, amt) {
  try { const r = await server.strictSendPaths(fromAsset, amt, [new SDK.Asset(toCode, toIssuer)]).call();
    const rec = r.records && r.records[0]; if (!rec) return null;
    return { out: rec.destination_amount, hops: (rec.path || []).length };
  } catch (e) { return null; }
}
(async () => {
  // which pools hold each target?
  const holds = {};
  for (const [pn, pid] of Object.entries(POOLS)) {
    try { const names = []; for (const sac of (await read(pid, 'get_reserve_list')).map(String)) { try { names.push(String(await read(sac, 'name')).split(':')[0]); } catch (e) { names.push('?'); } } holds[pn] = names; } catch (e) { holds[pn] = []; }
  }
  console.log('POOL RESERVES:'); for (const [pn, ns] of Object.entries(holds)) console.log('  ' + pn + ': ' + ns.join(', '));
  console.log('\nSWAP ROUTES (read-only Horizon; send 100 XLM and 100 USDC):');
  const XLM = SDK.Asset.native(), USDC = new SDK.Asset('USDC', USDC_ISS);
  for (const [code, iss] of Object.entries(TARGETS)) {
    const fromX = await route(XLM, code, iss, '100');
    const fromU = await route(USDC, code, iss, '100');
    const pools = Object.entries(holds).filter(([, ns]) => ns.includes(code)).map(([pn]) => pn).join(' + ') || 'none';
    console.log(`  ${code.padEnd(7)} XLM→ ${fromX ? (fromX.out + ' (' + fromX.hops + 'hop)').padEnd(26) : 'NO ROUTE'.padEnd(26)} USDC→ ${fromU ? (fromU.out + ' (' + fromU.hops + 'hop)').padEnd(24) : 'NO ROUTE'.padEnd(24)} pools: ${pools}`);
  }
})().catch((e) => console.log('ERR', e.message));
