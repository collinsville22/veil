#!/bin/bash
ST=/root/.local/bin/stellar
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
"$ST" contract upload --wasm "$WASM" --source veil-mainnet --network mnet --vv 2>&1 | grep -iE "resource|minResourceFee|fee|cost|instructions|rent|InsufficientBalance" | head -25
