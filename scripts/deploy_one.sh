#!/bin/bash
ST=/root/.local/bin/stellar
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
echo "=== deploy Veil ShieldPool to mainnet ==="
CID=$("$ST" contract deploy --wasm "$WASM" --source proven-mainnet --network mnet 2>/root/veil/deploy_err.txt)
echo "CID=$CID"
echo "--- stderr (tail) ---"; tail -6 /root/veil/deploy_err.txt
if [ -n "$CID" ]; then echo "$CID" > /root/veil/mainnet_cid.txt; echo "saved CID"; fi
