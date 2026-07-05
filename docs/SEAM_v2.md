# Veil SEAM v2 — THE FROZEN INTERFACE (write nothing that contradicts this)

Status: **FROZEN 2026-06-26.** Every choice here is final. Changing any one re-opens
the Groth16 phase-2 ceremony and breaks circom ≡ soroban-poseidon ≡ host byte-equality.
This is the single source of truth shared by `transfer.circom`, `ShieldPool` (Rust),
the prover, the indexer, and the key hierarchy. Where any component disagrees, THIS wins.

Curve: **BLS12-381**, scalar field `r = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001`.
Poseidon2: canonical HorizenLabs BLS12-381, **t=3 d=5 R_F=8 R_P=56**, RATE=2.
**CRITICAL: the sponge is t=3 (rate-2) for EVERY arity** — `Poseidon2Hash(N)` absorbs N
inputs in `ceil(N/2)` rate-2 blocks. The validated stack (`poseidon2.circom`,
`poseidon2.js`) hardcodes t=3; the contract MUST call `soroban_poseidon::poseidon2_hash::<3,Bls12381Fr>`
for every hash (node, commitment, nullifier, ak, label) — NEVER `::<4>` (a different
permutation = different digest = mismatched tree; confirmed by the M3 root test).
diag + round constants per `circuits/lib/params.circom`. **Validated equal on-chain (Spike 1, M3).**

## Domain tags (extends Proven's 1..6)
```
TAG_PK=1  TAG_CM=2  TAG_NF=3  TAG_LEAF=4(unused)  TAG_NODE=5(unused)  TAG_RCPT=6
TAG_NK=7  TAG_LABEL=8  TAG_IVK=9(off-circuit)  TAG_OVK=10(off-circuit)
TAG_DISC=11  TAG_ENC=12  (reserved, disclosure layer)
```
New tags are pure domain separation; they do not touch Proven's existing circuits.

## Hash formulas (FROZEN)
All hashes use the **t=3 rate-2 sponge** (`poseidon2_hash::<3,Bls12381Fr>`); the number below is input count, NOT state width.
| Object | Formula | # inputs |
|---|---|---|
| `ak` (note owner pubkey) | `H([TAG_PK, ask])` | 2 |
| `nk` (nullifier key, shareable in FVK) | `H([TAG_NK, ask])` | 2 |
| `commitment` (= tree leaf) | `H([TAG_CM, amount, ak, blinding, label])` | 5 |
| `nullifier` | `H([TAG_NF, nk, leafIndex])` | 3 |
| `node` (Merkle internal) | `Poseidon2([left, right])` **untagged HashLeftRight** | 2 |
| `label` | `H([TAG_LABEL, scope, deposit_index])` | 3 |

- **Leaf = the bare `commitment`** (no LeafHash; position-binding lives in the nullifier).
- **Node hash is UNTAGGED** `Poseidon2_{t=3}([L,R])` (Tornado HashLeftRight). Inert: tree-internal
  hashes are only compared to tree hashes; leaves are already TAG_CM-tagged.

## Ownership → nullifier binding (transfer.circom MUST constrain, per real input i)
```
ak_i        === H([TAG_PK, ask_i])                                 // ownership
nk_i        === H([TAG_NK, ask_i])                                 // nk bound to SAME ask
commitment_i=== H([TAG_CM, amount_i, ak_i, blinding_i, label_i])   // opens the spent note
nullifier_i === H([TAG_NF, nk_i, leafIndex_i])
leafIndex_i === Σ_l pathIndex_i[l]·2^l                             // index bound to path position
```
Plus: `nf0 ≠ nf1`; dummy inputs (amount=0) gated out of the nullifier/membership checks;
`label_out_j === label_in_{sel_j}` (private selector) for future provenance, no note churn.

## Tree (FROZEN)
- Plain incremental Merkle, **depth d = 20** (≈1.05M notes).
- On-chain: `filled_subtrees[d]` frontier + precomputed `zeros[d]` + **64-root history ring**;
  incremental insert only, never full recompute. Insert is fine at d=20 (Spike 2: ≈122M ≪ 600M cap).

## publicAmount signed encoding (FROZEN)
`field_signed(v)` = `v` if `v ≥ 0`, else `r − |v|` (2's-complement mod r). **Byte-identical in
witness builder and contract.** Contract uses `i128_to_fr_signed` (REPLACES the non-negative-only
`i128_to_be_bytes32`). Range-check `|publicAmount| < 2^64` in-circuit. Conservation
`Σ in + publicAmount === Σ out` is integer-exact (all partial sums < 2^66 ≪ r).
- `publicAmount > 0` → deposit (funding acct pays); `= 0` → internal transfer; `< 0` → unshield.

## Public-input vector ORDER (FROZEN — circom OUTPUTS first, then declared public inputs)
```
[ nullifier[0], nullifier[1], outCommitment[0], outCommitment[1],   // OUTPUTS first
  root, publicAmount, extDataHash ]                                 // then INPUTS
```
7 signals. Contract `pubs.push_back(...)` MUST match this byte-for-byte (empirically confirmed
by Proven's `withdrawal.circom`: nullifier output is pushed FIRST). Declaration:
`component main { public [root, publicAmount, extDataHash] } = Transfer(20);`
with `nullifier[2]`, `outCommitment[2]` as circuit OUTPUTS.

## extData / fee model (FROZEN — one layout)
Fee, relayer, recipient, and both output ciphertexts live in `extData`, bound by a single
public input `extDataHash = keccak256(extData) % r` (contract recomputes and compares —
this is the fix for Proven's recipient-redirect bug). Settlement:
- Unshield (`publicAmount<0`): contract sends `payout→recipient`, `fee→relayer`, both transparent USDC.
- Internal transfer (`publicAmount=0`): submitted by passkey smart wallet, gasless via Launchtube (no in-band fee in MVP).
- Deposit (`publicAmount>0`): no fee.

## Key hierarchy (FROZEN)
```
S_prf  = WebAuthn.PRF(credential, SALT0)
master = HKDF-Extract("veil-wallet-v1", S_prf [XOR Argon2id(pin) if 2FA])
ask    = HKDF-Expand(master,"spend",64) mod r        // ZK spend secret; privKey ≡ ask everywhere
ak     = H([TAG_PK, ask])
nk     = H([TAG_NK, ask])
ivk    = H([TAG_IVK, ak, nk]) mod q_x25519           // incoming view key
ovk    = HKDF-Expand(master,"ovk",32)
sk_enc = clamp(HKDF(I2OSP(ivk),"note-enc-x25519",32)); pk_enc = X25519_base·sk_enc
addr   = bech32m("veil", 0x01 ‖ pk_enc(32) ‖ I2OSP(ak,32))
```
All reductions use 64 wide bytes mod target modulus (never 32-byte truncation).

## Reused gadgets (validated, in circuits/lib/)
`poseidon2.circom` (Poseidon2Hash(N) sponge, N=2..5), `params.circom` (canonical RC+diag),
`note.circom` (PubKey, Commitment[arity-4 — Veil EXTENDS to arity-5 in txnote.circom], Nullifier),
`utils.circom` (Num2Bits, RangeCheck, LessEqThan, Boolean). NEW: `merkle.circom` (untagged
HashLeftRight + MerkleProof(d)), `txnote.circom` (nk binding, arity-5 commitment, nullifier).
