// Run ONLY batched_transact against an already-prepared testnet contract (4 leaves, root known),
// retrying with long backoff to outlast testnet load-balanced RPC lag. Arg: target CID.
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const HERE = dirname(fileURLToPath(import.meta.url));
const CID = process.argv[2];
if (!CID) { console.error('usage: node gen_finish_batch.mjs <CID>'); process.exit(1); }
const a = JSON.parse(readFileSync(join(HERE, 'batch_args.json')));
const arr = (key) => JSON.stringify(a.transfers.map((t) => t[key]));

const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
CID=${CID}
VEILG=$($ST keys address veil)
get_root() { $ST contract invoke --id $CID $SRC $NET --send=no -- root 2>/dev/null | tr -d '"[:space:]'; }
EXP=${a.root}
echo "=== wait for all RPC nodes to see root $EXP (is_known_root) ==="
for w in 1 2 3 4 5 6 7 8 9 10; do
  K=$($ST contract invoke --id $CID $SRC $NET --send=no -- is_known_root --r $EXP 2>/dev/null)
  echo "  is_known_root=$K"; [ "$K" = "true" ] && break; sleep 5
done
echo "=== BATCHED_TRANSACT (hardened wasm): 2 transfers in ONE tx ==="
OK=false
for i in 1 2 3 4 5 6 7 8; do
  if $ST contract invoke --id $CID $SRC $NET --send=yes -- batched_transact \\
      --proof_a '${arr('proofA')}' --proof_b '${arr('proofB')}' --proof_c '${arr('proofC')}' \\
      --root '${arr('root')}' --public_amount '["0","0"]' --ext_data '${arr('extData')}' \\
      --nf0 '${arr('nf0')}' --nf1 '${arr('nf1')}' --out0 '${arr('out0')}' --out1 '${arr('out1')}' \\
      --recipient "[\\"$VEILG\\",\\"$VEILG\\"]" --enc0 '["00","00"]' --enc1 '["00","00"]' 2>/root/veil/bte2.txt; then
    OK=true; break; fi
  echo "  retry $i:"; grep -oE "Error\\(Contract, #[0-9]+\\)" /root/veil/bte2.txt | head -1; sleep 8
done
[ "$OK" = false ] && { echo "BATCHED_TRANSACT FAILED"; tail -3 /root/veil/bte2.txt; exit 1; }
echo "tx:"; grep -oE "tx/[0-9a-f]{64}" /root/veil/bte2.txt | head -1
echo "=== all 4 nullifiers spent? ==="
for nf in ${a.transfers[0].nf0} ${a.transfers[0].nf1} ${a.transfers[1].nf0} ${a.transfers[1].nf1}; do
  echo -n "  \${nf:0:10}… "; $ST contract invoke --id $CID $SRC $NET --send=no -- nullifier_used --nf $nf 2>/dev/null
done
echo "=== new root (advanced by 4 output leaves) ==="; get_root; echo
echo "HARDENED BATCHED_TRANSACT TESTNET E2E DONE — CID=$CID"
`;
writeFileSync(join(HERE, '..', 'run_finish_batch.sh'), sh);
console.log('wrote run_finish_batch.sh for', CID);
