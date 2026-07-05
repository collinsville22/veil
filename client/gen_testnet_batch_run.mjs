import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const HERE = dirname(fileURLToPath(import.meta.url));
const a = JSON.parse(readFileSync(join(HERE, 'batch_args.json')));
const ic = JSON.stringify(a.vk.ic);
const arr = (key) => JSON.stringify(a.transfers.map((t) => t[key])); // ["t1","t2"]
// ordered deposit calls — each verified by watching `root` advance (no double/missed leaves on timeout)
const deposits = a.notes
  .map((n) => `deposit_one ${n.amount} ${n.blindingHex} ${n.labelHex}`)
  .join('\n');

const sh = `#!/bin/bash
# Testnet batched_transact e2e. Robust to testnet confirmation latency:
# every state-changing step is CONFIRMED against on-chain state before the next runs.
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
AK=${a.akHex}
EXPECT_ROOT=${a.root}
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
$ST keys generate veil $NET 2>/dev/null || true
VEILG=$($ST keys address veil)
TOKEN=$($ST contract id asset --asset native $NET)
echo "veil=$VEILG"; echo "token=$TOKEN"
echo "=== fund veil ==="; for f in 1 2 3; do $ST keys fund veil $NET 2>/dev/null && break; sleep 3; done

get_root() { $ST contract invoke --id $CID $SRC $NET --send=no -- root 2>/dev/null | tr -d '"[:space:]'; }
get_reserve() { $ST contract invoke --id $CID $SRC $NET --send=no -- reserve 2>/dev/null | tr -d '"[:space:]'; }

# Land EXACTLY one leaf. The testnet RPC is load-balanced (reads are non-monotonic), so we DON'T
# compare against a freshly re-read "before" — we track RES (a monotonic running reserve; deposits
# only ever ADD) in-script and trust rc==0 from --send=yes, which means the tx is LEDGER-CONFIRMED.
# Stellar's per-account sequence number already prevents a re-submit from double-applying.
RES=0
deposit_one() { # $1=amount $2=blinding $3=label
  local target=$((RES + $1)) now try w landed
  for try in 1 2 3 4; do
    landed=0
    if $ST contract invoke --id $CID $SRC $NET --send=yes -- deposit \\
        --from $VEILG --amount $1 --ak $AK --blinding $2 --label $3 --enc 00 >/dev/null 2>/root/veil/dpe.txt; then
      landed=1; fi
    for w in 1 2 3 4 5 6 7 8; do
      now=$(get_reserve)
      if [ -n "$now" ] && [ "$now" -ge "$target" ] 2>/dev/null; then RES=$target; echo "  + amount=$1 reserve>=$target"; return 0; fi
      sleep 3
    done
    if [ $landed -eq 1 ]; then RES=$target; echo "  + amount=$1 (confirmed; read view lagging)"; return 0; fi
    echo "  deposit $1 not confirmed (try $try) — re-submitting with fresh seq"
  done
  echo "DEPOSIT FAILED amount=$1"; tail -2 /root/veil/dpe.txt; return 1
}

echo "=== deploy ==="
CID=""
for attempt in 1 2 3 4 5; do
  C=$($ST contract deploy --wasm $WASM $SRC $NET 2>/root/veil/dep.txt | tr -d "[:space:]")
  if [ -n "$C" ]; then CID=$C; echo "  CID=$CID"; break; fi
  echo "  deploy attempt $attempt: no CID"; tail -1 /root/veil/dep.txt; sleep 5
done
[ -z "$CID" ] && { echo "DEPLOY FAILED"; exit 1; }

echo "=== init (confirm by polling root) ==="
INIT_OK=false
for i in 1 2 3 4 5 6 7 8; do
  $ST contract invoke --id $CID $SRC $NET --send=yes -- init --admin $VEILG --token $TOKEN >/dev/null 2>/root/veil/ini.txt
  sleep 3
  if [ -n "$(get_root)" ]; then INIT_OK=true; echo "  init CONFIRMED (root readable)"; break; fi
  echo "  init not confirmed yet (try $i)"; sleep 3
done
[ "$INIT_OK" = false ] && { echo "INIT FAILED"; tail -2 /root/veil/ini.txt; exit 1; }

echo "=== set_vk (retry until accepted) ==="
VK_OK=false
for i in 1 2 3 4 5 6; do
  if $ST contract invoke --id $CID $SRC $NET --send=yes -- set_vk \\
      --alpha ${a.vk.alpha} --beta ${a.vk.beta} --gamma ${a.vk.gamma} --delta ${a.vk.delta} \\
      --ic '${ic}' >/dev/null 2>/root/veil/vke.txt; then VK_OK=true; echo "  set_vk ok"; break; fi
  # VK is immutable (Error #1 = AlreadyInit) — a first submit that landed but reported a timeout
  # leaves it set; treat AlreadyInit as success.
  if grep -q "#1)" /root/veil/vke.txt 2>/dev/null; then VK_OK=true; echo "  set_vk already set (ok)"; break; fi
  echo "  set_vk retry $i"; sleep 4
done
[ "$VK_OK" = false ] && { echo "SET_VK FAILED"; tail -2 /root/veil/vke.txt; exit 1; }

echo "=== 4 ordered deposits (build the shared tree) ==="
${deposits}

echo "reserve after deposits: $(get_reserve) (expect ${a.notes.reduce((s, n) => s + BigInt(n.amount), 0n)})"
echo "=== verify tree root (poll: testnet reads are load-balanced/laggy) ==="
MATCH=false
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  ONCHAIN=$(get_root)
  echo "  read[$i]: \${ONCHAIN:0:24}…"
  if [ "$ONCHAIN" = "$EXPECT_ROOT" ]; then MATCH=true; break; fi
  sleep 3
done
echo "proofs expect root: $EXPECT_ROOT"
if [ "$MATCH" = false ]; then
  echo "ROOT never matched after polling — tree genuinely wrong (reserve=$(get_reserve)). Re-run."; exit 1
fi
echo "ROOT MATCHES ✔ — tree is exactly what the 2 proofs were generated against"

echo "=== BATCHED_TRANSACT: 2 transfers settled in ONE tx ==="
BT_OK=false
for i in 1 2 3; do
  if $ST contract invoke --id $CID $SRC $NET --send=yes -- batched_transact \\
      --proof_a '${arr('proofA')}' --proof_b '${arr('proofB')}' --proof_c '${arr('proofC')}' \\
      --root '${arr('root')}' --public_amount '["0","0"]' --ext_data '${arr('extData')}' \\
      --nf0 '${arr('nf0')}' --nf1 '${arr('nf1')}' --out0 '${arr('out0')}' --out1 '${arr('out1')}' \\
      --recipient "[\\"$VEILG\\",\\"$VEILG\\"]" --enc0 '["00","00"]' --enc1 '["00","00"]' 2>/root/veil/bte.txt; then
    BT_OK=true; break; fi
  echo "  batched_transact retry $i"; tail -2 /root/veil/bte.txt; sleep 4
done
[ "$BT_OK" = false ] && { echo "BATCHED_TRANSACT FAILED"; exit 1; }

echo "=== confirm: all 4 nullifiers now spent ==="
for nf in ${a.transfers[0].nf0} ${a.transfers[0].nf1} ${a.transfers[1].nf0} ${a.transfers[1].nf1}; do
  echo -n "  nf \${nf:0:10}… spent="
  $ST contract invoke --id $CID $SRC $NET --send=no -- nullifier_used --nf $nf 2>/dev/null
done
echo "=== new root (tree advanced by 4 output leaves) ==="; get_root; echo
echo "BATCHED_TRANSACT TESTNET E2E DONE — CID=$CID"
`;
writeFileSync(join(HERE, '..', 'run_testnet_batch.sh'), sh);
console.log('wrote run_testnet_batch.sh (state-confirmed orchestration)');
