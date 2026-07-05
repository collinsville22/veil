#!/bin/bash
# Full ceremony run by the assistant: phase-1 beacon -> prepare phase2 ->
# phase-2 (2 contributions from /dev/urandom, discarded) -> drand beacon ->
# verify -> export VK. Entropy is never persisted.
set -e
cd /c/Users/USER/veil-shielded-wallet/ceremony
export NODE_OPTIONS=--max-old-space-size=8192

echo "=== PHASE 1: public drand beacon ==="
curl -s https://api.drand.sh/public/latest -o drand1.json
RAND1=$(node -e 'console.log(require("./drand1.json").randomness)')
ROUND1=$(node -e 'console.log(require("./drand1.json").round)')
if [ -z "$RAND1" ]; then echo "DRAND FETCH FAILED (phase1)"; exit 9; fi
echo "PHASE1 BEACON: drand round $ROUND1 = $RAND1"
snarkjs powersoftau beacon pot14_0001.ptau pot14_beacon.ptau "$RAND1" 10 --name="phase1-beacon-drand-$ROUND1" -v 2>&1 | tail -2
echo "=== prepare phase2 ==="
snarkjs powersoftau prepare phase2 pot14_beacon.ptau pot14_final.ptau -v 2>&1 | tail -2
echo "=== phase-1 verify ==="
snarkjs powersoftau verify pot14_final.ptau 2>&1 | tail -2

echo "=== PHASE 2: zkey new ==="
snarkjs groth16 setup ../circuits/build/transfer.r1cs pot14_final.ptau transfer_p2_0000.zkey 2>&1 | tail -1
echo "=== phase-2 contribution A ==="
E1=$(head -c 64 /dev/urandom | base64); echo "$E1" | snarkjs zkey contribute transfer_p2_0000.zkey transfer_p2_0001.zkey --name="veil-assistant-p2-a" -v 2>&1 | tail -1; unset E1
echo "=== phase-2 contribution B ==="
E2=$(head -c 64 /dev/urandom | base64); echo "$E2" | snarkjs zkey contribute transfer_p2_0001.zkey transfer_p2_0002.zkey --name="veil-assistant-p2-b" -v 2>&1 | tail -1; unset E2

echo "=== PHASE 2: public drand beacon ==="
curl -s https://api.drand.sh/public/latest -o drand2.json
RAND2=$(node -e 'console.log(require("./drand2.json").randomness)')
ROUND2=$(node -e 'console.log(require("./drand2.json").round)')
if [ -z "$RAND2" ]; then echo "DRAND FETCH FAILED (phase2)"; exit 9; fi
echo "PHASE2 BEACON: drand round $ROUND2 = $RAND2"
snarkjs zkey beacon transfer_p2_0002.zkey transfer_final.zkey "$RAND2" 10 --name="phase2-beacon-drand-$ROUND2" -v 2>&1 | tail -1

echo "=== VERIFY final key against published circuit ==="
snarkjs zkey verify ../circuits/build/transfer.r1cs pot14_final.ptau transfer_final.zkey 2>&1 | tail -3
echo "=== export VK ==="
snarkjs zkey export verificationkey transfer_final.zkey transfer_vk.json 2>&1 | tail -1

echo "PHASE1 BEACON: drand round $ROUND1 = $RAND1" > beacon_record.txt
echo "PHASE2 BEACON: drand round $ROUND2 = $RAND2" >> beacon_record.txt
echo "=== CEREMONY COMPLETE ==="
ls -la transfer_final.zkey transfer_vk.json
