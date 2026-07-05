#!/bin/bash
ST=/root/.local/bin/stellar
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
"$ST" contract upload --wasm "$WASM" --source veil-mainnet --network mnet --build-only > /root/veil/upload_tx.xdr 2>/root/veil/upload_err.txt
echo "build-only exit=$?"
echo "--- stderr ---"; tail -4 /root/veil/upload_err.txt
echo "--- decode fee fields ---"
"$ST" xdr decode --type TransactionEnvelope --output json < /root/veil/upload_tx.xdr 2>/dev/null \
  | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const tx=j.tx?.tx||j.tx||j;const fee=tx.fee;let rf=null;try{rf=tx.ext.v1.resource_fee;}catch(e){}console.log("inclusion+total fee field (stroops):",fee,"=",fee/1e7,"XLM");if(rf)console.log("resource_fee:",rf);console.log(JSON.stringify(tx.ext).slice(0,300));}catch(e){console.log("parse err",e.message)}})'
