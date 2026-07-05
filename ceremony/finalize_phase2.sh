#!/bin/bash
# Run AFTER the user's phase-2 contribution (transfer_p2_0002.zkey exists).
# Applies a public drand beacon -> final proving key -> verifies -> exports VK.
set -e
cd /c/Users/USER/veil-shielded-wallet/ceremony
export NODE_OPTIONS=--max-old-space-size=8192

echo "=== fetch public drand beacon ==="
curl -s https://api.drand.sh/public/latest -o drand2.json
RAND=$(node -e 'console.log(require("./drand2.json").randomness)')
ROUND=$(node -e 'console.log(require("./drand2.json").round)')
echo "phase-2 beacon: drand round $ROUND  randomness $RAND"

echo "=== phase-2 beacon finalize ==="
snarkjs zkey beacon transfer_p2_0002.zkey transfer_p2_beacon.zkey "$RAND" 10 --name="phase2-beacon-drand-$ROUND" -v 2>&1 | tail -2
cp transfer_p2_beacon.zkey transfer_final.zkey

echo "=== verify final key against the published circuit ==="
snarkjs zkey verify ../circuits/build/transfer.r1cs pot14_final.ptau transfer_final.zkey 2>&1 | tail -3

echo "=== export the VERIFYING KEY ==="
snarkjs zkey export verificationkey transfer_final.zkey transfer_vk.json 2>&1 | tail -1

echo "phase2-beacon=drand round $ROUND randomness $RAND" >> beacon_record.txt
echo "=== CEREMONY COMPLETE — secured key: transfer_final.zkey ; VK: transfer_vk.json ==="
ls -la transfer_final.zkey transfer_vk.json
