// Deploy the HARDENED shield_pool wasm to TWO new mainnet vaults (XLM + USDC):
// deploy -> init(admin, token) [confirmed] -> set_vk(VK) [AlreadyInit-tolerant]. Reuses the
// existing ceremony VK (circuit unchanged). Writes the new CIDs to /root/veil/mainnet_vaults.txt.
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const HERE = dirname(fileURLToPath(import.meta.url));
const a = JSON.parse(readFileSync(join(HERE, 'batch_args.json')));
const ic = JSON.stringify(a.vk.ic);
const NATIVE = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const USDC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';

const sh = `#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network mnet"; SRC="--source veil-mainnet"; FEE="--fee 3000000"  # 0.3 XLM inclusion bid to clear surge (resource fee added on top; you pay market, not the bid)
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
ADMIN=$($ST keys address veil-mainnet)
echo "admin=$ADMIN  wasm=$(ls -la $WASM | awk '{print $5}')B"

deploy_vault() { # $1=label $2=token
  local LBL=$1 TOKEN=$2 CID="" C
  echo "=== [$LBL] deploy (token $TOKEN) ==="
  for attempt in 1 2 3 4; do
    C=$($ST contract deploy --wasm $WASM $SRC $NET $FEE 2>/root/dep.txt | tr -d "[:space:]")
    if [ -n "$C" ]; then CID=$C; echo "  CID=$CID"; break; fi
    echo "  deploy retry $attempt:"; tail -1 /root/dep.txt; sleep 5
  done
  [ -z "$CID" ] && { echo "[$LBL] DEPLOY FAILED"; return 1; }
  echo "=== [$LBL] init (confirm via root) ==="
  local IOK=false
  for i in 1 2 3 4 5 6 7 8; do
    $ST contract invoke --id $CID $SRC $NET $FEE --send=yes -- init --admin $ADMIN --token $TOKEN >/dev/null 2>/root/ini.txt
    sleep 3
    if $ST contract invoke --id $CID $SRC $NET --send=no -- root >/dev/null 2>&1; then IOK=true; echo "  init confirmed"; break; fi
    echo "  init not confirmed (try $i)"; sleep 3
  done
  [ "$IOK" = false ] && { echo "[$LBL] INIT FAILED"; tail -2 /root/ini.txt; return 1; }
  echo "=== [$LBL] set_vk ==="
  local VOK=false
  for i in 1 2 3 4 5 6; do
    if $ST contract invoke --id $CID $SRC $NET $FEE --send=yes -- set_vk \\
        --alpha ${a.vk.alpha} --beta ${a.vk.beta} --gamma ${a.vk.gamma} --delta ${a.vk.delta} \\
        --ic '${ic}' >/dev/null 2>/root/vke.txt; then VOK=true; echo "  set_vk ok"; break; fi
    if grep -q "#1)" /root/vke.txt 2>/dev/null; then VOK=true; echo "  set_vk already set (ok)"; break; fi
    echo "  set_vk retry $i:"; grep -oE "Error\\([^)]*\\)" /root/vke.txt | head -1; sleep 4
  done
  [ "$VOK" = false ] && { echo "[$LBL] SET_VK FAILED"; tail -2 /root/vke.txt; return 1; }
  echo "[$LBL] LIVE: $CID"
  echo "$LBL=$CID" >> /root/veil/mainnet_vaults.txt
}

rm -f /root/veil/mainnet_vaults.txt
deploy_vault XLM ${NATIVE} || exit 1
deploy_vault USDC ${USDC} || exit 1
echo ""; echo "=== NEW HARDENED MAINNET VAULTS ==="; cat /root/veil/mainnet_vaults.txt
`;
writeFileSync(join(HERE, '..', 'run_mainnet_deploy.sh'), sh);
console.log('wrote run_mainnet_deploy.sh');
