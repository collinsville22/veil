// Emit a testnet deploy + live-transact bash script from the real proof args.
const fs = require('fs');
const path = require('path');

const args = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'circuits', 'build', 'conv', 'args.json')));
const extData = fs.readFileSync(path.join(__dirname, 'extdata.hex'), 'utf8').trim();
const ak11 = '65620c64739750a7a32457809cc6959f4e9d399d864166a05aa5d43162504712';
const p = args.pub_signals; // [nf0,nf1,out0,out1,root,publicAmount,extDataHash]
const h64 = (n) => BigInt(n).toString(16).padStart(64, '0');
const ic = JSON.stringify(args.vk_ic);
const E = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'client', 'enc_values.json'))).enc;
const ADMIN = process.argv[2]; // admin/source address
const RESUME_CID = process.argv[3] || ''; // optional existing contract to resume
const NETWORK = process.argv[4] || 'testnet';
const SOURCE = process.argv[5] || 'veil';
const TOKEN = process.argv[6] || 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const FEE = process.argv[7] || '60000000';
const STOP = process.argv[8] || 'all'; // 'deposits' to skip the transact (leaves notes unspent)
if (!ADMIN) { console.error('usage: node gen_deploy.js <admin> [resumeCID] [network] [source] [token] [fee] [stop]'); process.exit(1); }

const deployBlock = RESUME_CID
  ? `CID=${RESUME_CID}
echo "RESUME CONTRACT=$CID"`
  : `echo "=== deploy ==="
CID=$($ST contract deploy --wasm $WASM $SRC $NET 2>/root/veil/deploy_err.txt)
echo "CONTRACT=$CID"; tail -3 /root/veil/deploy_err.txt
if [ -z "$CID" ]; then echo "DEPLOY FAILED — aborting"; exit 1; fi
echo "$CID" > /root/veil/contract_id.txt
echo "=== init ==="
retry $ST contract invoke --id $CID $SRC $NET -- init --admin $ADMIN --token $TOKEN`;

const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network ${NETWORK}"
SRC="--source ${SOURCE}"
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
TOKEN=${TOKEN}
ADMIN=${ADMIN}

# retry an invoke up to 4 times on transient submission timeouts
retry() {
  local n=0
  until [ $n -ge 4 ]; do
    "$@" && return 0
    n=$((n+1)); echo "  (retry $n after transient failure)"; sleep 3
  done
  echo "  FAILED after retries: $@"; return 1
}

${deployBlock}

echo "=== set_vk ==="
retry $ST contract invoke --id $CID $SRC $NET -- set_vk \\
  --alpha ${args.vk_alpha} \\
  --beta ${args.vk_beta} \\
  --gamma ${args.vk_gamma} \\
  --delta ${args.vk_delta} \\
  --ic '${ic}'

echo "=== deposit note 0 (amount 100) ==="
retry $ST contract invoke --id $CID $SRC $NET -- deposit \\
  --from $ADMIN --amount 100 --ak ${ak11} --blinding ${h64(501)} --label ${h64(0)} --enc ${E.dep0}

echo "=== deposit note 1 (amount 50) ==="
retry $ST contract invoke --id $CID $SRC $NET -- deposit \\
  --from $ADMIN --amount 50 --ak ${ak11} --blinding ${h64(502)} --label ${h64(0)} --enc ${E.dep1}

echo "=== root (expect ${p[4]}) ==="
$ST contract invoke --id $CID $SRC $NET -- root

${STOP === 'deposits' ? `echo "=== STOPPED after deposits — notes unspent, CID in /root/veil/contract_id.txt ==="` : `echo "=== TRANSACT (real proof verifies on-chain) ==="
retry $ST contract invoke --id $CID $SRC $NET --fee ${FEE} -- transact \\
  --proof-a ${args.proof_a} \\
  --proof-b ${args.proof_b} \\
  --proof-c ${args.proof_c} \\
  --root ${p[4]} \\
  --public-amount 0 \\
  --ext-data ${extData} \\
  --nf0 ${p[0]} \\
  --nf1 ${p[1]} \\
  --out0 ${p[2]} \\
  --out1 ${p[3]} \\
  --recipient $ADMIN \\
  --enc0 ${E.out0} \\
  --enc1 ${E.out1}

echo "=== nullifier_used nf0 (expect true) ==="
$ST contract invoke --id $CID $SRC $NET -- nullifier_used --nf ${p[0]}
echo "=== DONE — live testnet transact complete ==="`}
`;

fs.writeFileSync(path.join(__dirname, '..', 'deploy_testnet.sh'), sh);
console.log('wrote deploy_testnet.sh  (admin=' + ADMIN + ')');
