#!/bin/bash
ST=/root/.local/bin/stellar
NET="--network mnet"; SRC="--source veil-mainnet"; FEE="--fee 3000000"  # 0.3 XLM inclusion bid to clear surge (resource fee added on top; you pay market, not the bid)
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
ADMIN=$($ST keys address veil-mainnet)
echo "admin=$ADMIN  wasm=$(ls -la $WASM | awk '{print $5}')B"

deploy_vault() { # $1=label $2=token
  local LBL=$1 TOKEN=$2 CID="" C
  echo "=== [$LBL] deploy (token $TOKEN) ==="
  for attempt in 1 2 3 4; do
    C=$($ST contract deploy --wasm $WASM $SRC $NET $FEE 2>/root/dep.txt | tr -d "[:space:]")
    if [ -n "$C" ]; then CID=$C; echo "  CID=$CID"; break; fi
    echo "  deploy retry $attempt:"; tail -1 /root/dep.txt; sleep 5
  done
  [ -z "$CID" ] && { echo "[$LBL] DEPLOY FAILED"; return 1; }
  echo "=== [$LBL] init (confirm via root) ==="
  local IOK=false
  for i in 1 2 3 4 5 6 7 8; do
    $ST contract invoke --id $CID $SRC $NET $FEE --send=yes -- init --admin $ADMIN --token $TOKEN >/dev/null 2>/root/ini.txt
    sleep 3
    if $ST contract invoke --id $CID $SRC $NET --send=no -- root >/dev/null 2>&1; then IOK=true; echo "  init confirmed"; break; fi
    echo "  init not confirmed (try $i)"; sleep 3
  done
  [ "$IOK" = false ] && { echo "[$LBL] INIT FAILED"; tail -2 /root/ini.txt; return 1; }
  echo "=== [$LBL] set_vk ==="
  local VOK=false
  for i in 1 2 3 4 5 6; do
    if $ST contract invoke --id $CID $SRC $NET $FEE --send=yes -- set_vk \
        --alpha 1113fe9dcf98fde8503bef7472fa533d610970a35041a5795b8f063ceedf8391e97645177b981c6b7d4c1c0daeb6812318e02ba024cfca7761437ee44880e3262c39e659a1a3ff1e8dfc95a27454f32b7fbb4dc7610e515027ffaa71d0af9349 --beta 03a22a3b352187c5bcd1878e848d0ed1fece8dccde7d2220ed66c587f2d8a1988a28d0527e170797724a9270f1d63ffc07155356b12028727842285142d5a575851baa9993386aa04bfd4a848cb663b74f6cf1f50292a7348e04af9a2d129bc804ed252716cc67acb96a18a51a3b0fdde2f7badc28b13355164afc0f2f0d31c214860390c80c1989fc547aab01b12e560f797b1cb5cf7d2965ab30ccdc7315fc7566b17d583721f62acb091270df1e844a4c9334d5df431d78cd25400fd4b901 --gamma 13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801 --delta 04aab5051d76a2a2d0a6ba54a9a8a7d37d20665f85ff3d02079846e6b9fe785a4bc1306cf7e919175c5159962d12ae7e12ed427efacdfe41fc604866da46f41533de53a884d4772989ef252ab354fbfc432d787b8c66822bbc2cbc2dda5c79f902a2409d54f0d5dc0ccec4f46d69318fe40318839ecc2d56e9390d8bda97bd0ca71e6fa992ae4a61d19a550e2d883f6713d400429294081b2bff915008ac877d9135d3cd9e563d4afec926be25707bae886a15d01c8ee693d21e72f9985dcbe7 \
        --ic '["0d89ce69cc40d0215ed02378a5e25565853cb0cab6902b5508349b2f48abdac1d257a9a5e1cc20bc2762ac9c5b8aba890943028bb2e413580c7eb196f562646f494f6efadbd1380fea5897463cd4a7c9068f141aef58ddb35954f5c455d42e3a","0935354d7c084d55a8c0c08d83ec87a6242c74b6b95ab4550f3f74803e5d491f6fff11c2daa868ae6dbac941108219b50a90b71d203d163029a4631c14ec1adf961d45af3336bf5d8938edb2160c234f70bf2cabeaa511ff65e9acd838a4e749","0d249bfb9a41833451b7f9b9ddd0a3293ab60436e271c7cf50cc8e3b3d8d08c037138b618f6b68e612648dcfdd415eca0667d64fcb01bf48e165631fadda370cd336671a3c26dc5154db67d02e9687f7d83785574cc4f3c4376e94359159e00b","192e950c04582e8da695ee35528bc1930bc93115267ae7658d9e6bc8e7983518eff6094001274585eb8c492d3c2c1c83024dfca178a2e8f5b6e0b41e58c156a5021d81d6e5e132b6bf1e199cf0fbd508119732fff210de0ec8ed683747d74079","037e3ceca577e2d17b566870d18699cb08f74a2616ebb1b7d16a73333eb0970277cf400d554f9f1b789ef50e5cd1ec2917b047407b03242052d35088cd9511ed532b40835f0c7e382aa42a30bf5972811a54610c7efd7f39bc5d25f767d9a52f","13e3a03e9e51679230c7a2618086da740710c929f808d193e43429a3522c656d1cf4d3a7ba37ca20dd83d73f00a150311110b0bf9dc9091c8c21e6a0e7fffca4045d01a276d90da4ae02626656ed97e71eb3b42ce20364ef7c01efc4adaea51b","02605b07675ff9e4f1650e6051731a5f7d30f62b6a1f8c715569a78b2b574068f4561c0b83fc0919ee96e557e4699ee0116d5723379b3dec5661973a94a15df75ea8c37ed258f589bd6a46fc39c3ec382faa2ecb519f1034f07fd1309daaee17","0f5ea0243eaf002f05202669024c0ff17542264a4898bafcc8d2892ceb2d30c9d9cde4dde7c028e219475fa1d7feb8c808dee6271254734fe922819104a55fc3845234dbc7c41b445313f93aadb306c0ae807856b0afde8afb1a15a683903a12"]' >/dev/null 2>/root/vke.txt; then VOK=true; echo "  set_vk ok"; break; fi
    if grep -q "#1)" /root/vke.txt 2>/dev/null; then VOK=true; echo "  set_vk already set (ok)"; break; fi
    echo "  set_vk retry $i:"; grep -oE "Error\([^)]*\)" /root/vke.txt | head -1; sleep 4
  done
  [ "$VOK" = false ] && { echo "[$LBL] SET_VK FAILED"; tail -2 /root/vke.txt; return 1; }
  echo "[$LBL] LIVE: $CID"
  echo "$LBL=$CID" >> /root/veil/mainnet_vaults.txt
}

rm -f /root/veil/mainnet_vaults.txt
deploy_vault XLM CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA || exit 1
deploy_vault USDC CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75 || exit 1
echo ""; echo "=== NEW HARDENED MAINNET VAULTS ==="; cat /root/veil/mainnet_vaults.txt
