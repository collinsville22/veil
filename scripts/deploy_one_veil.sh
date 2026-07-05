#!/bin/bash
ST=/root/.local/bin/stellar
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
echo "=== deploy Veil ShieldPool to mainnet (source veil-mainnet) ==="
"$ST" contract deploy --wasm "$WASM" --source veil-mainnet --network mnet
