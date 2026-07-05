<div align="center">

# Veil — fully-shielded payments on Stellar

**A non-custodial Stellar wallet where balances and payments are private by construction.**
Funds live inside a Soroban contract as encrypted UTXO "notes"; every payment is a
client-side zero-knowledge proof that Stellar validators verify on-chain.

![Stellar](https://img.shields.io/badge/Stellar-mainnet-000000)
![Soroban](https://img.shields.io/badge/Soroban-Rust-583FBC)
![ZK](https://img.shields.io/badge/Groth16-BLS12--381-C9A34E)
![Poseidon2](https://img.shields.io/badge/Poseidon2-CAP--0075-8A6DFF)
![Prover](https://img.shields.io/badge/proving-client--side-2E9E6B)
![License](https://img.shields.io/badge/license-MIT-3FA34D)

### ▶ Watch the demo

<a href="https://youtu.be/iDdv2Bkj904"><img src="https://img.youtube.com/vi/iDdv2Bkj904/maxresdefault.jpg" width="680" alt="Veil — watch the demo on YouTube"></a>

</div>

> **Honest framing up front.** Veil is a Tornado-Nova / Railgun–class shielded UTXO pool
> retargeted to Poseidon2-over-BLS12-381 on Soroban. It is *not* a new SNARK — the
> contribution is the **integration and the Stellar-native surface**: cheap on-chain
> BLS12-381 + Poseidon2, regulated-asset (USDC) SAC custody, a real trusted-setup ceremony,
> client-side proving, and a full consumer wallet — private send, swap, on-ramp, earn,
> borrow, and cross-chain bridge — all built on one shielded pool with **zero per-feature
> contract changes**.

---

## Table of contents

- [What's live](#whats-live)
- [Architecture](#architecture)
- [How the shielded core works](#how-the-shielded-core-works)
- [The disposable-burner pattern](#the-disposable-burner-pattern)
- [Feature deep dives](#feature-deep-dives)
  - [1. Private send](#1-private-send)
  - [2. Private swap](#2-private-swap)
  - [3. Shield a token (on-ramp)](#3-shield-a-token-on-ramp)
  - [4. Earn](#4-earn)
  - [5. Borrow](#5-borrow)
  - [6. Bridge](#6-bridge)
- [Unlinkability, demonstrated on-chain](#unlinkability-demonstrated-on-chain)
- [On-chain testing evidence](#on-chain-testing-evidence)
- [Privacy model](#privacy-model)
- [Smart contract deep dive](#smart-contract-deep-dive)
- [The ZK circuit](#the-zk-circuit)
- [Trusted setup](#trusted-setup)
- [Tech stack](#tech-stack)
- [Directory structure](#directory-structure)
- [Run it locally](#run-it-locally)
- [Status & honest limits](#status--honest-limits)
- [License](#license)

---

## What's live

A real client-generated **2-in/2-out Groth16 proof was verified by mainnet validators** — the
on-chain Poseidon2 Merkle tree reproduced the circuit's root byte-for-byte, and both nullifiers
were spent. Every feature below has been exercised end-to-end on mainnet
([full transaction log](#on-chain-testing-evidence) — 30+ real transactions).

| Vault | Asset | Contract |
|---|---|---|
| **XLM** | native | [`CCNKEPPT…BZD2`](https://stellar.expert/explorer/public/contract/CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2) |
| **USDC** | `GA5ZSEJY…` (Circle) | [`CANNERRP…XX2HS`](https://stellar.expert/explorer/public/contract/CANNERRPWTOQCGSLQKNP7RKQGK7ILFKFVKTNZ4HFOKUCKTET5HCXX2HS) |

---

## Architecture

Everything that touches a secret runs **on the user's device**. The chain sees only
proofs and ciphertexts; the relayer pays gas but cannot move funds; the indexer only mirrors
public events.

```mermaid
flowchart TB
    subgraph device["User device — browser"]
        keys["Passkey / WebAuthn PRF → seed<br/>ask · ak · nk · encKey · Stellar G"]
        prover["snarkjs Groth16 prover<br/>transfer.wasm + zkey"]
        notes["Note store, UTXOs · trial-decrypt"]
    end
    subgraph offchain["Off-chain services — local Node"]
        relayer["Relayer :8790<br/>pays gas · cannot redirect"]
        indexer["Indexer :8792 / 3<br/>mirrors note events"]
    end
    subgraph chain["Stellar mainnet — Soroban"]
        pool["ShieldPool contract<br/>Merkle tree · nullifiers · Groth16 verify"]
        defi["Stellar DEX · Blend V2 · NEAR Intents"]
    end
    keys --> prover
    prover --> relayer
    relayer --> pool
    pool --> indexer
    indexer --> notes
    notes --> defi
```

**Data flow.** Keys seal a proof on-device → the **relayer** submits it and pays gas (but
cannot redirect) → **ShieldPool** verifies and settles → the **indexer** mirrors the resulting
note events → your wallet trial-decrypts them; burner accounts drive the DeFi/bridge legs.

**Trust model.** `transact` has *no* `require_auth` — the proof and the nullifiers **are** the
authorization. The recipient/fee are keccak-bound into the proof (`extDataHash`), so the
relayer can pay gas or refuse, but can never redirect funds or change amounts, and can only
call an allow-listed vault. The verifying key is **write-once**: not even the admin can forge
proofs or move user funds.

---

## How the shielded core works

A **note** is a UTXO: `(amount, ak, blinding, label)`. Its commitment
`H([TAG_CM, amount, ak, blinding, label])` is a leaf in an append-only, depth-20 Poseidon2
Merkle tree. Spending is a **2-in / 2-out join-split** proved in the browser.

```mermaid
flowchart LR
    in0["note in-0"] --> js{{"join-split proof<br/>Groth16 / BLS12-381"}}
    in1["note in-1"] --> js
    js --> out0["note out-0"]
    js --> out1["note out-1"]
    js --> settle["on-chain settle<br/>publicAmount: +shield / 0 transfer / −unshield"]
```

The proof simultaneously guarantees: **ownership** (`ask → ak → nk`), **membership** in the
tree, **value conservation** (`Σin + publicAmount = Σout`, every amount 64-bit range-checked),
and **well-formed, distinct nullifiers** — so nothing can be minted, stolen, or double-spent.

The chain only ever learns **seven numbers** — never who, how much, or which notes were spent:

```
[ nullifier₀ , nullifier₁ , commitment₀ , commitment₁ , root , publicAmount , extDataHash ]
```

- **`publicAmount` sign is the operation:** `> 0` shield (deposit), `= 0` private transfer,
  `< 0` unshield (withdraw).
- **Verify on-chain:** `ShieldPool::transact` checks the root is in a 64-deep history ring,
  the nullifiers are unspent and distinct, recomputes `keccak256(extData) mod r`, runs the
  BLS12-381 pairing check, spends the nullifiers, inserts the two output commitments, and
  settles `publicAmount`.
- **Receive:** each note's plaintext is X25519 + AES-256-GCM encrypted to the recipient's
  viewing key and emitted on-chain; wallets **trial-decrypt** `note` events to find their own.
- **Login:** a passkey (WebAuthn PRF) or a 24-word phrase yields one 32-byte seed that
  deterministically derives *both* a private `veil1…` identity and a public Stellar `G…`
  account. Nothing is stored server-side.

---

## The disposable-burner pattern

Every feature past a plain send reuses **one move**: a fresh, single-use **burner** Stellar
account, sponsored by the relayer via CAP-0033 (it holds zero XLM of its own). The ZK-unshield
funds the burner *before* it touches the outside world — severing the link to your identity —
and proceeds are re-shielded back to you. The burner is then merged away.

```mermaid
sequenceDiagram
    participant U as You (shielded)
    participant P as ShieldPool
    participant R as Relayer (sponsor)
    participant B as Burner (one-time)
    participant X as DeFi / bridge / DEX

    R->>B: sponsor account + trustlines (CAP-0033)
    U->>P: unshield (ZK proof)
    P->>B: pay funds to burner   ← the unlinkability cut
    B->>X: swap / supply / borrow / bridge
    X->>B: proceeds
    B->>P: re-shield as a new note (owned by you)
    B->>R: merge & close (reserves returned)
```

Because the burner is funded by the **pool** (not your account), the on-chain graph is
`pool → burner → action`. There is no edge from your identity to the destination. This is what
makes swap, earn, borrow, and bridge **unlinkable** — with **zero Soroban contract changes**.

---

## Feature deep dives

### 1. Private send

Pay a `veil1…` bearer address. A 2-in/2-out join-split hides sender, amount, and recipient
inside the pool; a relayer fronts the Stellar fee (repaid by a tiny in-asset unshield), so you
can send with **zero XLM**. The recipient auto-discovers the incoming note by trial-decryption.

**Files:** [`web/veil-app.js`](web/veil-app.js) (`send`, `unshieldToBurner`, `toRelay`) ·
[`client/relayer.js`](client/relayer.js) (`/relay`)

### 2. Private swap

Trade shielded balance to any Stellar asset, then choose the destination: **keep it private**
(re-shield into the XLM/USDC pool) or **send to a public address**. All four
directions run through one generalized engine.

```mermaid
flowchart LR
    s["shielded XLM/USDC"] --> u["unshield → burner"] --> d["DEX swap"]
    d --> priv["re-shield into pool<br/>(private)"]
    d --> pub["pay to a public G-address<br/>(public)"]
```

**Files:** [`web/veil-app.js`](web/veil-app.js) (`startPrivateSwap`, `_driveXSwap`) ·
**Evidence:** [XLM → private USDC](#private-swap-txs), [USDC → private XLM](#private-swap-txs),
[public payout](#private-swap-txs)

### 3. Shield a token (on-ramp)

Send any outside Stellar token to a one-time burner address; it swaps the token to the vault
asset on the DEX and deposits it as a note **owned by your key** — so the deposit is unlinkable
to you.

**Files:** [`web/veil-app.js`](web/veil-app.js) (`startReverseSwap`, `_driveReverse`,
`depositAsBurner`) · **Spike:** [`client/reverse_spike.mjs`](client/reverse_spike.mjs)

### 4. Earn

Supply to a **live-discovered** Blend V2 pool (ranked by real-time supply APY); the position
sits at a throwaway address. Withdraw re-shields principal + yield.

**Files:** [`web/veil-app.js`](web/veil-app.js) (`driveLend`, `driveWithdraw`, `discoverPools`) ·
**Spike:** [`client/lend_spike.mjs`](client/lend_spike.mjs)

### 5. Borrow

Post collateral and borrow the other asset in **one atomic** `submit([SupplyCollateral, Borrow])`,
with a live health factor; repay unwinds and re-shields everything. Pools are ranked by cheapest
borrow APR and gated against Blend's `#1224` minimum-collateral floor before any funds move.

**Files:** [`web/veil-app.js`](web/veil-app.js) (`driveBorrow`, `repayBorrow`, `readHealth`) ·
**Spike:** [`client/borrow_spike.mjs`](client/borrow_spike.mjs)

### 6. Bridge

Move shielded USDC to/from other chains via NEAR Intents' 1-Click, through a fresh burner —
breaking the public source→destination edge that CCTP/Allbridge leave exposed.

**Files:** [`web/veil-app.js`](web/veil-app.js) (`startBridgeOut`, `startBridgeIn`, `driveBridge`) ·
**Spike:** [`client/nibridge_spike.mjs`](client/nibridge_spike.mjs)

---

## Unlinkability, demonstrated on-chain

Here is one real tested flow — **5 shielded USDC bridged to SOL on Solana** — traced tx-by-tx.
The point: **no transaction anywhere links the sender's identity to the destination.**

```mermaid
flowchart LR
    pool["ShieldPool CANNERRP"] -->|"1 · unshield 5 USDC"| burner(("burner GDMYQZI7"))
    burner -->|"2 · bridge payment"| ni["NEAR Intents"]
    ni --> dest(["SOL on Solana"])
    burner -->|"3 · merge and close"| gone(["account gone"])
```

Notice what's **absent** from this graph: there is no edge from *your shielded balance* to *SOL
on Solana*. The burner's only funding source is the pool unshield — so the anonymity set is
every depositor, and nothing links your identity to the destination.

| # | Step | What it proves | Transaction |
|---|---|---|---|
| ① | Unshield | The pool (not you) funds a **fresh** account | [`9de28b98…`](https://stellar.expert/explorer/public/tx/9de28b98c34b12cca4972fb1cba3156a218cf3804328776382e7b7c41b5b0b12) |
| ② | Bridge payment | The burner — not your wallet — pays the bridge | [`cda02e08…`](https://stellar.expert/explorer/public/tx/cda02e0844b45188f22acd77c7f4f727ee3822daa656c7f966d3418965d198bd) |
| ③ | Merge & close | The burner is **destroyed** after one use | [`29d51703…`](https://stellar.expert/explorer/public/tx/29d5170e38746c3b2e847518986bba8c696f217404ef0bda120f789d2f993a6a) |

The burner [`GDMYQZI7…`](https://stellar.expert/explorer/public/account/GDMYQZI7BI7O6TTIBY36R7CZQW7SOG2XTBQS2SBHZZNRXX6XTOVG7J75)
was created by the pool unshield, made exactly one payment, and was merged away — it **no longer
exists** on-chain. Its only funding source is the shielded pool, so the anonymity set is *every*
depositor. There is no transaction from any personal account to this burner or to the Solana
recipient.

> **Honest ceiling.** This is **unlinkability, not confidentiality.** The *amount* (5 USDC) and
> the *timing* are public on-chain — a determined observer correlating amount + timing across
> the pool's deposits could still narrow the set. Veil severs the deterministic graph edge; it
> does not (yet) hide amount or timing. See [Privacy model](#privacy-model).

---

## On-chain testing evidence

Every transaction below is **real, on Stellar mainnet**, from live testing. Vaults:
XLM [`CCNKEPPT…`](https://stellar.expert/explorer/public/contract/CCNKEPPTEBDC2JKVFZIR5EBGISXWUKW7BWLOVZOCT236WP7W6G36BZD2),
USDC [`CANNERRP…`](https://stellar.expert/explorer/public/contract/CANNERRPWTOQCGSLQKNP7RKQGK7ILFKFVKTNZ4HFOKUCKTET5HCXX2HS).

<a id="private-swap-txs"></a>
### Private swap — convert (re-shield) & public payout

| Flow | Step | Transaction |
|---|---|---|
| XLM → **private USDC** | unshield | [`2b2341c6…`](https://stellar.expert/explorer/public/tx/2b2341c6c5e2154a92ebd0134ed2399464b1f72447ef66269606b3f076b9ce5d) |
| | DEX swap | [`8441770f…`](https://stellar.expert/explorer/public/tx/8441770f1b637c1a8b8395146673638a61aa443706d5532ff6c4ebbdab2cb0bc) |
| | re-shield + close | [`14fec253…`](https://stellar.expert/explorer/public/tx/14fec25385e05bba7644f421323797a6dd045ca1b26aaf4b43e7f1f2e3f8bb8a) |
| USDC → **private XLM** | unshield | [`a481b9ec…`](https://stellar.expert/explorer/public/tx/a481b9ece3c81efbb39f98d9a88e259540a9afe914f5d5a2a1f2b0b9aa469c4c) |
| | DEX swap | [`b826004e…`](https://stellar.expert/explorer/public/tx/b826004e218ce2c52fb9d660d860ce8a7b4a2ac0f5914f27c8c58340fd3a1896) |
| | re-shield + close | [`6117aba6…`](https://stellar.expert/explorer/public/tx/6117aba68320397e954b03304110eb1f0eb3a7e665b0a2de70b22ad418aa128d) |
| XLM → USDC (**public**) | unshield | [`88e31df4…`](https://stellar.expert/explorer/public/tx/88e31df48f4ec9c1426c46d81983ca38aa60fb77204fee86afabcc68831a1519) |
| | DEX swap | [`3fea660e…`](https://stellar.expert/explorer/public/tx/3fea660e37b79d86f5d9693065e7360cffcad1c31ada6145a93120394628af3c) |

### Shield a token (on-ramp)

| Flow | Transaction |
|---|---|
| AQUA → shielded XLM | [`4c7a335f…`](https://stellar.expert/explorer/public/tx/4c7a335f597d8ced54d116d64a4cf743558e042b4855137e01a3e03ecbcb09a5) |
| AQUA → shielded XLM | [`aba0ddd1…`](https://stellar.expert/explorer/public/tx/aba0ddd10135221935d8e0dd12079f426b417794efaeb2b9730b9ea34a0e59ff) |

### Earn (Blend V2 supply)

| Flow | Step | Transaction |
|---|---|---|
| XLM supply | unshield → supply | [`99cb45f1…`](https://stellar.expert/explorer/public/tx/99cb45f1bceca4cae86956994c54328a32f26d13e20c029b89114338bcd740ac) |
| | close | [`da6e2d66…`](https://stellar.expert/explorer/public/tx/da6e2d66816457aaf8c8e3fd848045a2890cddae9c10a59ac556c64103cf24c9) |
| XLM supply | unshield → supply | [`93528c93…`](https://stellar.expert/explorer/public/tx/93528c93b455555d91e77978fa13effd9dff3299ab86ac2ca88443c6ccc85ed1) |
| | close | [`bd0420fb…`](https://stellar.expert/explorer/public/tx/bd0420fbd5499cfaf0241c97725f69753afd7f9b676ed2ecc839509bb247c186) |

### Borrow (Blend V2 — collateral + borrow + repay round-trips)

| Flow | Step | Transaction |
|---|---|---|
| **6 USDC → 10.62 XLM** | unshield collateral | [`9a11bccd…`](https://stellar.expert/explorer/public/tx/9a11bccd97007c2e760a0917a7ef46b52a280c2810b7bed324d33928465abce2) |
| | unshield repay | [`b9bd611a…`](https://stellar.expert/explorer/public/tx/b9bd611accbbee28fc3e4b3e7502d6a2f81547f066a2dde3e72fcdb1727c484a) |
| | close | [`83753630…`](https://stellar.expert/explorer/public/tx/837536307cd0cfb82a145cfb395dce03cd0fe74a3d528fefd86a5000cbe5f76e) |
| USDC → XLM | unshield collateral | [`777d6c93…`](https://stellar.expert/explorer/public/tx/777d6c93e1714246cea8310413874f47054607afc619767b8633462526c52b1c) |
| | unshield repay | [`71d3419f…`](https://stellar.expert/explorer/public/tx/71d3419f81786b8816662490bfd73a44358b66a5f952e4eb4ac6188a0bf2a00b) |
| | close | [`321fc6e1…`](https://stellar.expert/explorer/public/tx/321fc6e15804516c528dc5db554e9b7b42ce1d587e0368f9f6c284ce0258e36d) |
| XLM collateral | unshield collateral | [`cef87f97…`](https://stellar.expert/explorer/public/tx/cef87f97cdcd34bb57283ffbf69db0cfe98353dcb1994e1695f7f89939930338) |
| | close | [`c1862cf5…`](https://stellar.expert/explorer/public/tx/c1862cf5b76030bc1a87046d8e6261c6d46881a7c9c3697a0267dd10927ff84a) |

### Bridge (NEAR Intents — out & in)

| Flow | Step | Transaction |
|---|---|---|
| **5 USDC → SOL** (out) | unshield | [`9de28b98…`](https://stellar.expert/explorer/public/tx/9de28b98c34b12cca4972fb1cba3156a218cf3804328776382e7b7c41b5b0b12) |
| | bridge payment | [`cda02e08…`](https://stellar.expert/explorer/public/tx/cda02e0844b45188f22acd77c7f4f727ee3822daa656c7f966d3418965d198bd) |
| | close | [`29d51703…`](https://stellar.expert/explorer/public/tx/29d5170e38746c3b2e847518986bba8c696f217404ef0bda120f789d2f993a6a) |
| 5 USDC → SOL (out) | unshield | [`0fa94ce9…`](https://stellar.expert/explorer/public/tx/0fa94ce991db32acc1ce4fd22e9224b6dbaf6dc9dcc63823bab71d959c7d1edf) |
| | bridge payment | [`e33c9d4d…`](https://stellar.expert/explorer/public/tx/e33c9d4ddfca0adf6c82c10de0f22a9dccde2c6ec9f2cf11390d388060f54c20) |
| | close | [`947889c1…`](https://stellar.expert/explorer/public/tx/947889c167007994c46e82b8c45b3cb2ff7298e21933394fd963cee4fe2cd7c9) |
| SOL → shielded USDC (in) | re-shield + close | [`91ed9774…`](https://stellar.expert/explorer/public/tx/91ed97748a7b5a2387af21f177caa453ea73701a6078321df0203c61d2f13e0f) |
| SOL → USDC (in, refunded) | close | [`b2651777…`](https://stellar.expert/explorer/public/tx/b2651777eb585017d09d2cb83db7af21c1782f77c7c503d225b9b65048f84f7a) |

---

## Privacy model

Veil gives **content privacy and unlinkability, not universal confidentiality.** Being precise
about this is a feature — it is exactly what a serious reviewer checks.

| ✅ Hidden (cryptographic) | ◎ Visible (public on-chain) |
|---|---|
| Who owns which note | Deposit / withdraw amounts + their recipients |
| Amounts inside the pool | Swap / earn / borrow amounts (*unlinkable, not confidential*) |
| Internal transfer recipients | Bridge funds in transit (custodial; solver sees amount/timing; AML-screened) |
| The link between your identity and any burner | Indexer's view of timing / IP (not obscured in v1) |

Anonymity set is small early; network-level privacy would need Tor/mixnet.

---

## Smart contract deep dive

[`contracts/shield_pool/src/lib.rs`](contracts/shield_pool/src/lib.rs) — the Soroban ShieldPool.

- **State:** an append-only depth-20 Poseidon2 Merkle tree (Tornado-style incremental frontier,
  ~1M leaves), a 64-entry rolling root-history ring, and a persistent per-note **nullifier set**.
- **`deposit()`** pulls tokens in and **recomputes the commitment on-chain** from the passed
  amount, binding deposited value to the note; emits a `note` event `(commitment, ciphertext)`
  for recipient discovery.
- **`transact()`** — the join-split entry point. Rejects `publicAmount > 0` (mint) and
  non-canonical signals; requires a known root, distinct + unspent nullifiers; verifies the
  Groth16 proof via `env.crypto().bls12_381()` pairing check; for an unshield, requires
  `extData` to begin with the recipient's canonical XDR so a relayer **cannot redirect funds**.
- **Security guards, with regression tests:** `BadPublicAmount` (blocks minting from a positive
  public amount), `NonCanonical` (blocks the nf+r aliasing double-spend), unbound-recipient
  rejection, reused-nullifier rejection, and a **write-once verifying key** (`set_vk` immutable
  after first set). An `onchain_tree_matches_circuit_root` test pins the on-chain root
  byte-for-byte to the circuit's root.

---

## The ZK circuit

[`circuits/transfer.circom`](circuits/transfer.circom) — a 2-in/2-out join-split over BLS12-381.

- **Public signals (frozen order):** `[nf0, nf1, outCm0, outCm1, root, publicAmount, extDataHash]`.
- **Guarantees:** value conservation (`Σin + publicAmount = Σout`, every amount range-checked to
  `[0, 2^64)` to block field-wraparound), ownership (`ask → ak → nk`), Merkle membership
  (dummy zero-value inputs exempt), correct nullifier `H([TAG_NF, nk, leafIndex])` bound to the
  tree position, and `nf0 ≠ nf1`.
- **Hash:** Poseidon2, `t=3` rate-2, BLS12-381 Fr — the **same permutation the Soroban contract
  runs** (CAP-0075), proven equal by a passing Rust test. Compile with `--prime bls12381`.

---

## Trusted setup

Groth16 needs a per-circuit ceremony; a 1-of-1 setup is a forgeable backdoor. The mainnet key
came from a fresh ceremony ([`ceremony/`](ceremony/)): powers-of-tau + phase-2 contributions,
entropy from a CSPRNG and discarded, each phase finalized with a **public drand beacon**.
`snarkjs zkey verify` → `ZKey Ok!`, transcript reproducible. **Honest caveat:** it is a single
secret contributor — defensible for a capped demo, but add an independent contributor (and re-run
`set_vk`) before holding meaningful funds.

---

## Tech stack

| Layer | Choice |
|---|---|
| Circuit | Circom, Groth16, **BLS12-381**, Poseidon2 (`t=3`, CAP-0075) |
| Contract | Rust / Soroban SDK, `env.crypto().bls12_381()` pairing check |
| Prover | **snarkjs** Groth16, WASM witness — runs **in the browser** |
| Wallet crypto | X25519 ECDH + AES-256-GCM notes; WebAuthn PRF → seed; BIP-39 restore |
| Frontend | No-build vanilla HTML/CSS/JS (obsidian/brass design system) |
| Services | Node relayer (gasless, CLI-keystore signing) + note-discovery indexer |
| Integrations | Stellar DEX (path payments), Blend V2, NEAR Intents 1-Click |

---

## Directory structure

```
circuits/     transfer.circom + Poseidon2 / note / merkle libs (BLS12-381)
contracts/    shield_pool — the Soroban contract (Rust) + tests
ceremony/     trusted-setup scripts, drand beacon records, transcript notes
prover/       witness builder, JS Poseidon2, proof generation
client/       relayer, note-discovery indexer, key/note crypto, feature spikes
web/          the wallet SPA (veil-app.js), static server, in-browser prover assets
docs/         SEAM_v2.md (frozen interface), BUILD_BIBLE.md, UI_CRAFT_SPEC.md
scripts/      deploy / ops shell scripts (machine-specific; reference only)
```

---

## Run it locally

The web app is no-build vanilla HTML/CSS/JS. The three backing services are local Node.

```bash
# 1. Static web app  → http://localhost:8791
node web/serve.js

# 2. Note-discovery indexers (one per vault) → :8792 / :8793
node client/indexer.js          # configured per vault; see the script header

# 3. Gasless relayer → :8790  (signs from YOUR local Stellar CLI keystore)
node client/relayer.js          # Windows helper: scripts/run-relayer.ps1
```

The relayer signs via the Stellar CLI (`stellar tx sign --sign-with-key <identity>`) — it never
reads a raw secret from a file, and you supply your own funded operator identity. Then open
`http://localhost:8791` and unlock with a passkey.

---

## Status & honest limits

- **Live on mainnet:** the shielded pool — circuit, contract, on-chain verify, deposit, private
  transfer. Swap / on-ramp / earn / borrow / bridge are shipped and **exercised end-to-end on
  mainnet** (see [evidence](#on-chain-testing-evidence)).
- **Not yet:** batched settlement (`batched_transact`, written + tested, not on the live vaults);
  an independent ceremony contributor; a security audit.
- **Not audited. Capped-demo grade.** Regulated USDC carries an inherent issuer clawback/freeze
  trust point. Borrowing has no auto-defense against liquidation. **Do not put meaningful funds
  in before an audit and a stronger ceremony.**

---

## License

[MIT](LICENSE) — unaudited software handling real funds; use at your own risk.
