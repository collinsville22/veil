#!/bin/bash
# Run AFTER the user's phase-1 contribution (pot14_0002.ptau exists).
# Applies a public drand beacon, prepares phase2, then starts phase-2 with the
# assistant's contribution -> transfer_p2_0001.zkey (ready for the user).
set -e
cd /c/Users/USER/veil-shielded-wallet/ceremony
export NODE_OPTIONS=--max-old-space-size=8192

echo "=== fetch public drand beacon ==="
curl -s https://api.drand.sh/public/latest -o drand1.json
RAND=$(node -e 'console.log(require("./drand1.json").randomness)')
ROUND=$(node -e 'console.log(require("./drand1.json").round)')
echo "phase-1 beacon: drand round $ROUND  randomness $RAND"

echo "=== phase-1 beacon finalize ==="
snarkjs powersoftau beacon pot14_0002.ptau pot14_beacon.ptau "$RAND" 10 --name="phase1-beacon-drand-$ROUND" -v 2>&1 | tail -2
echo "=== prepare phase2 ==="
snarkjs powersoftau prepare phase2 pot14_beacon.ptau pot14_final.ptau -v 2>&1 | tail -2
echo "=== phase-1 verify ==="
snarkjs powersoftau verify pot14_final.ptau 2>&1 | tail -3

echo "=== phase-2: zkey new from transfer.r1cs ==="
snarkjs groth16 setup ../circuits/build/transfer.r1cs pot14_final.ptau transfer_p2_0000.zkey 2>&1 | tail -2
echo "=== assistant phase-2 contribution ==="
ENTROPY=$(head -c 64 /dev/urandom | base64)
echo "$ENTROPY" | snarkjs zkey contribute transfer_p2_0000.zkey transfer_p2_0001.zkey --name="veil-assistant-phase2" -v 2>&1 | tail -2
unset ENTROPY

echo "phase1-beacon=drand round $ROUND randomness $RAND" > beacon_record.txt
echo "=== READY: run user phase-2 contribution on transfer_p2_0001.zkey -> transfer_p2_0002.zkey ==="
ls -la transfer_p2_0001.zkey pot14_final.ptau
