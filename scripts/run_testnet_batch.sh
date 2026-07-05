#!/bin/bash
# Testnet batched_transact e2e. Robust to testnet confirmation latency:
# every state-changing step is CONFIRMED against on-chain state before the next runs.
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
AK=65620c64739750a7a32457809cc6959f4e9d399d864166a05aa5d43162504712
EXPECT_ROOT=0c5682f236232639982fa81a72a503c0187be0c7ece09f31349444430fb6a9c0
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
$ST keys generate veil $NET 2>/dev/null || true
VEILG=$($ST keys address veil)
TOKEN=$($ST contract id asset --asset native $NET)
echo "veil=$VEILG"; echo "token=$TOKEN"
echo "=== fund veil ==="; for f in 1 2 3; do $ST keys fund veil $NET 2>/dev/null && break; sleep 3; done

get_root() { $ST contract invoke --id $CID $SRC $NET --send=no -- root 2>/dev/null | tr -d '"[:space:]'; }
get_reserve() { $ST contract invoke --id $CID $SRC $NET --send=no -- reserve 2>/dev/null | tr -d '"[:space:]'; }

# Land EXACTLY one leaf. The testnet RPC is load-balanced (reads are non-monotonic), so we DON'T
# compare against a freshly re-read "before" — we track RES (a monotonic running reserve; deposits
# only ever ADD) in-script and trust rc==0 from --send=yes, which means the tx is LEDGER-CONFIRMED.
# Stellar's per-account sequence number already prevents a re-submit from double-applying.
RES=0
deposit_one() { # $1=amount $2=blinding $3=label
  local target=$((RES + $1)) now try w landed
  for try in 1 2 3 4; do
    landed=0
    if $ST contract invoke --id $CID $SRC $NET --send=yes -- deposit \
        --from $VEILG --amount $1 --ak $AK --blinding $2 --label $3 --enc 00 >/dev/null 2>/root/veil/dpe.txt; then
      landed=1; fi
    for w in 1 2 3 4 5 6 7 8; do
      now=$(get_reserve)
      if [ -n "$now" ] && [ "$now" -ge "$target" ] 2>/dev/null; then RES=$target; echo "  + amount=$1 reserve>=$target"; return 0; fi
      sleep 3
    done
    if [ $landed -eq 1 ]; then RES=$target; echo "  + amount=$1 (confirmed; read view lagging)"; return 0; fi
    echo "  deposit $1 not confirmed (try $try) — re-submitting with fresh seq"
  done
  echo "DEPOSIT FAILED amount=$1"; tail -2 /root/veil/dpe.txt; return 1
}

echo "=== deploy ==="
CID=""
for attempt in 1 2 3 4 5; do
  C=$($ST contract deploy --wasm $WASM $SRC $NET 2>/root/veil/dep.txt | tr -d "[:space:]")
  if [ -n "$C" ]; then CID=$C; echo "  CID=$CID"; break; fi
  echo "  deploy attempt $attempt: no CID"; tail -1 /root/veil/dep.txt; sleep 5
done
[ -z "$CID" ] && { echo "DEPLOY FAILED"; exit 1; }

echo "=== init (confirm by polling root) ==="
INIT_OK=false
for i in 1 2 3 4 5 6 7 8; do
  $ST contract invoke --id $CID $SRC $NET --send=yes -- init --admin $VEILG --token $TOKEN >/dev/null 2>/root/veil/ini.txt
  sleep 3
  if [ -n "$(get_root)" ]; then INIT_OK=true; echo "  init CONFIRMED (root readable)"; break; fi
  echo "  init not confirmed yet (try $i)"; sleep 3
done
[ "$INIT_OK" = false ] && { echo "INIT FAILED"; tail -2 /root/veil/ini.txt; exit 1; }

echo "=== set_vk (retry until accepted) ==="
VK_OK=false
for i in 1 2 3 4 5 6; do
  if $ST contract invoke --id $CID $SRC $NET --send=yes -- set_vk \
      --alpha 1113fe9dcf98fde8503bef7472fa533d610970a35041a5795b8f063ceedf8391e97645177b981c6b7d4c1c0daeb6812318e02ba024cfca7761437ee44880e3262c39e659a1a3ff1e8dfc95a27454f32b7fbb4dc7610e515027ffaa71d0af9349 --beta 03a22a3b352187c5bcd1878e848d0ed1fece8dccde7d2220ed66c587f2d8a1988a28d0527e170797724a9270f1d63ffc07155356b12028727842285142d5a575851baa9993386aa04bfd4a848cb663b74f6cf1f50292a7348e04af9a2d129bc804ed252716cc67acb96a18a51a3b0fdde2f7badc28b13355164afc0f2f0d31c214860390c80c1989fc547aab01b12e560f797b1cb5cf7d2965ab30ccdc7315fc7566b17d583721f62acb091270df1e844a4c9334d5df431d78cd25400fd4b901 --gamma 13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801 --delta 04aab5051d76a2a2d0a6ba54a9a8a7d37d20665f85ff3d02079846e6b9fe785a4bc1306cf7e919175c5159962d12ae7e12ed427efacdfe41fc604866da46f41533de53a884d4772989ef252ab354fbfc432d787b8c66822bbc2cbc2dda5c79f902a2409d54f0d5dc0ccec4f46d69318fe40318839ecc2d56e9390d8bda97bd0ca71e6fa992ae4a61d19a550e2d883f6713d400429294081b2bff915008ac877d9135d3cd9e563d4afec926be25707bae886a15d01c8ee693d21e72f9985dcbe7 \
      --ic '["0d89ce69cc40d0215ed02378a5e25565853cb0cab6902b5508349b2f48abdac1d257a9a5e1cc20bc2762ac9c5b8aba890943028bb2e413580c7eb196f562646f494f6efadbd1380fea5897463cd4a7c9068f141aef58ddb35954f5c455d42e3a","0935354d7c084d55a8c0c08d83ec87a6242c74b6b95ab4550f3f74803e5d491f6fff11c2daa868ae6dbac941108219b50a90b71d203d163029a4631c14ec1adf961d45af3336bf5d8938edb2160c234f70bf2cabeaa511ff65e9acd838a4e749","0d249bfb9a41833451b7f9b9ddd0a3293ab60436e271c7cf50cc8e3b3d8d08c037138b618f6b68e612648dcfdd415eca0667d64fcb01bf48e165631fadda370cd336671a3c26dc5154db67d02e9687f7d83785574cc4f3c4376e94359159e00b","192e950c04582e8da695ee35528bc1930bc93115267ae7658d9e6bc8e7983518eff6094001274585eb8c492d3c2c1c83024dfca178a2e8f5b6e0b41e58c156a5021d81d6e5e132b6bf1e199cf0fbd508119732fff210de0ec8ed683747d74079","037e3ceca577e2d17b566870d18699cb08f74a2616ebb1b7d16a73333eb0970277cf400d554f9f1b789ef50e5cd1ec2917b047407b03242052d35088cd9511ed532b40835f0c7e382aa42a30bf5972811a54610c7efd7f39bc5d25f767d9a52f","13e3a03e9e51679230c7a2618086da740710c929f808d193e43429a3522c656d1cf4d3a7ba37ca20dd83d73f00a150311110b0bf9dc9091c8c21e6a0e7fffca4045d01a276d90da4ae02626656ed97e71eb3b42ce20364ef7c01efc4adaea51b","02605b07675ff9e4f1650e6051731a5f7d30f62b6a1f8c715569a78b2b574068f4561c0b83fc0919ee96e557e4699ee0116d5723379b3dec5661973a94a15df75ea8c37ed258f589bd6a46fc39c3ec382faa2ecb519f1034f07fd1309daaee17","0f5ea0243eaf002f05202669024c0ff17542264a4898bafcc8d2892ceb2d30c9d9cde4dde7c028e219475fa1d7feb8c808dee6271254734fe922819104a55fc3845234dbc7c41b445313f93aadb306c0ae807856b0afde8afb1a15a683903a12"]' >/dev/null 2>/root/veil/vke.txt; then VK_OK=true; echo "  set_vk ok"; break; fi
  # VK is immutable (Error #1 = AlreadyInit) — a first submit that landed but reported a timeout
  # leaves it set; treat AlreadyInit as success.
  if grep -q "#1)" /root/veil/vke.txt 2>/dev/null; then VK_OK=true; echo "  set_vk already set (ok)"; break; fi
  echo "  set_vk retry $i"; sleep 4
done
[ "$VK_OK" = false ] && { echo "SET_VK FAILED"; tail -2 /root/veil/vke.txt; exit 1; }

echo "=== 4 ordered deposits (build the shared tree) ==="
deposit_one 100 00000000000000000000000000000000000000000000000000000000000001f5 0000000000000000000000000000000000000000000000000000000000000000
deposit_one 50 00000000000000000000000000000000000000000000000000000000000001f6 0000000000000000000000000000000000000000000000000000000000000000
deposit_one 200 00000000000000000000000000000000000000000000000000000000000001f7 0000000000000000000000000000000000000000000000000000000000000000
deposit_one 100 00000000000000000000000000000000000000000000000000000000000001f8 0000000000000000000000000000000000000000000000000000000000000000

echo "reserve after deposits: $(get_reserve) (expect 450)"
echo "=== verify tree root (poll: testnet reads are load-balanced/laggy) ==="
MATCH=false
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  ONCHAIN=$(get_root)
  echo "  read[$i]: ${ONCHAIN:0:24}…"
  if [ "$ONCHAIN" = "$EXPECT_ROOT" ]; then MATCH=true; break; fi
  sleep 3
done
echo "proofs expect root: $EXPECT_ROOT"
if [ "$MATCH" = false ]; then
  echo "ROOT never matched after polling — tree genuinely wrong (reserve=$(get_reserve)). Re-run."; exit 1
fi
echo "ROOT MATCHES ✔ — tree is exactly what the 2 proofs were generated against"

echo "=== BATCHED_TRANSACT: 2 transfers settled in ONE tx ==="
BT_OK=false
for i in 1 2 3; do
  if $ST contract invoke --id $CID $SRC $NET --send=yes -- batched_transact \
      --proof_a '["15105c9b36f7d196bd7708d753739da0cbd4f7665b0148937ac2835602b24634583131a026c53a84b6c51b5245a4a80d05c6a8e4d87503d826e50bbaf65ad4d484a474d3bac378171f3f80fb73a8fe619eff2d0dbb12aa89639e616b4d5b3263","11b948e4739e135b575c39b96652bbe6c153b7199be6e7d340e80b1db3df2caac5346bcac55feed3fb9380bbb2c894f3154c8ce8bed2a7537f8ee13c7f3721049b2eeda1db1d4b6c3150182f14225e85355a686f748bbfa2113c463978159054"]' --proof_b '["160238210d97958be5610a46cac04568a8def71946c1d760f8287e24bb88fe9d1537372780a9325d8cec9462ed7cbc5809f65bee2584fb6c40a9932486e6548b69e73fa4f2c3c778428f9e9703624384785a8a13199edc35f952af60edd17c9f140b6ac5b75925468c9698dc2129fcccd3072f6724c0753ec0180e87a6cf515990807d382d2d871871fb62df33cd8a3100e82278708f4d180650bec6a1ac81a941d9173d6e863a708db880d2904f16a7ae7fb3df5777562cba84604a80fe6c81","15377ec333548e25ed32c71e2a1ad65888e62094621052dacce9d190e12e84a3351b4585e0206ff6e75cc36cf04f75791922549f064dbea14566743a3d871e9c5c264fd958df1fbffc5ef1fb691bbb4c562b47b2e41821460aafa55df777e84f0f9a41f77085805a68e50fda5003b726bf60c32d6f3a8a59b0fcee70bf70d95542042cbe49e1889e8ffbf5aaece62ba112c29a435e0769194f0e6b1f4ffe9d226a93fe98fd5e99ac2261db89835b4f3752064bf9966d8fe1abeb7dd60ce35abe"]' --proof_c '["02e0be9587abb378de2a3df0ba5090a52864a51778dc72803428a63c89bae83e687ae9e2c6f99e1aa27117ce433a86a618311b9b66ae5e58097fd0ac64b6f781263bd33a9474ba036d086519c076f36a01db0f89f36a07b8afd2786c0ac6ef39","0195bc9093147edf23f1b90c710e3011774f73dfd7bdca685418289e6ce634a5a22b804754b4829950a4efd24e6c97ae074fea6ee5f2a1ead403c1f6d1486fb788c54a11552ea14316cc7afe7805f00d70ed7d32e8935bbb4adf7c6f4fc4a6d4"]' \
      --root '["0c5682f236232639982fa81a72a503c0187be0c7ece09f31349444430fb6a9c0","0c5682f236232639982fa81a72a503c0187be0c7ece09f31349444430fb6a9c0"]' --public_amount '["0","0"]' --ext_data '["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]' \
      --nf0 '["64907d1b12e20aa2db668119baff2cceed390e5c49c40eb81a278b5424c09342","0915453a44674842f360572927202be3cb2f67ebb0814c9e2554bbece33e8e56"]' --nf1 '["3bea8ecea8b89d0f9511e552eb17a223b4e664ead18415a78d15813b4fd3f0d7","53369461a27990b7843152839d031d06ec188d5d30a8f00c945d9fe37fdf7c63"]' --out0 '["0878cff41204b9b7e822d34d305c7d03b07d46babcaaeb6007440ac3c19554e8","3c04747b90e6310f448501f8a9baf8228e5eb2f98afafd5197abe0c515a0638a"]' --out1 '["0bb66163f91ca7cbed697c1d17c0d99a785c707d689f61e56e3a0fb56808af59","4de56d67b7bd046174b711a9a9a2e7d4fa597520134b6a700906b319882d3064"]' \
      --recipient "[\"$VEILG\",\"$VEILG\"]" --enc0 '["00","00"]' --enc1 '["00","00"]' 2>/root/veil/bte.txt; then
    BT_OK=true; break; fi
  echo "  batched_transact retry $i"; tail -2 /root/veil/bte.txt; sleep 4
done
[ "$BT_OK" = false ] && { echo "BATCHED_TRANSACT FAILED"; exit 1; }

echo "=== confirm: all 4 nullifiers now spent ==="
for nf in 64907d1b12e20aa2db668119baff2cceed390e5c49c40eb81a278b5424c09342 3bea8ecea8b89d0f9511e552eb17a223b4e664ead18415a78d15813b4fd3f0d7 0915453a44674842f360572927202be3cb2f67ebb0814c9e2554bbece33e8e56 53369461a27990b7843152839d031d06ec188d5d30a8f00c945d9fe37fdf7c63; do
  echo -n "  nf ${nf:0:10}… spent="
  $ST contract invoke --id $CID $SRC $NET --send=no -- nullifier_used --nf $nf 2>/dev/null
done
echo "=== new root (tree advanced by 4 output leaves) ==="; get_root; echo
echo "BATCHED_TRANSACT TESTNET E2E DONE — CID=$CID"
