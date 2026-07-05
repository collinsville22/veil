// Emit the mainnet "shared vault" deploy: upload wasm -> deploy (fixed salt) ->
// init -> set the SECURED ceremony VK. No deposits — users fund via the wallet.
// Fixed salt makes the contract ID deterministic, so a submission timeout is
// recoverable: re-running resolves to the same contract.
const fs = require('fs'), path = require('path');
const a = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'circuits', 'build', 'conv', 'args.json')));
const ic = JSON.stringify(a.vk_ic);
const ADMIN = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB';
const TOKEN = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA'; // mainnet native XLM SAC
const SALT = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'; // 64 hex chars (deterministic id)

const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network mnet"; SRC="--source veil-mainnet"
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
TOKEN=${TOKEN}; ADMIN=${ADMIN}; SALT=${SALT}
# retry a command up to 10x; treat "submission timeout" as transient
retry(){ local n=0; until [ $n -ge 10 ]; do out=$("$@" 2>&1); echo "$out"; echo "$out" | grep -qiE "error|timeout" || return 0; n=$((n+1)); echo "  retry $n…"; sleep 5; done; return 1; }

echo "=== upload wasm ==="
HASH=""; n=0
while [ -z "$HASH" ] && [ $n -lt 10 ]; do
  HASH=$($ST contract upload --wasm $WASM $SRC $NET 2>/root/veil/up_err.txt | tr -d '[:space:]')
  n=$((n+1)); [ -z "$HASH" ] && { echo "  upload attempt $n failed:"; tail -2 /root/veil/up_err.txt; sleep 5; }
done
echo "WASM_HASH=$HASH"
[ -z "$HASH" ] && { echo "UPLOAD FAILED"; exit 1; }

echo "=== deploy (fixed salt) ==="
CID=""; n=0
while [ -z "$CID" ] && [ $n -lt 10 ]; do
  CID=$($ST contract deploy --wasm-hash $HASH --salt $SALT $SRC $NET 2>/root/veil/dep_err.txt | tr -d '[:space:]')
  n=$((n+1))
  if [ -z "$CID" ]; then
    # timeout? the contract may already exist at the deterministic id — try to read it
    echo "  deploy attempt $n failed:"; tail -2 /root/veil/dep_err.txt
    CID=$($ST contract id --wasm-hash $HASH --salt $SALT $SRC $NET 2>/dev/null | tr -d '[:space:]')
    [ -n "$CID" ] && $ST contract invoke --id $CID $SRC $NET -- root >/dev/null 2>&1 && { echo "  recovered existing CID"; break; } || CID=""
    sleep 5
  fi
done
echo "VAULT=$CID"
[ -z "$CID" ] && { echo "DEPLOY FAILED"; exit 1; }
echo "$CID" > /root/veil/vault_cid.txt

echo "=== init ==="; retry $ST contract invoke --id $CID $SRC $NET -- init --admin $ADMIN --token $TOKEN
echo "=== set_vk (secured ceremony key) ==="; retry $ST contract invoke --id $CID $SRC $NET -- set_vk --alpha ${a.vk_alpha} --beta ${a.vk_beta} --gamma ${a.vk_gamma} --delta ${a.vk_delta} --ic '${ic}'
echo "=== VAULT READY: $CID ==="
`;
fs.writeFileSync(path.join(__dirname, '..', 'deploy_vault.sh'), sh);
console.log('wrote deploy_vault.sh');
