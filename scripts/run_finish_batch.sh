#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
CID=CD5GSQA73SXCWRLBIZCSYBVJOMNED65WISDKNHOCWK7CNES4JE5ROOTZ
VEILG=$($ST keys address veil)
get_root() { $ST contract invoke --id $CID $SRC $NET --send=no -- root 2>/dev/null | tr -d '"[:space:]'; }
EXP=0c5682f236232639982fa81a72a503c0187be0c7ece09f31349444430fb6a9c0
echo "=== wait for all RPC nodes to see root $EXP (is_known_root) ==="
for w in 1 2 3 4 5 6 7 8 9 10; do
  K=$($ST contract invoke --id $CID $SRC $NET --send=no -- is_known_root --r $EXP 2>/dev/null)
  echo "  is_known_root=$K"; [ "$K" = "true" ] && break; sleep 5
done
echo "=== BATCHED_TRANSACT (hardened wasm): 2 transfers in ONE tx ==="
OK=false
for i in 1 2 3 4 5 6 7 8; do
  if $ST contract invoke --id $CID $SRC $NET --send=yes -- batched_transact \
      --proof_a '["15105c9b36f7d196bd7708d753739da0cbd4f7665b0148937ac2835602b24634583131a026c53a84b6c51b5245a4a80d05c6a8e4d87503d826e50bbaf65ad4d484a474d3bac378171f3f80fb73a8fe619eff2d0dbb12aa89639e616b4d5b3263","11b948e4739e135b575c39b96652bbe6c153b7199be6e7d340e80b1db3df2caac5346bcac55feed3fb9380bbb2c894f3154c8ce8bed2a7537f8ee13c7f3721049b2eeda1db1d4b6c3150182f14225e85355a686f748bbfa2113c463978159054"]' --proof_b '["160238210d97958be5610a46cac04568a8def71946c1d760f8287e24bb88fe9d1537372780a9325d8cec9462ed7cbc5809f65bee2584fb6c40a9932486e6548b69e73fa4f2c3c778428f9e9703624384785a8a13199edc35f952af60edd17c9f140b6ac5b75925468c9698dc2129fcccd3072f6724c0753ec0180e87a6cf515990807d382d2d871871fb62df33cd8a3100e82278708f4d180650bec6a1ac81a941d9173d6e863a708db880d2904f16a7ae7fb3df5777562cba84604a80fe6c81","15377ec333548e25ed32c71e2a1ad65888e62094621052dacce9d190e12e84a3351b4585e0206ff6e75cc36cf04f75791922549f064dbea14566743a3d871e9c5c264fd958df1fbffc5ef1fb691bbb4c562b47b2e41821460aafa55df777e84f0f9a41f77085805a68e50fda5003b726bf60c32d6f3a8a59b0fcee70bf70d95542042cbe49e1889e8ffbf5aaece62ba112c29a435e0769194f0e6b1f4ffe9d226a93fe98fd5e99ac2261db89835b4f3752064bf9966d8fe1abeb7dd60ce35abe"]' --proof_c '["02e0be9587abb378de2a3df0ba5090a52864a51778dc72803428a63c89bae83e687ae9e2c6f99e1aa27117ce433a86a618311b9b66ae5e58097fd0ac64b6f781263bd33a9474ba036d086519c076f36a01db0f89f36a07b8afd2786c0ac6ef39","0195bc9093147edf23f1b90c710e3011774f73dfd7bdca685418289e6ce634a5a22b804754b4829950a4efd24e6c97ae074fea6ee5f2a1ead403c1f6d1486fb788c54a11552ea14316cc7afe7805f00d70ed7d32e8935bbb4adf7c6f4fc4a6d4"]' \
      --root '["0c5682f236232639982fa81a72a503c0187be0c7ece09f31349444430fb6a9c0","0c5682f236232639982fa81a72a503c0187be0c7ece09f31349444430fb6a9c0"]' --public_amount '["0","0"]' --ext_data '["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]' \
      --nf0 '["64907d1b12e20aa2db668119baff2cceed390e5c49c40eb81a278b5424c09342","0915453a44674842f360572927202be3cb2f67ebb0814c9e2554bbece33e8e56"]' --nf1 '["3bea8ecea8b89d0f9511e552eb17a223b4e664ead18415a78d15813b4fd3f0d7","53369461a27990b7843152839d031d06ec188d5d30a8f00c945d9fe37fdf7c63"]' --out0 '["0878cff41204b9b7e822d34d305c7d03b07d46babcaaeb6007440ac3c19554e8","3c04747b90e6310f448501f8a9baf8228e5eb2f98afafd5197abe0c515a0638a"]' --out1 '["0bb66163f91ca7cbed697c1d17c0d99a785c707d689f61e56e3a0fb56808af59","4de56d67b7bd046174b711a9a9a2e7d4fa597520134b6a700906b319882d3064"]' \
      --recipient "[\"$VEILG\",\"$VEILG\"]" --enc0 '["00","00"]' --enc1 '["00","00"]' 2>/root/veil/bte2.txt; then
    OK=true; break; fi
  echo "  retry $i:"; grep -oE "Error\(Contract, #[0-9]+\)" /root/veil/bte2.txt | head -1; sleep 8
done
[ "$OK" = false ] && { echo "BATCHED_TRANSACT FAILED"; tail -3 /root/veil/bte2.txt; exit 1; }
echo "tx:"; grep -oE "tx/[0-9a-f]{64}" /root/veil/bte2.txt | head -1
echo "=== all 4 nullifiers spent? ==="
for nf in 64907d1b12e20aa2db668119baff2cceed390e5c49c40eb81a278b5424c09342 3bea8ecea8b89d0f9511e552eb17a223b4e664ead18415a78d15813b4fd3f0d7 0915453a44674842f360572927202be3cb2f67ebb0814c9e2554bbece33e8e56 53369461a27990b7843152839d031d06ec188d5d30a8f00c945d9fe37fdf7c63; do
  echo -n "  ${nf:0:10}… "; $ST contract invoke --id $CID $SRC $NET --send=no -- nullifier_used --nf $nf 2>/dev/null
done
echo "=== new root (advanced by 4 output leaves) ==="; get_root; echo
echo "HARDENED BATCHED_TRANSACT TESTNET E2E DONE — CID=$CID"
