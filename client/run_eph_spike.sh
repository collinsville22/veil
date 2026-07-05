#!/bin/bash
# Decisive first-step test: does a native SAC transfer to a FRESH (non-existent) account CREATE it?
# If yes -> "unshield to ephemeral wallet" works with zero contract change. If no -> need pre-create.
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
EPHG=$(cat /root/eph_addr.txt)
VEILG=$($ST keys address veil)
NATIVE=$($ST contract id asset --asset native $NET)
echo "ephG=$EPHG"
echo "veilG=$VEILG"
echo "nativeSAC=$NATIVE"
echo "=== fund veil (testnet) ==="; for f in 1 2 3; do $ST keys fund veil $NET 2>/dev/null && break; sleep 3; done
echo "=== 1. confirm ephG does NOT exist yet ==="
curl -s -o /dev/null -w "  ephG http=%{http_code} (404 = does not exist)\n" "https://horizon-testnet.stellar.org/accounts/$EPHG"
echo "=== 2. native SAC transfer veil -> FRESH ephG (5 XLM) — does it CREATE the account? ==="
$ST contract invoke --id $NATIVE $SRC $NET --send=yes -- transfer --from $VEILG --to $EPHG --amount 50000000 2>&1 | tail -4
sleep 6
echo "=== 3. result: did ephG get created + funded? ==="
curl -s "https://horizon-testnet.stellar.org/accounts/$EPHG" | python3 -c "
import sys,json
try:
  d=json.load(sys.stdin)
  nat=[b['balance'] for b in d['balances'] if b['asset_type']=='native'][0]
  print('  ACCOUNT CREATED via SAC transfer — balance:', nat, 'XLM  => unshield-to-ephemeral WORKS, zero contract change')
except Exception as e:
  print('  NOT created — account still does not exist  => SAC transfer does NOT auto-create; relayer must createAccount first')"
