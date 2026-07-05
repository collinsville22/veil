const fs = require('fs'), path = require('path');
const a = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'circuits', 'build', 'muconv', 'args.json')));
const ext = fs.readFileSync(path.join(__dirname, 'mu_extdata.hex'), 'utf8').trim();
const meta = JSON.parse(fs.readFileSync(path.join(__dirname, 'mu_meta.json')));
const p = a.pub_signals;
const CID = 'CCU3RNBDB3EIVF2NDVTPZ4E2URZYXVMRJ3S7HTBYMMGCM3VGWIQ4SL2G';
const ADMIN = 'GAUXMENEGFQN2HNONRYW7YSQBQW2B627LQHN7UVZJ77DRBX45B3ZOSQB';

// NOTE: CCU3RN is the early contract — OLD ABI (deposit: no enc; transact: no enc0/enc1).
const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network mnet"; SRC="--source veil-mainnet"; CID=${CID}; ADMIN=${ADMIN}
retry(){ local n=0; until [ $n -ge 6 ]; do "$@" && return 0; n=$((n+1)); echo "  retry $n"; sleep 3; done; echo "  FAILED: $@"; return 1; }
echo "=== reserve BEFORE ==="; $ST contract invoke --id $CID $SRC $NET -- reserve
echo "=== deposit 200 (pos 4) ==="; retry $ST contract invoke --id $CID $SRC $NET --fee 8000000 -- deposit --from $ADMIN --amount 200 --ak ${meta.ak11} --blinding ${meta.b801} --label ${meta.zero}
echo "=== deposit 100 (pos 5) ==="; retry $ST contract invoke --id $CID $SRC $NET --fee 8000000 -- deposit --from $ADMIN --amount 100 --ak ${meta.ak11} --blinding ${meta.b802} --label ${meta.zero}
echo "=== root (expect ${meta.root}) ==="; $ST contract invoke --id $CID $SRC $NET -- root
echo "=== UNSHIELD: withdraw 50 via DYNAMIC proof against the reused mainnet contract ==="
retry $ST contract invoke --id $CID $SRC $NET --fee 25000000 -- transact --proof-a ${a.proof_a} --proof-b ${a.proof_b} --proof-c ${a.proof_c} --root ${p[4]} --public-amount -50 --ext-data ${ext} --nf0 ${p[0]} --nf1 ${p[1]} --out0 ${p[2]} --out1 ${p[3]} --recipient $ADMIN
echo "=== reserve AFTER (expect 50 less) ==="; $ST contract invoke --id $CID $SRC $NET -- reserve
echo "=== MAINNET DYNAMIC UNSHIELD DONE ==="
`;
fs.writeFileSync(path.join(__dirname, '..', 'run_mainnet_unshield.sh'), sh);
console.log('wrote run_mainnet_unshield.sh');
