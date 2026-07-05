const fs = require('fs'), path = require('path');
const a = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'circuits', 'build', 'uconv', 'args.json')));
const ext = fs.readFileSync(path.join(__dirname, 'unshield_extdata.hex'), 'utf8').trim();
const dep = JSON.parse(fs.readFileSync(path.join(__dirname, 'unshield_deposits.json')));
const p = a.pub_signals;
const ic = JSON.stringify(a.vk_ic);
const h64 = (n) => BigInt(n).toString(16).padStart(64, '0');
const ADMIN = 'GCT4JW5I7N5BDS3VHODHBZ2EQXHIDEQD5RICGYQM5VA4YCFLZ7Q3U7VN';

const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
TOKEN=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
ADMIN=${ADMIN}
retry(){ local n=0; until [ $n -ge 5 ]; do "$@" && return 0; n=$((n+1)); echo "  retry $n"; sleep 3; done; echo "  FAILED: $@"; return 1; }
echo "=== deploy ==="
CID=$($ST contract deploy --wasm $WASM $SRC $NET 2>/root/veil/uerr.txt); echo "CONTRACT=$CID"; tail -2 /root/veil/uerr.txt
if [ -z "$CID" ]; then echo "DEPLOY FAILED"; exit 1; fi
echo "$CID" > /root/veil/ucid.txt
echo "=== init ==="; retry $ST contract invoke --id $CID $SRC $NET -- init --admin $ADMIN --token $TOKEN
echo "=== set_vk ==="; retry $ST contract invoke --id $CID $SRC $NET -- set_vk --alpha ${a.vk_alpha} --beta ${a.vk_beta} --gamma ${a.vk_gamma} --delta ${a.vk_delta} --ic '${ic}'
echo "=== deposit 200 ==="; retry $ST contract invoke --id $CID $SRC $NET -- deposit --from $ADMIN --amount 200 --ak ${dep.ak11} --blinding ${h64(701)} --label ${h64(0)} --enc 00
echo "=== deposit 100 ==="; retry $ST contract invoke --id $CID $SRC $NET -- deposit --from $ADMIN --amount 100 --ak ${dep.ak11} --blinding ${h64(702)} --label ${h64(0)} --enc 00
echo "=== reserve BEFORE unshield (expect 300) ==="; $ST contract invoke --id $CID $SRC $NET -- reserve
echo "=== UNSHIELD: withdraw 50 to a transparent recipient (publicAmount = -50) ==="
retry $ST contract invoke --id $CID $SRC $NET --fee 20000000 -- transact --proof-a ${a.proof_a} --proof-b ${a.proof_b} --proof-c ${a.proof_c} --root ${p[4]} --public-amount -50 --ext-data ${ext} --nf0 ${p[0]} --nf1 ${p[1]} --out0 ${p[2]} --out1 ${p[3]} --recipient $ADMIN --enc0 00 --enc1 00
echo "=== reserve AFTER unshield (expect 250 — 50 left the shielded pool) ==="; $ST contract invoke --id $CID $SRC $NET -- reserve
echo "=== UNSHIELD DONE ==="
`;
fs.writeFileSync(path.join(__dirname, '..', 'deploy_unshield.sh'), sh);
console.log('wrote deploy_unshield.sh');
