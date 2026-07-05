// Phase 1: generate a REAL unshield proof that pays out to a FRESH ephemeral wallet (derived via
// deriveEphemeralSeed), with the ephemeral address bound into the proof (extData prefix). Then emit a
// testnet runner that deploys a vault, deposits the input note, and runs the unshield — proving the
// contract->fresh-ephemeral path creates+funds the burner wallet from the pool. Amounts in real stroops
// so the unshielded amount clears the 1 XLM base reserve.
import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { makePoseidon2, buildTransferDyn, akOf, cmOf, deriveEphemeralSeed } from '../web/veil-browser.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import * as sdk from '@stellar/stellar-sdk';
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SNK = 'C:/Users/USER/AppData/Roaming/npm/node_modules/snarkjs/build/cli.cjs';
const WASM = join(ROOT, 'web', 'transfer.wasm');
const ZKEY = join(ROOT, 'web', 'transfer_final.zkey');

const FR = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;
const H = makePoseidon2(JSON.parse(readFileSync(join(ROOT, 'web', 'params.json')))).hash;
const toHex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const b32 = (x) => BigInt(x).toString(16).padStart(64, '0');
const beHex = (dec, w) => BigInt(dec).toString(16).padStart(w * 2, '0');
const g1 = (p) => beHex(p[0], 48) + beHex(p[1], 48);
const g2 = (p) => beHex(p[0][1], 48) + beHex(p[0][0], 48) + beHex(p[1][1], 48) + beHex(p[1][0], 48);

const ASK = 11n, AK = akOf(H, ASK);
const NOTE = 25_000_000n;   // 2.5 XLM deposited (stroops)
const A = 20_000_000n;      // unshield 2 XLM to the ephemeral wallet (>= 1 XLM base reserve)
const CHANGE = NOTE - A;    // 0.5 XLM change note back to self

// fresh ephemeral wallet from a throwaway test seed
const ephSeed = await deriveEphemeralSeed('22'.repeat(32), 0); // fresh test seed (index-0 of '11' was used by the spike)
const ephKp = sdk.Keypair.fromRawEd25519Seed(Buffer.from(ephSeed));
const ephG = ephKp.publicKey();
const ephXdr = Buffer.from(sdk.Address.fromString(ephG).toScVal().toXDR()).toString('hex');

// one real input note at index 0; the 2nd input is a zero-value dummy (membership-exempt)
const note = { amount: NOTE, blinding: 501n, label: 0n, index: 0 };
const leaves = { 0: cmOf(H, note.amount, AK, note.blinding, note.label) };
const ins = [
  { ask: ASK, amount: note.amount, blinding: note.blinding, label: note.label, index: 0 },
  { ask: ASK, amount: 0n, blinding: 777n, label: 0n, index: (1 << 19) + 12345 },
];
const outs = [
  { amount: CHANGE, ak: AK, blinding: 601n, label: 0n }, // change -> self
  { amount: 0n, ak: AK, blinding: 602n, label: 0n },     // dummy out -> self
];
// recipient binding: ext_data = ephXdr || enc0 || enc1 (enc dummy "00")
const enc0 = '00', enc1 = '00';
const extData = ephXdr + enc0 + enc1;
const extHash = BigInt('0x' + toHex(keccak_256(unhex(extData)))) % FR;
const paField = (FR - A) % FR; // field_signed(-A)

const { input } = buildTransferDyn(H, leaves, ins, outs, paField, extHash);
writeFileSync(join(HERE, '_u_in.json'), JSON.stringify(input));
execSync(`node "${SNK}" groth16 fullprove "${join(HERE, '_u_in.json')}" "${WASM}" "${ZKEY}" "${join(HERE, '_u_p.json')}" "${join(HERE, '_u_pub.json')}"`, { stdio: 'pipe' });
const proof = JSON.parse(readFileSync(join(HERE, '_u_p.json')));
const pub = JSON.parse(readFileSync(join(HERE, '_u_pub.json'))); // [nf0,nf1,out0,out1,root,pubAmt,extHash]

const vk = JSON.parse(readFileSync(join(ROOT, 'circuits', 'build', 'conv', 'args.json')));
const T = { proofA: g1(proof.pi_a), proofB: g2(proof.pi_b), proofC: g1(proof.pi_c),
  root: b32(pub[4]), nf0: b32(pub[0]), nf1: b32(pub[1]), out0: b32(pub[2]), out1: b32(pub[3]) };
console.log('ephG      :', ephG);
console.log('root      :', T.root.slice(0, 16), '…');
console.log('unshield A:', A.toString(), 'stroops (', Number(A) / 1e7, 'XLM )');

const ic = JSON.stringify(vk.vk_ic);
const sh = `#!/bin/bash
# Phase 1: REAL unshield from a testnet vault -> FRESH ephemeral wallet (contract->fresh path).
ST=/root/.local/bin/stellar
NET="--network testnet"; SRC="--source veil"
WASM=/root/veil/shield_pool/target/wasm32v1-none/release/shield_pool.wasm
AK=${b32(AK)}; EPHG=${ephG}; EXPECT_ROOT=${T.root}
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
echo "=== set_vk ==="; for i in 1 2 3 4 5 6; do $ST contract invoke --id $CID $SRC $NET --fee 1000000 --send=yes -- set_vk --alpha ${vk.vk_alpha} --beta ${vk.vk_beta} --gamma ${vk.vk_gamma} --delta ${vk.vk_delta} --ic '${ic}' >/dev/null 2>/root/veil/v.txt && { echo "  set_vk ok"; break; }; grep -q "#1)" /root/veil/v.txt && { echo "  vk already set"; break; }; sleep 4; done
echo "=== deposit input note (${NOTE} stroops) ==="
for i in 1 2 3 4 5; do
  if $ST contract invoke --id $CID $SRC $NET --fee 1000000 --send=yes -- deposit --from $VEILG --amount ${NOTE} --ak $AK --blinding ${b32(note.blinding)} --label ${b32(note.label)} --enc 00 >/dev/null 2>/root/veil/d.txt; then echo "  deposited"; break; fi
  sleep 4
done
echo "=== wait for root + ephG-not-exist ==="
for i in $(seq 1 12); do [ "$(get_root)" = "$EXPECT_ROOT" ] && { echo "  root matches"; break; }; sleep 3; done
curl -s -o /dev/null -w "  ephG http=%{http_code} (404=fresh)\n" "https://horizon-testnet.stellar.org/accounts/$EPHG"
echo "=== UNSHIELD 2 XLM -> fresh ephG (contract creates+funds it) ==="
for i in 1 2 3 4 5 6; do
  K=$($ST contract invoke --id $CID $SRC $NET --send=no -- is_known_root --r $EXPECT_ROOT 2>/dev/null)
  [ "$K" = "true" ] || { echo "  waiting for root in ring…"; sleep 4; continue; }
  if $ST contract invoke --id $CID $SRC $NET --fee 2000000 --send=yes -- transact \\
      --proof_a ${T.proofA} --proof_b ${T.proofB} --proof_c ${T.proofC} \\
      --root ${T.root} --public_amount -${A} --ext_data ${extData} \\
      --nf0 ${T.nf0} --nf1 ${T.nf1} --out0 ${T.out0} --out1 ${T.out1} \\
      --recipient $EPHG --enc0 00 --enc1 00 2>/root/veil/u.txt; then echo "  unshield submitted"; break; fi
  echo "  retry:"; grep -oE "Error\\([^)]*\\)" /root/veil/u.txt | head -1; sleep 5
done
echo "=== RESULT: was the fresh ephemeral wallet created + funded by the pool? ==="
curl -s "https://horizon-testnet.stellar.org/accounts/$EPHG" | python3 -c "import sys,json
try:
  d=json.load(sys.stdin); nat=[b['balance'] for b in d['balances'] if b['asset_type']=='native'][0]
  print('  EPHEMERAL CREATED + FUNDED via unshield — balance:', nat, 'XLM  => contract->fresh path WORKS')
except: print('  NOT created — check /root/veil/u.txt')"
echo -n "=== input nullifier spent? ==="; $ST contract invoke --id $CID $SRC $NET --send=no -- nullifier_used --nf ${T.nf0} 2>/dev/null
echo "PHASE 1 DONE — CID=$CID ephG=$EPHG"
`;
writeFileSync(join(ROOT, 'run_unshield_eph.sh'), sh);
console.log('wrote run_unshield_eph.sh');
