I have everything I need. I've confirmed the key audit findings against the real code — notably that `lib.rs` `withdraw` pushes `nullifier` FIRST in the public-input vector (outputs-first ordering), and that the contract never recomputes `recipient_hash` (the live redirect bug). Here is the master spec.

---

# Veil — Fully-Shielded USDC Wallet on Stellar
### Build bible v1 (post-adversarial). Build this, not the pitch.

This document is the single source of truth a cracked dev builds the whole product from. It folds eight component designs and one security audit into **one frozen seam**. The audit's verdict was blunt: the eight components, taken raw, fork the note/commitment/nullifier/leaf/node/fee/key schema **eight ways**, and any one fork re-compiles the circuit, invalidates the ~40 MB zkey + the trusted-setup ceremony, and breaks the on-chain↔in-circuit Poseidon2 byte-equality the whole stack rests on. So §0 of this bible does the one thing that must happen before a single constraint is written: **it freezes ONE schema.** Everything after serves that freeze.

The honesty correction up front, the same way Proven leads with its: **we are not inventing a primitive.** Veil is a Tornado-Nova/Railgun-class shielded UTXO pool, retargeted to Poseidon2-over-BLS12-381 on Soroban, reusing Proven's mainnet-validated crypto spine. The win is **integration + the Stellar-native consumer surface** (passkey keys, gasless relay, USDC SAC custody, regulator-composable disclosure), not a new SNARK. We say so, and we say where every leg is borrowed.

---

## 1. The product in one paragraph

**Veil is a non-custodial, fully-shielded USDC wallet on Stellar where every balance and every payment is private by construction, the user has no seed phrase (keys derive from a passkey), and the user never needs to hold XLM (a relayer pays gas out of the shielded value itself).** Under the hood it is a single Soroban `ShieldPool` contract that custodies USDC in its own SAC balance and holds an append-only Poseidon2 commitment tree of UTXO notes plus a global nullifier set; a Tornado-Nova-style 2-in/2-out join-split circuit (`transfer.circom`) proves — in the browser, witness never leaving the device — that a payment consumes real prior notes and conserves value, while hiding sender, recipient, and amount; recipients discover their incoming notes by trial-decrypting on-chain ciphertexts with a viewing key; and the same viewing-key hierarchy doubles as **opt-in, cryptographically-faithful selective disclosure** for compliance. It fits the Stellar Real-World ZK hackathon because "private money that still satisfies an auditor" is the canonical real-world ZK use case, and it is load-bearing ZK: remove the proofs and you have a public ledger, not a wallet. It is a real, scalable product — not a demo — because the three things that have historically killed consumer privacy wallets (seed-phrase UX, gas friction, and the compliance wall) are each answered by a concrete Stellar primitive: WebAuthn PRF (no seed), a no-auth proof-gated `transact` entrypoint + Launchtube paymaster (no gas, no funded account), and a Zcash-style viewing-key/disclosure layer (no regulatory dead-end). USDC on Stellar already moves real volume with sub-cent, ~5 s-final settlement; Veil is the private layer that volume currently lacks.

**Why this hackathon, sharply:** the brief is *real-world* ZK. A shielded stablecoin wallet is the most-demanded, least-solved real-world privacy product, and Stellar uniquely supplies the three rails that make it shippable to a consumer (native BLS12-381 + Poseidon2 host fns for cheap on-chain verify, secp256r1 passkey smart wallets, and regulated-USDC SAC custody with optional clawback/freeze that composes with — rather than evades — compliance).

---

## 2. Architecture

```
                         IN BROWSER (PWA, cross-origin isolated)                      ON-CHAIN (Soroban)
 ┌───────────────────────────────────────────────────────────────────┐     ┌───────────────────────────────────────┐
 │                                                                     │     │            ShieldPool contract          │
 │  ┌───────────────┐   PRF (hmac-secret)   ┌──────────────────────┐  │     │                                         │
 │  │  Passkey       │──────────────────────▶│ Key hierarchy        │  │     │  INSTANCE:                              │
 │  │  (WebAuthn)    │   secp256r1 assertion │  ask→ak,nk,ovk,ivk,  │  │     │   Config{token=USDC SAC, vk, depth}     │
 │  └───────┬────────┘   (outer tx auth)     │       sk_enc(X25519) │  │     │   Tree{frontier[d], zeros[d],           │
 │          │                                └──────────┬───────────┘  │     │        next_index, root, roots[64]}     │
 │          │                                           │              │     │  PERSISTENT:                            │
 │          ▼                                           ▼              │     │   Nullifier(BytesN<32>)->()  one/key    │
 │  ┌────────────────┐   note set, authPath   ┌──────────────────┐    │     │                                         │
 │  │ Local note DB  │◀──── sync ────────────▶│ Witness builder  │    │     │  ENTRYPOINTS:                           │
 │  │ (IndexedDB)    │                         │ (proven.js+      │    │     │   deposit(from,amt,pk,blinding,enc)     │
 │  └────────────────┘                         │  poseidon2.js)   │    │     │     ── contract recomputes commitment   │
 │          ▲                                  └────────┬─────────┘    │     │   transact(proof,root,publicAmount,     │
 │          │ /notes /merkle/path /nullifiers           ▼              │     │      extDataHash,nf[2],outCm[2],extData)│
 │          │ (verify-against-chain)        ┌──────────────────────┐  │  in  │     1 root∈roots ring                    │
 │  ┌───────┴─────────┐                     │ snarkjs Groth16      │──┼─voke─▶│     2 nf[0..1] unseen, nf0≠nf1          │
 │  │  Indexer (RPC   │                     │ BLS12-381 (WASM,     │  │ Host │     3 keccak(extData)%r==extDataHash     │
 │  │  getEvents +    │◀── Note events ─────│ Web Workers, SAB)    │  │      │     4 groth16_verify (reuse verify())   │
 │  │  Merkle mirror) │                     │  → 384B proof        │  │      │     5 spend nf, insert outCm (frontier) │
 │  └───────┬─────────┘                     └──────────┬───────────┘  │      │     6 settle publicAmount (USDC SAC)    │
 │          │ Web Push (coarse)                        │ proof+pubs   │      │     7 emit Note{idx,cm,enc} per output  │
 └──────────┼────────────────────────────────────────┬┼──────────────┘     └─────────────────┬───────────────────────┘
            │                                         ││                                       │
            │                       ┌─────────────────▼▼────────────┐                          │
            │                       │   Relayer / paymaster          │   InvokeHostFunctionOp  │
            └───────────────────────│  (preflight simulate → submit  │─────────────────────────┘
                                    │   as tx SOURCE, pays XLM via    │   USDC SAC (AUTH_CLAWBACK-aware)
                                    │   Launchtube; fee bound in proof)│
                                    └────────────────────────────────┘
                Disclosure: viewing key (ivk/ovk) → auditor  |  per-payment ZK disclosure proof (Circuit D, optional)
```

**Components and how they connect:**

1. **Transfer circuit (`transfer.circom`)** — the cryptographic core. A 2-in/2-out join-split proving ownership, membership, conservation, and recipient/fee binding. Produces a 384 B Groth16/BLS12-381 proof. Spec'd in §4.1.
2. **`ShieldPool` Soroban contract** — custodies USDC, holds the incremental commitment tree + root-history ring + global nullifier set, verifies the proof (reusing Proven's `verify()` verbatim), settles value, emits note events. Spec'd in §4.2.
3. **Note-discovery indexer** — subscribes to `Note{leaf_index, commitment, eph_pub, view_tag, ciphertext}` events via Soroban RPC `getEvents`, mirrors the Merkle tree, and serves `/notes`, `/merkle/path`, `/nullifiers`. **Untrusted for correctness** (clients re-verify every path against the on-chain root and recompute every decrypted commitment), **trusted only for availability**. Spec'd in §4.3.
4. **In-browser prover** — snarkjs WASM, multi-threaded over `SharedArrayBuffer` (requires COOP/COEP isolation), zkey streamed once and cached in IndexedDB. Witness (keys, amounts, blindings, paths) never leaves the device. Spec'd in §4.4.
5. **Passkey key management** — WebAuthn PRF → HKDF → the frozen key hierarchy (`ask, ak, nk, ivk, ovk, sk_enc`). No seed phrase; deterministic cross-device. The same credential's secp256r1 assertion authorizes the outer Soroban tx. Spec'd in §4.5.
6. **Relayer / paymaster** — a pure broadcaster: the `transact` entrypoint has **no `require_auth`**, so the proof + nullifier *are* the authorization. The relayer preflight-simulates, then submits as tx source and pays XLM (directly or via Launchtube). The fee is bound inside the proof so it cannot be stolen or inflated. Spec'd in §4.6.
7. **Disclosure** — the viewing-key hierarchy gives an auditor read-only history; an optional Circuit D gives per-payment, cryptographically-faithful disclosure without handing over the whole key. Spec'd in §4.7.

**The single seam they all agree on is §0.** It is frozen *before* any circuit compiles, exactly as Proven froze its seam after Spikes 0/1.

---

## 0. THE FROZEN SEAM v2 (resolve the eight-way fork BEFORE writing a constraint)

The audit's hardest-unsolved finding: *"Freezing ONE note/commitment/nullifier/leaf/node/fee/key schema that simultaneously satisfies all eight subsystems before the one-shot, cache-busting, multi-party Groth16 trusted setup runs."* This section does it. Every choice below is final; changing any one re-opens the ceremony and breaks Spike-1 byte-equality.

### 0.1 Note schema — FROZEN

| Object | Definition | Arity → T | Notes |
|---|---|---|---|
| `ak` (note owner pubkey) | `H([TAG_PK=1, ask])` | 2 → T=3 | reuse Proven `PubKey()` verbatim |
| `nk` (nullifier key) | `H([TAG_NK=7, ask])` | 2 → T=3 | NEW tag; value is shareable (FVK) |
| `commitment` (= tree leaf) | `H([TAG_CM=2, amount, ak, blinding, label])` | 5 → T=4 | **`label` is IN** — see 0.4 |
| `nullifier` | `H([TAG_NF=3, nk, leafIndex])` | 3 → T=4 | one formula, period |
| `node` (Merkle internal) | `Poseidon2_{T=3}([left, right])` | 2 → T=3 | **untagged HashLeftRight** — see 0.3 |
| `label` | `H([TAG_LABEL=8, scope, deposit_index])` | 3 → T=4 | set at deposit; MVP default |

**Domain tags (extends Proven's 1..6):** `TAG_PK=1, TAG_CM=2, TAG_NF=3, TAG_LEAF=4 (unused by wallet), TAG_NODE=5 (unused), TAG_RCPT=6, TAG_NK=7, TAG_LABEL=8, TAG_IVK=9, TAG_OVK=10` (off-circuit), and `TAG_DISC=11, TAG_ENC=12` reserved for the disclosure layer. New tags are pure domain separation and do not touch Proven's existing circuits.

### 0.2 Nullifier — FROZEN (resolves the THREE-way fork)

`nullifier = H([TAG_NF, nk, leafIndex])`, with `nk = H([TAG_NK, ask])`.

The transfer circuit MUST constrain, for each real input `i`:
- `ak_i === H([TAG_PK, ask_i])` (ownership),
- `nk_i === H([TAG_NK, ask_i])` (binds nk to the **same** ask — closes the free-choice-nk double-spend hole),
- `commitment_i === H([TAG_CM, amount_i, ak_i, blinding_i, label_i])` (opens the spent note with that `ak`),
- `nullifier_i === H([TAG_NF, nk_i, leafIndex_i])`,
- `leafIndex_i === Σ pathIndex_i[l]·2^l` (binds the index used in the nullifier to the actual path position — closes the index-desync griefing vector, exactly like `withdrawal.circom` lines 61–64).

This chain `ask → ak (opens note) → nk → nullifier(leafIndex)` is the **ownership-to-nullifier binding** the audit flagged as missing. Without it, an attacker mints a nullifier for a note they do not own, or two valid nullifiers for one note.

**Unlinkability:** `nullifier` reveals nothing about `commitment` (Poseidon2 preimage resistance; `nk` is secret). **Uniqueness:** `leafIndex` is append-only-unique, so `H([TAG_NF, nk, leafIndex])` is 1:1 with a spent note — this is also the entire Faerie-Gold defense (duplicate commitments at different indices yield different nullifiers, so both are independently spendable; no stuck funds). We **reject** Tornado-Nova's two-step `signature`/`nullifier` indirection: it exists to bind a commitment when there is no unique index in the leaf; we have a unique `leafIndex` in the nullifier, so the simpler formula is sound and cheaper.

### 0.3 Tree & leaf — FROZEN

- **Leaf = the bare `commitment`.** No `LeafHash`. (Proven's `leaf_hash` existed for sum-tree membership; the wallet's position-binding lives in the nullifier, per 0.2.)
- **Node hash = untagged `Poseidon2_{T=3}([left, right])`** (Tornado-Nova `HashLeftRight`). Inertness argument: tree-internal hashes are only ever compared to other tree hashes; the leaf layer is the already-`TAG_CM`-tagged commitment; no cross-domain preimage is ever compared. **Mandatory Spike 1b** re-validates circom ≡ `soroban-poseidon` ≡ host for *this exact* node hash before the ceremony (the existing Spike-1 only covered Proven's gadgets).
- **Plain incremental Merkle tree, depth `d = 20`** (≈1.05 M notes, Tornado-classic parity). On-chain: frontier (`filled_subtrees[d]`) + precomputed `zeros[d]` + a **64-root history ring**; incremental insert only, never full recompute.

### 0.4 Commitment arity / `label` — FROZEN as arity-5 (resolves the provenance fork the cheap way)

`label` is **in the commitment from day one**, even though MVP does not enforce provenance. Rationale: the perm cost of arity-5 vs arity-4 commitment is identical (5 inputs and 4 inputs both fill 2 absorb blocks at RATE 3), but the cost of *adding* `label` later is catastrophic — it changes the note format, the tree, discovery, and re-runs the ceremony. By freezing `label` in now and defaulting it (`label = H([TAG_LABEL, scope, deposit_index])` at deposit), enabling Privacy-Pools provenance later is **purely additive**: a separate ASP registry + a v2 `transact` that adds the association-membership constraint. The **note format, tree, discovery, and keys never churn** — only the circuit/VK does. We also bake **label-inheritance** into the transfer circuit from day one (`label_out_j === label_in_{sel_j}`, private selector) so taint-propagation needs no future note change. This is the best achievable "freeze once"; we state honestly that turning provenance *on* still re-runs the transfer ceremony.

### 0.5 Fee model — FROZEN (resolves the THREE-way fork)

ONE public-input layout. Fee, relayer, recipient, and both output ciphertexts live inside `extData` and are bound by `extDataHash` (a single public input). The contract recomputes `keccak256(extData) % r` and compares. Settlement:
- **Unshield (`publicAmount < 0`):** contract transfers `payout → recipient` and `fee → relayer`, both transparent USDC, both pinned by `extDataHash`.
- **Internal transfer (`publicAmount = 0`):** **MVP does not relay these for an in-band fee.** They are submitted by the user's passkey smart wallet, gasless via Launchtube. (Shielded fee-notes in a 2-out tx are deferred — there is no third output slot; see §7.)
- **Deposit (`publicAmount > 0`):** no fee; the depositor's funding account pays.

### 0.6 `publicAmount` signed encoding — FROZEN

`field_signed(v)`: if `v ≥ 0` → `v`; if `v < 0` → `r − |v|` (2's-complement mod `r`). Byte-identical in the witness builder and the contract. **Replace `i128_to_be_bytes32`** (which is non-negative-only — `v as u128` mis-encodes negatives) with `i128_to_fr_signed`. Range-check `|publicAmount| < 2^64` in-circuit. The conservation equation `Σ in + publicAmount === Σ out` is integer-exact because ≤2 inputs <2^64 plus a <2^64 signed delta keep every partial sum <2^66 ≪ r.

### 0.7 Public-input vector ORDER — FROZEN (resolves the circom outputs-first contradiction)

circom places **output** signals first in the public-signal vector, then declared public **inputs**. This is empirically confirmed in the live code: `withdrawal.circom` declares `public [accepted_root, withdraw_amount, recipientHash]` with `nullifier` as an *output*, and `lib.rs` `withdraw` pushes `[nullifier, accepted_root, withdraw_amount, recipientHash]` — **nullifier first.** Therefore the transfer circuit's 7 public signals are, in order:

```
[ nullifier[0], nullifier[1], outCommitment[0], outCommitment[1],   // OUTPUTS first
  root, publicAmount, extDataHash ]                                  // then INPUTS
```

The contract's `pubs.push_back(...)` sequence MUST match byte-for-byte. Getting this wrong silently yields an unverifiable VK. (The two ShieldPool component drafts disagreed on order; this is the binding one.)

### 0.8 Key hierarchy — FROZEN (resolves the raw-HKDF vs ask-hierarchy fork)

```
S_prf  = WebAuthn.PRF(credential, SALT0)              // 32B, biometric-gated, stable across synced devices
master = HKDF-Extract("veil-wallet-v1", S_prf [XOR Argon2id(pin) if 2FA])
ask    = HKDF-Expand(master,"spend",64) mod r         // ZK SPEND secret (Fr), device-only, in a Web Worker
ak     = H([TAG_PK, ask])                              // note owner / "privKey"≡ask everywhere
nk     = H([TAG_NK, ask])                              // nullifier key  (value = shareable for FVK)
ivk    = H([TAG_IVK, ak, nk]) mod q_x25519             // incoming view key (off-circuit scanning)
ovk    = HKDF-Expand(master,"ovk",32)                  // outgoing view key (symmetric)
sk_enc = clamp(HKDF(I2OSP(ivk),"note-enc-x25519",32)); pk_enc = X25519_base · sk_enc
addr   = bech32m("veil", 0x01 ‖ pk_enc(32) ‖ I2OSP(ak,32))   // shielded payment address / QR
```

`privKey` in any component spec is exactly `ask`. The "raw HKDF privKey fed straight to PubKey/Nullifier" path is subsumed. Reductions use 64 wide bytes mod the target modulus (never 32-byte truncation), keeping all field inputs canonical.

> **Everything below conforms to §0. Where a component design diverged, §0 wins.**

---

## 3. What we REUSE from Proven vs what we BUILD new

Veil starts at ~30%, not 0%, because the entire cryptographic spine is mainnet/testnet-validated (Spikes 0 and 1). The map:

### REUSE VERBATIM (already validated on real Stellar)
| Asset | File | Why it transfers unchanged |
|---|---|---|
| BLS12-381 Groth16 on-chain verify | `contracts/proven_pool/src/lib.rs::verify()` + `Groth16Vk` struct + 384 B proof serialization (G1 96B, G2 192B **c1-first**, Fr 32B BE) | Spike 0, measured ~40M instr. Feed it 7 public inputs instead of 4. |
| Poseidon2 circom ≡ soroban-poseidon ≡ host identity | `circuits/lib/poseidon2.circom` + `params.circom`; `prover-service/poseidon2.js` | Spike 1, bit-identical. All new hashes are new domain-tagged calls into the same permutation. |
| Note gadgets `PubKey()`, `Commitment()` (extend to arity-5), `RecipientCommit()` | `circuits/lib/note.circom` | Note algebra is the same family. |
| Range/bit gadgets `Num2Bits`, `RangeCheck(64)`, `LessEqThan`, `Boolean` | `circuits/lib/utils.circom` | The anti-mint / no-overdraw checks. |
| Merkle path-selection mux | `circuits/lib/merkle_sum.circom::MerkleSumPathVerifier` | Copy the `hL = cur + pathIndex·(sib−cur)` pattern; **drop the value/sum lane** → plain verifier. |
| Per-nullifier persistent storage | `DataKey::Nullifier(BytesN<32>) -> ()` | The "single Map bricks" lesson is already encoded. |
| USDC SAC custody | `token::Client` transfer/balance + `DataKey::Token` | Single-asset custody pattern, unchanged. |
| Event emission | `env.events().publish` (lib.rs:158,221) | Reused for the per-output `Note` announcement. |
| `recipientHashSq` non-malleability trick | `withdrawal.circom:79-80` | Becomes `extDataHashSq` — forces `extDataHash` into the constraint system. |
| snarkjs BLS12-381 Groth16 toolchain + ptau pipeline | `scripts/scale_setup.sh`, `circuits/build/*.ptau` | ptau is curve-universal; regenerate to the new circuit's power. |
| Proof→Soroban-args converter | `spike0/convert/convert.js` (`g1Hex/g2Hex/frHex`) | Port the 3 pure fns into the browser bundle (G2 is **c1-first**, not EIP-2537). |

### BUILD NEW
| Piece | What it is | Why Proven lacked it |
|---|---|---|
| `circuits/lib/merkle.circom` | plain arity-2 `HashLeftRight` + `MerkleProof(d)` | Proven's tree was a sum-tree, off-chain. |
| `circuits/lib/txnote.circom` | `nk`-binding + nullifier (per §0.2) | Proven had a single-secret nullifier. |
| `circuits/transfer.circom` | the 2-in/2-out join-split (per §4.1) | replaces `solvency.circom` + `withdrawal.circom`. |
| `ShieldPool` `transact()` + incremental tree | frontier + zeros + 64-root ring; on-chain insert | Proven only *stored* roots; it never inserted. |
| **on-chain `extDataHash` recompute** | `keccak256(extData)%r == extDataHash` | **fixes the live redirect bug** (lib.rs pushes `recipient_hash` but never checks it against the `recipient` Address). |
| `i128_to_fr_signed` | signed 2's-complement-mod-r encoder | the existing helper is non-negative-only. |
| Note encryption + discovery | X25519/HKDF/ChaCha20-Poly1305 + view-tag; indexer | Proven's notes were operator-built; no P2P delivery. |
| Passkey key hierarchy + secp256r1 outer auth + relayer | §0.8, §4.5, §4.6 | Proven used SEP-10 / local operator proving. |
| Per-circuit Groth16 ceremony (transfer; +disclosure if shipped) | fresh ≥3-party phase-2 | new circuit = new VK = new ceremony. |

### DELETE (not applicable to a funded-by-construction wallet)
Circuit A solvency sum-tree, `R≥S` cover-check, `post_epoch`, `deposit_acc_root` superset/completeness, reserve registry, `EpochRecord`, `claim_last_good_root`, `merkle_sum.circom`'s value lane. A wallet's conservation is **in-circuit per-tx** (`Σin + publicAmount = Σout`); the pool is funded by construction, so there is no operator and no solvency to attest. This deletes the entire flash-loan / under-reporting / equivocation attack class and replaces it with the canonical shielded-pool class (§5).

---

## 4. Each component, spec'd to build

### 4.1 The transfer circuit (`transfer.circom`, `Transfer(depth=20)`)

One join-split serving shield / unshield / internal-transfer via a signed `publicAmount`.

**PUBLIC (7 signals, order per §0.7):**
```
[ nullifier[0], nullifier[1], outCommitment[0], outCommitment[1], root, publicAmount, extDataHash ]
```
`root, publicAmount, extDataHash` are `signal input`; `nullifier[*]`, `outCommitment[*]` are `signal output` declared in `component main { public[...] }` in this exact order.

**PRIVATE:**
```
per input  i∈{0,1}:  ask_i, inAmount_i, inBlinding_i, inLabel_i, inLeafIndex_i, inPathElements_i[depth], inPathIndex_i[depth]
per output j∈{0,1}:  outAmount_j, outAk_j, outBlinding_j, outLabel_j
selector:            labelSel_j   (which input's label each output inherits)
```
`outAk[0]` = recipient's `ak` (slot 0), `outAk[1]` = sender's own `ak` (change). Both private; only the resulting commitment is public.

**CONSTRAINTS:**
1. **Ownership + opening + nullifier chain** (per §0.2), for each input.
2. **Membership, gated by `inAmount_i ≠ 0`** (`ForceEqualIfEnabled`): recompute root from `(commitment_i, inPathElements_i, inPathIndex_i)` using untagged `HashLeftRight`, assert `=== root` only when the input is real. Dummy inputs (`inAmount=0`) carry a fresh random blinding so their nullifier is unique and harmless; their path is ignored.
3. **Distinct nullifiers:** `(nullifier[0] − nullifier[1]) ≠ 0` via inverse witness — one note can't fill both input slots.
4. **Range:** `RangeCheck(64)` on every `inAmount`, every `outAmount`, and `|publicAmount|`.
5. **Conservation:** `inAmount[0] + inAmount[1] + publicAmount === outAmount[0] + outAmount[1]` over Fr (integer-exact, §0.6).
6. **Label inheritance:** `outLabel_j === inLabel_{labelSel_j}` (future-proofs provenance; MVP carries it inertly).
7. **extData binding:** `signal extDataHashSq <== extDataHash * extDataHash;` forces `extDataHash` non-malleably into the system. `extDataHash` is computed off-circuit as `keccak256(serialize(recipient, extAmount, relayer, fee, encOut[0], encOut[1])) % r` and recomputed on-chain.

**Constraint budget (240 constraints/Poseidon2 perm, validated against Proven's d2 r1cs):**
| Block | per-unit | count | subtotal |
|---|---|---|---|
| `ak` + `nk` (a2 each, ×2 perm? T=3=2perm) | ~480 | 2 in | 960 |
| Commitment in (a5, T=4, 2 blk) | ~480 | 2 in | 960 |
| Nullifier (a3, T=4) | ~480 | 2 in | 960 |
| MerkleProof d20 (20× HashLeftRight) | ~4800 | 2 in | 9600 |
| RangeCheck(64) in | 64 | 2 in | 128 |
| Num2Bits(20) idx + dummy gate | ~23 | 2 in | 46 |
| Commitment out (a5) | ~480 | 2 out | 960 |
| RangeCheck(64) out + label inherit | ~80 | 2 out | 160 |
| conservation + |publicAmount| + nf-distinct + extDataHashSq | — | — | ~120 |
| **TOTAL** | | | **≈ 15,000** |

Well under the ~100 k in-browser ceiling (~6–7× headroom). ptau power ≥ 2^15 (use 2^16 for margin). Depth 26 → ≈16.6 k; depth is not the bottleneck.

> **Ship 2-in/2-out fixed.** Larger join circuits (16-in/2-out consolidation) raise browser proving time; defer.

### 4.2 The contract (`ShieldPool`)

**Storage.** INSTANCE (one bundle, TTL-bumped each call): `Config{ token: Address(USDC SAC), vk: Groth16Vk, depth: u32 }`, `Tree{ filled_subtrees: Vec<BytesN<32>>[depth], zeros: Vec<BytesN<32>>[depth], next_index: u64, current_root: BytesN<32>, roots: Vec<BytesN<32>>[64], roots_head: u32 }`. PERSISTENT, one entry per nullifier: `DataKey::Nullifier(BytesN<32>) -> ()`. Commitments are **not** stored (the nullifier is index-bound; no dedup table needed). Ciphertexts are **never** stored — emitted in events only.

**TTL.** Instance: `extend_ttl(~30d)` each `transact`. Nullifiers: **PERSISTENT, never Temporary** (soundness-critical — Soroban *archives* not deletes persistent entries, so a spent-then-archived nullifier can never read back as absent; a Temporary entry is recreatable after expiry → silent double-spend). Bump nullifier TTL ~1yr on spend, but soundness does not depend on it.

**Entrypoints.**

`deposit(from, amount, ak, blinding, label, enc)` — **no proof, and sound** (Railgun shield): `from.require_auth()`; the **contract recomputes** `commitment = H([TAG_CM, amount, ak, blinding, label])` (value-binding is contract-enforced — never accept a pre-hashed commitment + claimed amount, that lets an attacker mint value); `token.transfer(from → self, amount)`; `insert_leaf(commitment)`; emit `Note`. Wallet uses a fresh `(ak, blinding)` per deposit to avoid clustering.

`transact(proof[a,b,c], root, publicAmount: i128, extDataHash, nullifiers:[BytesN<32>;2], outCommitments:[BytesN<32>;2], extData)` — checks-effects-interactions:
```
1  require root ∈ roots ring                               // tree-race tolerance
2  for nf in nullifiers: require !persistent.has(Nullifier(nf));  require nf0 != nf1
3  require keccak256(extData) % r == extDataHash            // recipient/fee/relayer/ciphertext binding (FIX)
   parse extData -> (recipient, extAmount, relayer, fee, encOut0, encOut1)
   require field_signed(publicAmount) consistent with extAmount, fee     // §0.6
4  pubs = [nf0, nf1, cm0, cm1, root, field_signed(publicAmount), extDataHash]   // §0.7 order
   require verify(&env, &vk, a, b, c, &pubs)                // reuse Proven verify() VERBATIM
5  for nf in nullifiers: persistent.set(Nullifier(nf), ()); bump TTL
   for cm in outCommitments: insert_leaf(cm)               // frontier update, push new root to ring
6  if publicAmount < 0 { token.transfer(self→recipient, payout); if fee>0 token.transfer(self→relayer, fee) }
   if publicAmount > 0 { /* deposit leg folded in: USDC already moved by caller */ }
7  for each output: emit Note{ leaf_index, commitment, eph_pub, view_tag, ciphertext }
```
Internal transfer = `publicAmount == 0`, no token movement; only nullifiers spent + commitments inserted + ciphertexts emitted — anonymity set grows with zero on-chain amount leakage.

**Incremental insert** (`tree_insert`): `O(depth)` frontier walk, `depth` node hashes per leaf, 2 leaves/`transact` = `2·depth` node hashes. Node hash = untagged `HashLeftRight` (§0.3).

**Budget.** Verify ~40M (re-measure at **7 public inputs** — the IC loop runs 7 `g1_mul`+`g1_add`, vs Proven's 4). Inserts: `2·depth` node hashes × (host perms/hash — **UNMEASURED, the binding variable**; measure in Spike 2). `keccak256(extData)%r` over ~kB ciphertext is non-trivial and must be counted. Ledger footprint per `transact`: instance(1) + 2 nullifier entries + ~2–3 SAC entries ≈ 6 entries ≪ ~200 cap; **CPU/write-bytes, not entry count, is the constraint.** At `d=20`, model total ≈ 44–52M; fits 400M mainnet trivially, ~50% of testnet 100M. If the instance bundle (frontier+zeros+64-root ring) approaches the size ceiling at larger depth, split the roots ring into its own persistent entry (+1 footprint entry).

### 4.3 Note discovery / indexer

**Per-output announcement (event):** `Note{ commitment: BytesN<32>, leaf_index: u64, eph_pub: BytesN<32> (R), view_tag: u8, ct: Bytes(~80B) }`.

**ECIES payload** (noble-curves X25519, noble-hashes HKDF-SHA256, ChaCha20-Poly1305):
- sender: ephemeral `(r,R)`; `s = X25519(r, pk_enc)`; `okm = HKDF(ikm=s, salt=R, info="veil-note-v1", 33)`; `K_enc = okm[0..32]`; `view_tag = okm[32]`; `ct = seal(K_enc, nonce=0, plaintext, AAD = commitment‖leaf_index)`.
- plaintext (≈48–64B): `amount(u64) ‖ ak(32) ‖ blinding(32) ‖ label(32) ‖ [memo]`.
- recipient: `s = X25519(sk_enc, R)`; recompute `okm`; **if `okm[32] != view_tag` SKIP** (255/256 rejected, no AEAD work); else `open` with the AAD; then **recompute `commitment' = H([TAG_CM, amount, ak, blinding, label])` and assert `== on-chain commitment at leaf_index`** (binds the sender to a real, spendable note — a malicious sender cannot make you "see" a lie). `nonce=0` is safe because `K_enc` is unique per output (fresh `r`); `R` is mixed into the HKDF salt.

**The load-bearing caveat (most-gotten-wrong):** `view_tag` derives from the per-note ephemeral secret, so it is a **client-side decryption accelerator only** — the indexer **cannot** use it to serve "just your notes." Server-side filtering would require a static/sequential tag (deferred; see §7). Do not promise tag-filtering on the view-tag.

**Indexer.** Ingest `Note`/`Nullify` events via `getEvents` (continuous, append-only persisted copy — RPC retention is bounded). Mirror the commitment Merkle tree server-side (reuse Proven's `buildSumTree`/`authPath` as a plain-tree variant). Serve `GET /notes?since=`, `GET /merkle/path?leaf_index=`, `GET /merkle/root`, `GET /nullifiers?since=`, `SSE /subscribe`. **Untrusted for correctness:** the client re-hashes every returned path to the root and compares against the **on-chain** root read, and recomputes every decrypted commitment — so a lying indexer is *caught*; it can only **withhold** (availability), mitigated by self-host + multi-indexer + periodic full re-scan. **Coarse Web Push** by default ("new pool activity"), so no per-user fingerprint leaks to the push service.

**New-device recovery:** same passkey re-derives `ask, ivk`; one full baseline scan from genesis (view-tag filter + trial-decrypt) reconstructs the whole wallet — no backup file, no seed phrase. This is the indexer's reason to exist.

### 4.4 In-browser proving

Pipeline: WebAuthn PRF → key hierarchy (§0.8) → witness build (bundled `proven.js`+`poseidon2.js`; **inline the `params.circom` RC constants** to drop the Node `fs` dependency) → circom WASM witness calculator (compiled `--prime bls12381`) in a Web Worker → `snarkjs.groth16.prove(zkey, wtns)` over `SharedArrayBuffer` (threads = `min(hardwareConcurrency, 8)`) → format with ported `convert.js` (G2 **c1-first**) → submit.

**Cross-origin isolation is mandatory:** serve app + workers + CDN assets with `COOP: same-origin`, `COEP: require-corp`, and `CORP: cross-origin` on the zkey/wasm — without it `SharedArrayBuffer` is unavailable, snarkjs falls to single-thread, and iOS Safari (SAB only under COI since 15.2) can't prove at all.

**Proving time (BLS12-381 ~1.5–2× BN254; ~15k constraints):** desktop 8-thread ~2–4 s; Android flagship ~8–15 s; iOS A-series ~10–25 s (OOM risk on low-RAM iPhones from the ~35–45 MB zkey + ffjavascript buffers). Web-first is viable — same UX band as a 3-D-Secure challenge. Hide latency: warm workers + stream/decompress zkey on wallet open, pre-build witness during the review screen, determinate progress bar.

**zkey hosting:** ~35–45 MB brotli on CDN, filename = ceremony-transcript hash (auto cache-bust), streamed with a byte-progress bar, cached in **IndexedDB** keyed by ceremony hash (avoids Safari Cache quota quirks). One-time per device.

**Negative finding — rapidsnark does NOT apply:** rapidsnark's asm fast path is **BN254-only**; our verifier is BLS12-381 (locked by Stellar host fns). The standard "use rapidsnark for 10× mobile speedup" is unavailable. WebGPU BLS12-381 MSM is bleeding-edge and unnecessary at ≤50k constraints — ship snarkjs WASM, gate WebGPU behind a post-hackathon flag.

### 4.5 Passkey keys

Root secret = WebAuthn PRF (CTAP2 hmac-secret), `SALT0 = SHA256("veil/prf/v1")`; optional `Argon2id(pin)` folded into IKM as 2FA so cloud compromise alone ≠ funds. Hierarchy per §0.8. The **three-key split:**
- **Spend** `{ask}` — never leaves device (Web Worker, zeroized on lock); sole key satisfying the transfer circuit; derives everything.
- **Incoming-view** `{ivk → sk_enc}` (+`ak`) — handed to the indexer; trial-decrypts incoming notes, reads `(amount, blinding)`, confirms inclusion. Preimage resistance ⇒ `ivk` cannot yield `nk` or `ask` ⇒ indexer sees money-in but **cannot compute nullifiers (no spend graph) and cannot send.**
- **Full-view** `{ak, nk, ovk}` — handed to an auditor; derives `ivk` (incoming), uses `nk` to recompute nullifiers (detect spends), `ovk` to decrypt sender-side out-ciphertexts (outgoing). Full graph, **no `ask` ⇒ cannot move a cent.**

**Two-layer signing (resolves the atomicity trap):** there is no single WebAuthn call that both yields the PRF value and signs the final tx hash (the tx embeds the proof, which needs the PRF). So: **1 PRF gesture at unlock** reconstitutes `ask/nk/ivk/ovk` into a Worker; then per payment, build the inner proof from cached `ask`, and **1 secp256r1 gesture** signs the outer Soroban tx (or, for relayed unshields, no outer signature at all — the proof is the authority). Launchtube pays the XLM fee.

**Recovery (two planes):** OUTER — passkey smart-wallet M-of-N guardian signer rotation (timelock). INNER — Tier0 passkey cloud-sync re-derives `ask` (happy path, seedless); Tier1 PRF-wrapped backup in WebAuthn `largeBlob`; Tier2 Shamir-split AES-GCM key bundle across guardians for cloud/PRF loss, then **rotate keys (sweep notes to a new `ask`)** to invalidate the exposed backup. Moving shielded notes needs `ask`, so Plane B is mandatory for funds.

### 4.6 Relayer

**Structural fact:** `transact` has **no `require_auth`** — the Groth16 proof + one-time nullifier are the sole authorization. The relayer is a pure broadcaster + XLM fee-payer, not a meta-tx co-signer (simpler than EVM/Tornado relaying). The fee is bound inside `extDataHash` (§0.5).

**Flow:** (1) browser proves locally; (2) POST `{proof, root, publicAmount, extDataHash, nullifiers, outCommitments, extData}` over HTTPS (ideally Tor/VPN); (3) relayer **preflight-simulates** (`simulateTransaction` runs the ~40M verify + nullifier-unseen checks at zero on-chain cost — junk proofs cost the relayer only local CPU, anti-DoS, and return the footprint/resource fee); (4) relayer builds the `InvokeHostFunctionOp` with **itself as source**, signs, submits (own XLM or via Launchtube); (5) `payout → recipient`, `fee → relayer`, atomically. The user never held XLM or had a funded account.

**Anti-front-run:** `extDataHash` binds `relayer` + `recipient`, so a copied mempool proof reverts for any other submitter (and Stellar has no public mempool fee-auction; ~5 s finality shrinks the window). Re-submission to multiple relayers is safe — the nullifier is spent only when a tx lands; the rest fail `NullifierUsed` in simulation, costing relayers nothing. **Inventory:** the relayer collects USDC fees and rebalances to XLM via a **separate classic SDEX op** (Soroban can't path-pay/SDEX in-contract); it must hold XLM working capital and size `fee ≥ worst-case resource fee + simulate→inclusion margin`. **Liveness:** a censoring relayer forgoes its fee; provide a self-relay fallback (user submits their own `transact` paying XLM) so censorship is recoverable, not preventable.

### 4.7 Disclosure

Three composable tiers, all opt-in, none a protocol requirement:
1. **Viewing-key reveal** — hand an auditor `ivk` (incoming) and/or full `{ak, nk, ovk}` (full graph). Read-only; never enables spending. Off-chain, zero public metadata.
2. **Per-payment ZK disclosure (Circuit D, optional second circuit)** — reveal `(amount, ak, blinding, label)` for ONE on-chain `note_commitment` to a named auditor: in-circuit assert `H([TAG_CM, amount, ak, blinding, label]) === note_commitment` (provably faithful — not a self-attested CSV), prove ownership (`ak === H([TAG_PK, ask])`, `ask` stays private), and encrypt the opening to the auditor's key (Jubjub ECDH + Poseidon2 counter-mode, or a pre-shared-secret fallback for MVP). Fresh ephemeral per disclosure ⇒ reveals exactly that one note. Default delivery off-chain; optional `record_disclosure` anchors a `disclosure_tag` for non-repudiation (leaks that a disclosure occurred — keep opt-in).
3. **Provenance / Privacy-Pools** (deferred, enabled by the `label` we froze in §0.4) — prove spent funds originate from an approved association set at the unshield boundary. Additive: ASP registry + a v2 transfer ceremony; **no note/tree/discovery/key churn.**

**Honest limit:** faithfulness ≠ completeness. Tier 2 proves *what is shown is true*, not *that everything was shown*; completeness needs Tier 1's full-view key. State this (the Zcash payment-disclosure caveat).

---

## 5. Security model

### Attack → defense

| Attack | Defense (concrete, in this design) |
|---|---|
| **Double-spend** | Global persistent `DataKey::Nullifier(BytesN<32>)` (per-key, not a Map). Nullifier epoch-independent ⇒ a note spends once, ever. Checked step 2, written step 5, same tx. |
| **One note in both input slots** | In-circuit `nf0 ≠ nf1` + contract `nf0 != nf1`. |
| **Mint-from-nothing (value/field-wrap)** | `Num2Bits(64)` on every amount + `|publicAmount|`; conservation with partial sums <2^66 ≪ r ⇒ Fr add = integer add. |
| **Mint-from-nothing (proof forgery)** | Groth16 soundness ⇒ rests entirely on the trusted setup (see below). The single catastrophic mint vector once value is constrained. |
| **Mint via fake nullifier for a note you don't own** | Ownership-to-nullifier chain `ask → ak (opens note) → nk → nullifier(leafIndex)` (§0.2). |
| **Free-choice `nk` → two valid nullifiers/note** | In-circuit `nk === H([TAG_NK, ask])`. |
| **Index desync (claimed leafIndex ≠ path position)** | `leafIndex === Σ pathIndex·2^l`. |
| **Faerie-Gold / duplicate commitment** | Nullifier binds unique append-only `leafIndex` ⇒ dup commitments at different indices → different nullifiers → both spendable. No stuck funds. |
| **Recipient redirect** | `extDataHash` binds `recipient`; **contract recomputes** `keccak256(extData)%r` (FIXES the live lib.rs gap where `recipient_hash` is pushed but never checked against the `recipient` Address). |
| **Fee griefing / theft / front-run** | `fee` + `relayer` inside `extDataHash` and conservation; copied proof reverts for any other submitter. |
| **Ciphertext-strip griefing** | `encOut[0..1]` inside `extDataHash` ⇒ relayer must post the exact committed ciphertexts. |
| **Replay** | Bound to `extDataHash`; nullifier rejected once seen. |
| **Tree-root race (concurrent inserts)** | 64-root history ring; any recent root verifies. |
| **Nullifier storage archival re-spend** | Nullifiers PERSISTENT, never Temporary. |
| **Dummy-input abuse** | Membership gated by `inAmount≠0` (`ForceEqualIfEnabled`) + fresh random blinding on 0-amount inputs + `nf0≠nf1`. |
| **Trusted-setup toxic waste** | Per-circuit ≥3-party phase-2 MPC, public transcript, 1-of-n-honest, beacon-finalized; on-chain VK byte-verified vs transcript. Leak ⇒ unlimited mint, so a **contract-enforced mainnet USDC cap** holds until the ceremony finalizes. |
| **Privacy: amount/denomination fingerprint** | Arbitrary-amount UTXO join-split ⇒ no fixed denominations to bucket; relayer batching + non-round change at the boundary. |
| **Privacy: timing/IP** | Tor/Nym + randomized delay + coarse push; relayer-cluster effect *grows* the anonymity set. (Content privacy ≠ metadata privacy — stated honestly.) |
| **Privacy: view-key forward secrecy** | `ivk` compromise de-anonymizes all incoming (cannot spend); treat as sensitive, document rotation. |
| **Key/seed compromise** | No seed phrase; `ask` device-only in a Worker; 2FA PIN fold; smart-wallet limits + guardian recovery. |
| **USDC issuer clawback/freeze** | Inherent single-point-of-trust on regulated USDC; a clawback only ever *reverts* a transfer (never over-pays) → graceful. Document on the user risk page; do not engineer around it. |

### Pre-mainnet checklist (all must pass before lifting USDC caps)
1. Real **≥3-party** Groth16 phase-2 ceremony for `transact` (and Circuit D if shipped); transcript published; on-chain VK byte-matches output. Until then, contract-enforced small mainnet cap.
2. Negative test suite *fails to prove / reverts*: mint-via-conservation-break, field-wrap, cross-tx double-spend (`NullifierUsed`), same-note-twice (distinct-nullifier), recipient-swap (`extDataHash`), fee-inflation, ciphertext-strip, stale-root (`not in ring`), copied-proof-different-relayer, fake-nullifier-no-ownership.
3. **Spike 1b:** re-prove circom ≡ soroban-poseidon ≡ host for the untagged `HashLeftRight` node AND the arity-5 commitment.
4. ✅ Re-measure `transact` verify cpu_insns **at 7 public inputs** + measured per-perm host cost (Spike 2). DONE: per-perm = 1.86M; cap = **600M** (not 100M); d=20 transact ≈ 122M, PASSES with ~5× headroom.
5. Root-ring depth (64) survives expected concurrent-insert bursts vs ~5 s finality.
6. Nullifiers per-key PERSISTENT with correct TTL; a spent nullifier can never expire and re-enable a double-spend.
7. `extDataHash` domain-separated and includes recipient, extAmount, relayer, fee, AND both ciphertexts; contract recompute unit-tested vs the prover's hash.
8. USDC SAC id resolves on mainnet; pool holds USDC (no `AUTH_REQUIRED` block); issuer clawback/freeze exposure documented.
9. Self-relay fallback works (censorship recoverable).
10. Viewing-key separation audited: a leaked `ivk`/FVK cannot spend; PRF salts distinct + domain-separated.

---

## 6. The gated build order (spikes first)

Like Proven's Spike 0/1, run the make-or-break experiments **before** committing to the freeze. Each spike has a binary pass/fail.

**Spike 1b — Poseidon2 equivalence for the NEW gadgets (½ day).** Re-prove circom ≡ `soroban-poseidon` ≡ on-chain host for: untagged `HashLeftRight([L,R])`, the arity-5 commitment, and `H([TAG_NF, nk, leafIndex])`. *Fail ⇒ the tagged/untagged or arity choice is wrong; fix the freeze before the ceremony.* Output: matching test vectors.

**Spike 2 — On-chain Merkle-insert + verify cost. ✅ DONE — PASS (2026-06-26).** Measured via the Soroban budget meter on the COMPILED WASM (real on-chain cpu_insns), reusing soroban-poseidon `poseidon2_hash::<3,Bls12381Fr>`:
- **Per node-hash (t=3, 2 inputs, 1 perm, incl. param fetch + framing): 1.86M cpu_insns** — perfectly linear (n=10/20/40/80 all yield 1,860,375/hash).
- **Per arity-5 commitment (t=4, 5 inputs, 2 perms): 3.41M cpu_insns.**
- **Mem: ~3.97MB at 40 hashes (cap 40MB) — not the constraint.**
- **CRITICAL CORRECTION: Soroban mainnet per-tx CPU cap = `600,000,000` (600M), NOT 100M** (verified in `soroban-sdk 26.1.0` `InvocationResourceLimits::mainnet().instructions`). The 100M figure used throughout this bible is stale.
- **Verdict @ d=20:** verify@7 ≈ 43M + worst-case naive `2·20`=40 node-hashes (74M) + keccak/nullifier/settle (~5M) ≈ **122M ≈ 20% of the 600M budget — PASSES with ~5× headroom.** Depth 20 holds (≈1.05M notes); batched 2-leaf subtree insert (≈37M) is optional, not required. Even d=32 (≈162M) fits.

**Spike 3 — Browser proving time (1 day).** Compile `transfer.circom`, run `snarkjs.groth16.prove` in-browser (COI on, Web Workers, SAB) on a real Android mid-range + an A15-class iPhone. Confirm < ~25 s mobile and no OOM with the real ~40 MB zkey. *Fail ⇒ cap depth toward 16–18, cap thread count, or trim constraints.* Output: device-matrix latency + peak WASM memory.

**Spike 4 — Passkey PRF cross-device key (½ day).** Confirm `prf.enabled` at `create()`, a stable identical hmac-secret across **synced** passkeys on the target matrix (iCloud Keychain: expected yes; Google Password Manager 2026: **verify** — historically the weak point), and HKDF→Fr reconstitutes the same `ask` on a second device. *Fail ⇒ Android falls back to Tier2 guardian-only recovery; feature-detect and degrade gracefully.* Output: PRF support matrix.

**Then, only after spikes pass, the component build order (dependency + risk):**

- **M1 — Freeze the seam (§0) into `docs/SEAM_v2.md`.** No circuit compiles before this is written.
- **M2 — `transfer.circom`** with all §4.1 constraints; unit-test the negative suite *fails to prove*. No contract yet.
- **M3 — `ShieldPool` `deposit` + incremental tree + root ring** (contract recomputes commitment). Test inserts + root history.
- **M4 — `transact` entrypoint:** nullifier set, `extDataHash` recompute (**fixes the redirect bug**), `i128_to_fr_signed`, settlement. Test the full negative suite *reverts*.
- **M5 — Real ≥3-party ceremony** for `transact`; deploy VK; byte-verify vs transcript.
- **M6 — In-browser prover** (COI page, Worker harness, IndexedDB zkey cache, progress UI) + `convert.js` port.
- **M7 — Passkey key hierarchy** + secp256r1 outer auth + Launchtube relayer (preflight→submit).
- **M8 — Note encryption + indexer** (getEvents ingest, Merkle mirror, `/notes` `/merkle/path`, coarse push, new-device scan).
- **M9 — Demo polish + honest write-up** (cite Tornado-Nova/Railgun/Zcash/Privacy-Pools as baselines; state residual trust verbatim).

---

## 7. MVP scope

**Ship first (a cracked dev's v1):**
- Web wallet (PWA, COI-served).
- 2-in/2-out **private USDC send** (internal transfer, `publicAmount=0`) + shield (`deposit`) + unshield (`publicAmount<0`, relayed).
- **In-browser proof** (snarkjs BLS12-381, single transfer circuit).
- **Passkey login**, no seed phrase (PRF → key hierarchy; Tier0 cloud-sync recovery).
- **Basic indexer** (single hosted, getEvents + Merkle mirror + view-tag trial-decrypt; client re-verifies paths against chain).
- **Relayer** for the unshield path (single honest-but-curious, Launchtube-backed, transparent fee bound in proof).
- Viewing-key reveal as the disclosure MVP (hand `ivk`/FVK to an auditor).

**Deferred (post-hackathon):**
- **Decentralized relayer set** + Tor/Nym mixnet submission (v1 = single relayer + optional client Tor).
- **Shielded fee-notes** for internal transfers (needs a 3rd output / join-split width; MVP uses passkey-smart-wallet gasless submit instead).
- **Pay-by-@handle** (SEP-2 federation `stellar_meta_address` field + on-chain `HandleRegistry`).
- **Sequential-DH tags** for server-side filtering of repeat counterparties.
- **Provenance / Privacy-Pools** (the `label` is already frozen in; v2 transfer ceremony enables it).
- **Per-payment ZK disclosure (Circuit D)** with real Jubjub ECDH (MVP = viewing-key reveal or pre-shared-secret).
- **Mobile native**, WebGPU prover acceleration, N-in/M-out consolidation, diversified/stealth per-payment addresses.

---

## 8. Honest hard parts

1. **Note-discovery metadata.** Content is encrypted, but a hosted indexer still sees announcement timing, count, and the scanner's IP — transaction-graph metadata. The `view_tag` is a *client-side* accelerator only and cannot give private server-side filtering; the sequential-DH fast-path links one sender↔recipient stream to the indexer. **Mitigation:** self-host fallback + multi-indexer cross-check; coarse-only push; full-rescan is always possible; PIR/oblivious-sync is the honest v2 research item. **We do not claim metadata privacy in v1 — only content privacy and sender↔deposit unlinkability (which the crypto guarantees regardless of the indexer).**

2. **Anonymity-set cold-start.** Early adopters have a small set; this is true of every pool (Tornado/Railgun/Zcash). **Mitigation:** seed pool liquidity; encourage `publicAmount=0` internal transfers (they enlarge the set with zero on-chain amount signal); arbitrary amounts remove the denomination-bucket leak that fixed-denomination pools suffer. State the weakness openly.

3. **Relayer network privacy.** The ZK layer hides withdraw↔deposit linkage but **not** the submitter's IP↔(recipient, amount, time). **Mitigation:** Tor/VPN in v1, randomized batching, rounded fee tiers; decentralized broadcaster set + mixnet at scale; the relayer-cluster effect is privacy-*positive* (more users per source account = bigger set). Honestly: without Tor, a v1 relayer learns IP↔exit. Say so in the demo.

4. **Trusted setup.** Groth16 needs a per-circuit phase-2 ceremony; a 1-of-1 setup is forgeable = unlimited mint. **Mitigation:** reuse a BLS12-381 phase-1 (Zcash Sapling Powers-of-Tau), run a real **≥8-contributor** browser phase-2 (snarkjs `zkey contribute`) finalized with a public beacon, publish the transcript, `zkey verify` it, and **contract-enforce a small mainnet USDC cap** until it finalizes. Re-running on any circuit edit (and the cache-busting zkey hash) is a hard operational cost — which is exactly why §0 freezes the schema *once*, before the ceremony.

5. **The meta-hard part (the audit's verdict, owned).** The genuinely hard thing is not any single subsystem — it is that the discovery layer, the disclosure/provenance layer, the key hierarchy with nullifier-key separation, and the join-split circuit each pull the note schema in an incompatible direction, and they must be reconciled into a single frozen seam **before a single constraint is written**, because every one of those choices lives in the witness/commitment/tree algebra and any change re-compiles the circuit, invalidates the zkey + ceremony, and breaks Spike-1 byte-equality. **§0 of this bible is that reconciliation.** Build §0 first; treat it as frozen; everything else is downstream.

6. **Residual single-points-of-trust we do not pretend away.** Passkey-sync custody (Apple/Google are de-facto root custodians of `ask` after a biometric on a synced device — mitigated by the 2FA PIN fold + smart-wallet spending limits + guardian recovery + a device-bound hardware-key option for whales); and the USDC issuer's clawback/freeze power (inherent to regulated USDC; degrades gracefully, documented on the risk page).

---

### Repo skeleton
```
veil/
├── docs/SEAM_v2.md            # §0 — the frozen seam (write FIRST)
├── circuits/
│   ├── lib/{poseidon2,params,utils,note}.circom   # REUSE (note→arity-5 commitment)
│   ├── lib/merkle.circom       # NEW plain HashLeftRight + MerkleProof(d)
│   ├── lib/txnote.circom       # NEW nk-binding + nullifier
│   ├── transfer.circom         # NEW 2-in/2-out join-split (the workhorse)
│   ├── disclosure.circom       # NEW (optional, Circuit D)
│   └── test/attack_*.test      # negative suite (§5 checklist #2)
├── contracts/shield_pool/src/
│   ├── lib.rs                  # transact/deposit; REUSE verify(),Groth16Vk,Nullifier,token custody
│   ├── merkle.rs               # NEW frontier+zeros incremental insert (never full recompute)
│   └── encode.rs               # NEW i128_to_fr_signed (replaces i128_to_be_bytes32)
├── prover-web/                 # COI page, Web Worker harness, IndexedDB zkey cache, convert.js
├── keys/                       # WebAuthn PRF → hierarchy; secp256r1 smart-wallet; recovery
├── relayer/                    # preflight simulate → Launchtube submit → SDEX rebalance
├── indexer/                    # getEvents ingest, Merkle mirror, /notes /merkle/path, coarse push
└── scripts/{spike1b,spike2,spike3,spike4}.sh, ceremony/
```

**Relevant source paths (absolute):** `C:\Users\USER\stellar-proven\BUILD_BIBLE.md`, `C:\Users\USER\stellar-proven\docs\SEAM.md`, `C:\Users\USER\stellar-proven\contracts\proven_pool\src\lib.rs` (reuse `verify()`/`Groth16Vk`/`DataKey::Nullifier`; note the live redirect gap at lines 195–220 — `recipient_hash` pushed but never recomputed), `C:\Users\USER\stellar-proven\circuits\lib\note.circom` (extend `Commitment()` to arity-5), `C:\Users\USER\stellar-proven\circuits\withdrawal.circom` (confirms outputs-first public ordering and the `recipientHashSq` trick), `C:\Users\USER\stellar-proven\circuits\lib\merkle_sum.circom` (strip the value lane), `C:\Users\USER\stellar-proven\prover-service\{proven.js,poseidon2.js}`, `C:\Users\USER\stellar-proven\spike0\convert\convert.js`.