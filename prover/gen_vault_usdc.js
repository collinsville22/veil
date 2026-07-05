// Emit a USDC-denominated Veil vault deploy (same wasm/circuit/VK, token = mainnet USDC SAC).
// wasm is already uploaded (hash a70ac618…), so this is cheap: deploy + init + set_vk only.
const fs = require('fs'), path = require('path');
const a = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'circuits', 'build', 'conv', 'args.json')));
const ic = JSON.stringify(a.vk_ic);
const ADMIN = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB';
const TOKEN = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'; // mainnet USDC (Circle) SAC
const SALT = 'feedface0000000000000000000000000000000000000000000000feedface00'; // 64 hex, distinct from XLM vault
const HASH = 'a70ac618f8563ffcc830be45906e19ebda5d0a09f1a0c69924e785306c56bfe4'; // already-uploaded wasm

const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network mnet"; SRC="--source veil-mainnet"
TOKEN=${TOKEN}; ADMIN=${ADMIN}; SALT=${SALT}; HASH=${HASH}
retry(){ local n=0; until [ $n -ge 10 ]; do out=$("$@" 2>&1); echo "$out"; echo "$out" | grep -qiE "error|timeout" || return 0; n=$((n+1)); echo "  retry $n…"; sleep 5; done; return 1; }
echo "=== deploy USDC vault (fixed salt, pre-uploaded wasm) ==="
CID=""; n=0
while [ -z "$CID" ] && [ $n -lt 10 ]; do
  CID=$($ST contract deploy --wasm-hash $HASH --salt $SALT $SRC $NET 2>/root/veil/usdc_dep_err.txt | tr -d '[:space:]')
  n=$((n+1)); [ -z "$CID" ] && { echo "  attempt $n failed:"; tail -2 /root/veil/usdc_dep_err.txt; CID=$($ST contract id --wasm-hash $HASH --salt $SALT $SRC $NET 2>/dev/null | tr -d '[:space:]'); [ -n "$CID" ] && $ST contract invoke --id $CID $SRC $NET -- root >/dev/null 2>&1 && { echo "  recovered existing CID"; break; } || CID=""; sleep 5; }
done
echo "USDC_VAULT=$CID"
[ -z "$CID" ] && { echo "DEPLOY FAILED"; exit 1; }
echo "$CID" > /root/veil/usdc_vault_cid.txt
echo "=== init (token = USDC SAC) ==="; retry $ST contract invoke --id $CID $SRC $NET -- init --admin $ADMIN --token $TOKEN
echo "=== set_vk (secured ceremony key) ==="; retry $ST contract invoke --id $CID $SRC $NET -- set_vk --alpha ${a.vk_alpha} --beta ${a.vk_beta} --gamma ${a.vk_gamma} --delta ${a.vk_delta} --ic '${ic}'
echo "=== USDC VAULT READY: $CID ==="
`;
fs.writeFileSync(path.join(__dirname, '..', 'deploy_vault_usdc.sh'), sh);
console.log('wrote deploy_vault_usdc.sh (token = USDC ' + TOKEN.slice(0, 8) + '…)');
