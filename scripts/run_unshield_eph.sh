#!/bin/bash
# Phase 1: REAL unshield from a testnet vault -> FRESH ephemeral wallet (contract->fresh path).
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
AK=65620c64739750a7a32457809cc6959f4e9d399d864166a05aa5d43162504712; EPHG=GBXPHSDK36NLK73H5FNIMKDGGKCEOGUKONEAMLPAIG46YDRAEROQGTST; EXPECT_ROOT=35a76e4c625b6777f5c5157008b2abda6c8ea3dd2a6f30980e6c617539425b1f
$ST keys generate veil $NET 2>/dev/null || true
VEILG=$($ST keys address veil); TOKEN=$($ST contract id asset --asset native $NET)
echo "veil=$VEILG  ephG=$EPHG"
echo "=== fund veil ==="; for f in 1 2 3; do $ST keys fund veil $NET 2>/dev/null && break; sleep 3; done
get_root() { $ST contract invoke --id $CID $SRC $NET --send=no -- root 2>/dev/null | tr -d '"[:space:]'; }
get_res() { $ST contract invoke --id $CID $SRC $NET --send=no -- reserve 2>/dev/null | tr -d '"[:space:]'; }
echo "=== deploy ==="; CID=""
for a in 1 2 3 4; do C=$($ST contract deploy --wasm $WASM $SRC $NET --fee 1000000 2>/root/veil/dep.txt | tr -d "[:space:]"); [ -n "$C" ] && { CID=$C; echo "  CID=$CID"; break; }; tail -1 /root/veil/dep.txt; sleep 5; done
[ -z "$CID" ] && { echo DEPLOY FAILED; exit 1; }
echo "=== init ==="; for i in 1 2 3 4 5 6 7 8; do $ST contract invoke --id $CID $SRC $NET --fee 1000000 --send=yes -- init --admin $VEILG --token $TOKEN >/dev/null 2>/root/veil/i.txt; sleep 3; [ -n "$(get_root)" ] && { echo "  init ok"; break; }; sleep 3; done
echo "=== set_vk ==="; for i in 1 2 3 4 5 6; do $ST contract invoke --id $CID $SRC $NET --fee 1000000 --send=yes -- set_vk --alpha 1113fe9dcf98fde8503bef7472fa533d610970a35041a5795b8f063ceedf8391e97645177b981c6b7d4c1c0daeb6812318e02ba024cfca7761437ee44880e3262c39e659a1a3ff1e8dfc95a27454f32b7fbb4dc7610e515027ffaa71d0af9349 --beta 03a22a3b352187c5bcd1878e848d0ed1fece8dccde7d2220ed66c587f2d8a1988a28d0527e170797724a9270f1d63ffc07155356b12028727842285142d5a575851baa9993386aa04bfd4a848cb663b74f6cf1f50292a7348e04af9a2d129bc804ed252716cc67acb96a18a51a3b0fdde2f7badc28b13355164afc0f2f0d31c214860390c80c1989fc547aab01b12e560f797b1cb5cf7d2965ab30ccdc7315fc7566b17d583721f62acb091270df1e844a4c9334d5df431d78cd25400fd4b901 --gamma 13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801 --delta 04aab5051d76a2a2d0a6ba54a9a8a7d37d20665f85ff3d02079846e6b9fe785a4bc1306cf7e919175c5159962d12ae7e12ed427efacdfe41fc604866da46f41533de53a884d4772989ef252ab354fbfc432d787b8c66822bbc2cbc2dda5c79f902a2409d54f0d5dc0ccec4f46d69318fe40318839ecc2d56e9390d8bda97bd0ca71e6fa992ae4a61d19a550e2d883f6713d400429294081b2bff915008ac877d9135d3cd9e563d4afec926be25707bae886a15d01c8ee693d21e72f9985dcbe7 --ic '["0d89ce69cc40d0215ed02378a5e25565853cb0cab6902b5508349b2f48abdac1d257a9a5e1cc20bc2762ac9c5b8aba890943028bb2e413580c7eb196f562646f494f6efadbd1380fea5897463cd4a7c9068f141aef58ddb35954f5c455d42e3a","0935354d7c084d55a8c0c08d83ec87a6242c74b6b95ab4550f3f74803e5d491f6fff11c2daa868ae6dbac941108219b50a90b71d203d163029a4631c14ec1adf961d45af3336bf5d8938edb2160c234f70bf2cabeaa511ff65e9acd838a4e749","0d249bfb9a41833451b7f9b9ddd0a3293ab60436e271c7cf50cc8e3b3d8d08c037138b618f6b68e612648dcfdd415eca0667d64fcb01bf48e165631fadda370cd336671a3c26dc5154db67d02e9687f7d83785574cc4f3c4376e94359159e00b","192e950c04582e8da695ee35528bc1930bc93115267ae7658d9e6bc8e7983518eff6094001274585eb8c492d3c2c1c83024dfca178a2e8f5b6e0b41e58c156a5021d81d6e5e132b6bf1e199cf0fbd508119732fff210de0ec8ed683747d74079","037e3ceca577e2d17b566870d18699cb08f74a2616ebb1b7d16a73333eb0970277cf400d554f9f1b789ef50e5cd1ec2917b047407b03242052d35088cd9511ed532b40835f0c7e382aa42a30bf5972811a54610c7efd7f39bc5d25f767d9a52f","13e3a03e9e51679230c7a2618086da740710c929f808d193e43429a3522c656d1cf4d3a7ba37ca20dd83d73f00a150311110b0bf9dc9091c8c21e6a0e7fffca4045d01a276d90da4ae02626656ed97e71eb3b42ce20364ef7c01efc4adaea51b","02605b07675ff9e4f1650e6051731a5f7d30f62b6a1f8c715569a78b2b574068f4561c0b83fc0919ee96e557e4699ee0116d5723379b3dec5661973a94a15df75ea8c37ed258f589bd6a46fc39c3ec382faa2ecb519f1034f07fd1309daaee17","0f5ea0243eaf002f05202669024c0ff17542264a4898bafcc8d2892ceb2d30c9d9cde4dde7c028e219475fa1d7feb8c808dee6271254734fe922819104a55fc3845234dbc7c41b445313f93aadb306c0ae807856b0afde8afb1a15a683903a12"]' >/dev/null 2>/root/veil/v.txt && { echo "  set_vk ok"; break; }; grep -q "#1)" /root/veil/v.txt && { echo "  vk already set"; break; }; sleep 4; done
echo "=== deposit input note (25000000 stroops) ==="
for i in 1 2 3 4 5; do
  if $ST contract invoke --id $CID $SRC $NET --fee 1000000 --send=yes -- deposit --from $VEILG --amount 25000000 --ak $AK --blinding 00000000000000000000000000000000000000000000000000000000000001f5 --label 0000000000000000000000000000000000000000000000000000000000000000 --enc 00 >/dev/null 2>/root/veil/d.txt; then echo "  deposited"; break; fi
  sleep 4
done
echo "=== wait for root + ephG-not-exist ==="
for i in $(seq 1 12); do [ "$(get_root)" = "$EXPECT_ROOT" ] && { echo "  root matches"; break; }; sleep 3; done
curl -s -o /dev/null -w "  ephG http=%{http_code} (404=fresh)
" "https://horizon-testnet.stellar.org/accounts/$EPHG"
echo "=== UNSHIELD 2 XLM -> fresh ephG (contract creates+funds it) ==="
for i in 1 2 3 4 5 6; do
  K=$($ST contract invoke --id $CID $SRC $NET --send=no -- is_known_root --r $EXPECT_ROOT 2>/dev/null)
  [ "$K" = "true" ] || { echo "  waiting for root in ring…"; sleep 4; continue; }
  if $ST contract invoke --id $CID $SRC $NET --fee 2000000 --send=yes -- transact \
      --proof_a 112e56483c3cda8e45a02e2737b477f7a7f1ebcf8e39981c7e88bc3e8f35eb07f0b41036248085d7a78ae7dc32ad85dc15175ea5688a950e991c8f96db62eb7a932faf27dce46889fb376ab1d822f338f6d4d25ed4a20f397bfe03e8e2e33753 --proof_b 04006a5a1a779caa0f1b25e0036878e4bc27932102e0a6c608c067d87344f724ea46fdac45c6779c1b943e16c5bca8ca09cdd4cb044d6578115eca3e0684db4a386ea13b3fd9450d22498214a5f927aeeceb09e838f97721debeaf8bf93cf3361197fd921653d091d8d50c66ff68ba7822a8bbb7adebaf60cdf72b0440e494af859bb9ca3e58f4b47eebf7223532c65600bfbfab951971678b25626c3c796a3ca8c5a6ef810e8c91f2f00738612330e05357918f509779ff528c60926a944a2b --proof_c 1670779ef3b0c7068747c0d55ab7e063cc6aa5b33585a9ed428ecc28baa789109fbc4db8aa9db8c63355f5d9fe07bf7a1812f087446bea619037b527192acdb3c9391e9bc518587c61023c0cf0d3808193f28d039ad84660d2702412fc72a1d0 \
      --root 35a76e4c625b6777f5c5157008b2abda6c8ea3dd2a6f30980e6c617539425b1f --public_amount -20000000 --ext_data 0000001200000000000000006ef3c86adf9ab57f67e95a8628663284471a8a7348062de041b9ec0e20245d030000 \
      --nf0 64907d1b12e20aa2db668119baff2cceed390e5c49c40eb81a278b5424c09342 --nf1 1b113f11d7443e221734a3a0382bf07bfb955af8f6a702caf8fefd649731cc90 --out0 46b9833c730afabf77d081263e93e7009f8b8fb6ed8de0494a9c2f7b2b4d62a5 --out1 568a1ec4e12d0a969ade111f3d273d17a819140d9a792a676e7ec271483d100d \
      --recipient $EPHG --enc0 00 --enc1 00 2>/root/veil/u.txt; then echo "  unshield submitted"; break; fi
  echo "  retry:"; grep -oE "Error\([^)]*\)" /root/veil/u.txt | head -1; sleep 5
done
echo "=== RESULT: was the fresh ephemeral wallet created + funded by the pool? ==="
curl -s "https://horizon-testnet.stellar.org/accounts/$EPHG" | python3 -c "import sys,json
try:
  d=json.load(sys.stdin); nat=[b['balance'] for b in d['balances'] if b['asset_type']=='native'][0]
  print('  EPHEMERAL CREATED + FUNDED via unshield — balance:', nat, 'XLM  => contract->fresh path WORKS')
except: print('  NOT created — check /root/veil/u.txt')"
echo -n "=== input nullifier spent? ==="; $ST contract invoke --id $CID $SRC $NET --send=no -- nullifier_used --nf 64907d1b12e20aa2db668119baff2cceed390e5c49c40eb81a278b5424c09342 2>/dev/null
echo "PHASE 1 DONE — CID=$CID ephG=$EPHG"
