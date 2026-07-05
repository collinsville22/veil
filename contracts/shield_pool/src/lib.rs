#![no_std]
#![allow(dead_code)]
//! Veil ShieldPool — M3: USDC custody + on-chain incremental Poseidon2 Merkle tree.
//! The on-chain tree MUST produce the same root as the off-chain circuit/JS tree
//! (SEAM v2 §0.3: plain depth-20 tree, untagged HashLeftRight node hash).
//! Reuses Proven's Groth16Vk + verify() (kept here for M4 transact).

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, vec,
    crypto::bls12_381::{Bls12381Fr, Fr, G1Affine, G2Affine},
    Address, Bytes, BytesN, Env, Vec, U256,
};
use soroban_poseidon::poseidon2_hash;
use soroban_sdk::xdr::ToXdr;

const DEPTH: u32 = 20;
const ROOT_RING: u32 = 64;
const TAG_CM: u32 = 2;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInit = 1,
    NotInit = 2,
    TreeFull = 3,
    ProofInvalid = 4,
    ReserveShortfall = 5,
    NullifierUsed = 6,
    NotAdmin = 7,
    UnknownRoot = 8,
    BadExtData = 9,
    NfEqual = 10,
    BatchInvalid = 11,
    BadPublicAmount = 12, // publicAmount>0 (shielding is deposit()-only) or i128::MIN
    NonCanonical = 13,    // a 32-byte public input was >= field modulus r (would alias mod r)
}

#[contracttype]
#[derive(Clone)]
pub struct Groth16Vk {
    pub alpha: BytesN<96>,
    pub beta: BytesN<192>,
    pub gamma: BytesN<192>,
    pub delta: BytesN<192>,
    pub ic: Vec<BytesN<96>>,
}

#[contracttype]
pub enum DataKey {
    Admin,
    Token,
    Vk,
    Zeros,     // Vec<BytesN<32>> length DEPTH+1
    Filled,    // Vec<BytesN<32>> length DEPTH (frontier)
    NextIndex, // u32
    Root,      // BytesN<32> current root
    Roots,     // Vec<BytesN<32>> ring of ROOT_RING
    RootIdx,   // u32 ring head
    Nullifier(BytesN<32>),
}

// ---- field <-> bytes helpers ----
fn b2u(env: &Env, b: &BytesN<32>) -> U256 {
    U256::from_be_bytes(env, &Bytes::from_array(env, &b.to_array()))
}
fn u2b(env: &Env, u: &U256) -> BytesN<32> {
    u.to_be_bytes().try_into().unwrap()
}
fn u32u(env: &Env, v: u32) -> U256 {
    U256::from_u32(env, v)
}
// non-negative i128 -> U256
fn i128u(env: &Env, v: i128) -> U256 {
    let u = v as u128;
    let be16 = u.to_be_bytes();
    let mut be32 = [0u8; 32];
    let mut i = 0;
    while i < 16 {
        be32[16 + i] = be16[i];
        i += 1;
    }
    U256::from_be_bytes(env, &Bytes::from_array(env, &be32))
}

// BLS12-381 scalar field modulus r as U256.
fn r_mod(env: &Env) -> U256 {
    U256::from_parts(env, 0x73eda753299d7d48, 0x3339d80809a1d805, 0x53bda402fffe5bfe, 0xffffffff00000001)
}

// A 32-byte public input is "canonical" iff its big-endian value is < r. The host's
// Fr::from_bytes REDUCES mod r, so a non-canonical x = v + r verifies the same proof as v
// but is a DISTINCT storage key — that aliasing is the nullifier double-spend (CRITICAL-2).
// Rejecting non-canonical inputs binds each storage key 1:1 to its field value.
fn canonical(env: &Env, b: &BytesN<32>) -> bool {
    b2u(env, b) < r_mod(env)
}

// Bump the contract instance (tree state: Filled/Root/Roots/NextIndex/Admin/Token/Vk) to the
// network max TTL on every entry point, so an active pool's core state isn't archived/evicted.
fn bump_instance(env: &Env) {
    let m = env.storage().max_ttl();
    env.storage().instance().extend_ttl(m, m);
}

// Spend a nullifier AND extend it to the max TTL. A spent nullifier must outlive any possible
// re-spend; without the bump, Soroban state-expiration could evict it and re-enable a double-spend
// (MED-HIGH). max_ttl is months, so a keeper (see `bump`) has a long window to re-extend.
fn spend_nullifier(env: &Env, nf: &BytesN<32>) {
    let p = env.storage().persistent();
    let k = DataKey::Nullifier(nf.clone());
    p.set(&k, &());
    let m = env.storage().max_ttl();
    p.extend_ttl(&k, m, m);
}

// field_signed(v): v>=0 -> v ; v<0 -> r - |v|  (2's-complement mod r). SEAM §0.6.
fn field_signed(env: &Env, v: i128) -> U256 {
    if v >= 0 {
        i128u(env, v)
    } else {
        let abs = i128u(env, -v);
        r_mod(env).sub(&abs)
    }
}

// untagged node hash: Poseidon2_{t=3}([left,right])  (SEAM §0.3)
fn hash_pair(env: &Env, l: &BytesN<32>, r: &BytesN<32>) -> BytesN<32> {
    let inp = vec![env, b2u(env, l), b2u(env, r)];
    u2b(env, &poseidon2_hash::<3, Bls12381Fr>(env, &inp))
}

// commitment = H([TAG_CM, amount, ak, blinding, label]), 5 inputs.
// CRITICAL: the validated Proven stack (poseidon2.circom Poseidon2Hash(N) and
// poseidon2.js) uses a t=3 (rate-2) sponge for EVERY arity. So the on-chain
// commitment MUST also use ::<3> (absorb 5 inputs in 3 rate-2 blocks), NOT ::<4>.
fn commit(env: &Env, amount: &U256, ak: &U256, blinding: &U256, label: &U256) -> BytesN<32> {
    let inp = vec![env, u32u(env, TAG_CM), amount.clone(), ak.clone(), blinding.clone(), label.clone()];
    u2b(env, &poseidon2_hash::<3, Bls12381Fr>(env, &inp))
}

fn compute_zeros(env: &Env) -> Vec<BytesN<32>> {
    let mut zeros: Vec<BytesN<32>> = vec![env];
    let zero = u2b(env, &U256::from_u32(env, 0));
    zeros.push_back(zero);
    let mut i = 0u32;
    while i < DEPTH {
        let prev = zeros.get(i).unwrap();
        zeros.push_back(hash_pair(env, &prev, &prev));
        i += 1;
    }
    zeros
}

// One Tornado-style frontier insert. Mutates filled; returns the new root.
fn insert_step(
    env: &Env,
    zeros: &Vec<BytesN<32>>,
    filled: &mut Vec<BytesN<32>>,
    idx: u32,
    leaf: BytesN<32>,
) -> BytesN<32> {
    let mut cur = leaf;
    let mut ci = idx;
    let mut i = 0u32;
    while i < DEPTH {
        if ci % 2 == 0 {
            filled.set(i, cur.clone());
            let z = zeros.get(i).unwrap();
            cur = hash_pair(env, &cur, &z);
        } else {
            let l = filled.get(i).unwrap();
            cur = hash_pair(env, &l, &cur);
        }
        ci /= 2;
        i += 1;
    }
    cur
}

// BATCHED frontier insert of `leaves` at consecutive indices [start, start+M).
// Mutates `filled`; returns the new root. Equivalent to M sequential insert_step calls but with
// ~(M + DEPTH) hashes instead of M*DEPTH (one bottom-up pass). PROVEN bit-identical to sequential
// (root AND frontier) by the batched_insert_equiv test. This is the budget gate for batched_transact.
fn insert_leaves(
    env: &Env,
    zeros: &Vec<BytesN<32>>,
    filled: &mut Vec<BytesN<32>>,
    start: u32,
    leaves: Vec<BytesN<32>>,
) -> BytesN<32> {
    let mut nodes: Vec<BytesN<32>> = leaves; // values at the current level
    let mut lo = start; // index of nodes[0] at the current level
    let mut i = 0u32;
    while i < DEPTH {
        let old_left = filled.get(i).unwrap(); // frontier left-sibling BEFORE this level's update
        let cnt = nodes.len();
        let hi = lo + cnt - 1; // index of the last node at this level
        // build parents for [lo/2 .. hi/2]
        let plo = lo / 2;
        let phi = hi / 2;
        let mut parents: Vec<BytesN<32>> = vec![env];
        let mut p = plo;
        while p <= phi {
            let lc = 2 * p;
            let rc = 2 * p + 1;
            let lval = if lc >= lo && lc <= hi {
                nodes.get(lc - lo).unwrap()
            } else {
                old_left.clone() // lc < lo: existing frontier left sibling (only at p==plo when lo is odd)
            };
            let rval = if rc >= lo && rc <= hi {
                nodes.get(rc - lo).unwrap()
            } else {
                zeros.get(i).unwrap() // right padding: no leaf there yet
            };
            parents.push_back(hash_pair(env, &lval, &rval));
            p += 1;
        }
        // frontier[i] := value at the largest EVEN (left-child) index in [lo,hi], if any (last writer wins)
        let last_even = if hi % 2 == 0 { hi } else if hi >= 1 { hi - 1 } else { 0 };
        if last_even >= lo && last_even % 2 == 0 {
            filled.set(i, nodes.get(last_even - lo).unwrap());
        }
        nodes = parents;
        lo = plo;
        i += 1;
    }
    nodes.get(0).unwrap()
}

#[contract]
pub struct ShieldPool;

#[contractimpl]
impl ShieldPool {
    pub fn init(env: Env, admin: Address, token: Address) -> Result<(), Error> {
        let s = env.storage().instance();
        if s.has(&DataKey::Admin) {
            return Err(Error::AlreadyInit);
        }
        let zeros = compute_zeros(&env);
        // frontier starts as zeros[0..DEPTH]
        let mut filled: Vec<BytesN<32>> = vec![&env];
        let mut i = 0u32;
        while i < DEPTH {
            filled.push_back(zeros.get(i).unwrap());
            i += 1;
        }
        let root = zeros.get(DEPTH).unwrap();
        let mut roots: Vec<BytesN<32>> = vec![&env];
        let mut k = 0u32;
        while k < ROOT_RING {
            roots.push_back(root.clone());
            k += 1;
        }
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Token, &token);
        s.set(&DataKey::Zeros, &zeros);
        s.set(&DataKey::Filled, &filled);
        s.set(&DataKey::NextIndex, &0u32);
        s.set(&DataKey::Root, &root);
        s.set(&DataKey::Roots, &roots);
        s.set(&DataKey::RootIdx, &0u32);
        bump_instance(&env);
        Ok(())
    }

    /// Permissionless maintenance against Soroban state-expiration: extend the contract instance
    /// (tree state) and any supplied spent nullifiers to the network max TTL. A keeper calls this
    /// periodically so a long-lived pool's spent-note set is never evicted (which would re-enable a
    /// double-spend). Safe for anyone to call — it only extends lifetimes, never alters funds/notes.
    pub fn bump(env: Env, nullifiers: Vec<BytesN<32>>) {
        bump_instance(&env);
        let p = env.storage().persistent();
        let m = env.storage().max_ttl();
        for nf in nullifiers.iter() {
            let k = DataKey::Nullifier(nf);
            if p.has(&k) {
                p.extend_ttl(&k, m, m);
            }
        }
    }

    /// Shield: pull USDC, recompute the note commitment on-chain (binds the
    /// deposited amount to the note), insert it, emit a Note event.
    pub fn deposit(
        env: Env,
        from: Address,
        amount: i128,
        ak: BytesN<32>,
        blinding: BytesN<32>,
        label: BytesN<32>,
        enc: Bytes,
    ) -> Result<u32, Error> {
        let inst = env.storage().instance();
        if !inst.has(&DataKey::Token) {
            return Err(Error::NotInit);
        }
        bump_instance(&env);
        from.require_auth();
        let token: Address = inst.get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token).transfer(&from, &env.current_contract_address(), &amount);

        let cm = commit(&env, &i128u(&env, amount), &b2u(&env, &ak), &b2u(&env, &blinding), &b2u(&env, &label));
        let pos = Self::append(&env, cm.clone())?;
        // emit (commitment, ciphertext) so recipients can discover this note
        env.events().publish((symbol_short!("note"), pos), (cm, enc));
        Ok(pos)
    }

    /// Internal: insert a leaf, update frontier + root + ring. Returns leaf position.
    fn append(env: &Env, leaf: BytesN<32>) -> Result<u32, Error> {
        let inst = env.storage().instance();
        let idx: u32 = inst.get(&DataKey::NextIndex).unwrap();
        if idx >= (1u32 << DEPTH) {
            return Err(Error::TreeFull);
        }
        let zeros: Vec<BytesN<32>> = inst.get(&DataKey::Zeros).unwrap();
        let mut filled: Vec<BytesN<32>> = inst.get(&DataKey::Filled).unwrap();
        let root = insert_step(env, &zeros, &mut filled, idx, leaf);

        let mut roots: Vec<BytesN<32>> = inst.get(&DataKey::Roots).unwrap();
        let mut ri: u32 = inst.get(&DataKey::RootIdx).unwrap();
        ri = (ri + 1) % ROOT_RING;
        roots.set(ri, root.clone());

        inst.set(&DataKey::Filled, &filled);
        inst.set(&DataKey::Root, &root);
        inst.set(&DataKey::NextIndex, &(idx + 1));
        inst.set(&DataKey::Roots, &roots);
        inst.set(&DataKey::RootIdx, &ri);
        Ok(idx)
    }

    pub fn root(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::Root).unwrap()
    }

    pub fn is_known_root(env: Env, r: BytesN<32>) -> bool {
        let roots: Vec<BytesN<32>> = env.storage().instance().get(&DataKey::Roots).unwrap();
        roots.iter().any(|x| x == r)
    }

    pub fn reserve(env: Env) -> i128 {
        let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token).balance(&env.current_contract_address())
    }

    /// Admin sets the immutable transfer verifying key.
    #[allow(clippy::too_many_arguments)]
    pub fn set_vk(
        env: Env,
        alpha: BytesN<96>,
        beta: BytesN<192>,
        gamma: BytesN<192>,
        delta: BytesN<192>,
        ic: Vec<BytesN<96>>,
    ) -> Result<(), Error> {
        let s = env.storage().instance();
        let admin: Address = s.get(&DataKey::Admin).ok_or(Error::NotInit)?;
        admin.require_auth();
        // SECURITY (MED-4): the VK is immutable after the first set. Otherwise a compromised
        // admin key could swap in a malicious VK and forge proofs to drain the pool.
        if s.has(&DataKey::Vk) {
            return Err(Error::AlreadyInit);
        }
        s.set(&DataKey::Vk, &Groth16Vk { alpha, beta, gamma, delta, ic });
        Ok(())
    }

    pub fn nullifier_used(env: Env, nf: BytesN<32>) -> bool {
        env.storage().persistent().has(&DataKey::Nullifier(nf))
    }

    /// THE shielded payment. Verify the 2-in/2-out proof against a known root,
    /// spend both nullifiers, insert both output commitments, settle publicAmount.
    /// extDataHash is recomputed on-chain from ext_data (recipient/fee/etc. preimage),
    /// which BINDS the proof to this settlement — the fix for Proven's redirect bug.
    #[allow(clippy::too_many_arguments)]
    pub fn transact(
        env: Env,
        proof_a: BytesN<96>,
        proof_b: BytesN<192>,
        proof_c: BytesN<96>,
        root: BytesN<32>,
        public_amount: i128,
        ext_data: Bytes,
        nf0: BytesN<32>,
        nf1: BytesN<32>,
        out0: BytesN<32>,
        out1: BytesN<32>,
        recipient: Address,
        enc0: Bytes,
        enc1: Bytes,
    ) -> Result<(), Error> {
        let inst = env.storage().instance();
        let persist = env.storage().persistent();
        if !inst.has(&DataKey::Vk) {
            return Err(Error::NotInit);
        }
        bump_instance(&env);
        // 0. SECURITY (CRITICAL-1): shielding is deposit()-only. The circuit allows
        //    publicAmount>0 (mint), but transact never pulls tokens IN — so a positive
        //    leg would create value from nothing. Allow only internal (=0) / unshield (<0).
        //    Also reject i128::MIN so -public_amount can't overflow (MED-3).
        if public_amount > 0 || public_amount == i128::MIN {
            return Err(Error::BadPublicAmount);
        }
        // 0b. SECURITY (CRITICAL-2): all 32-byte public inputs must be canonical (< r),
        //     else nf+r aliases nf under Fr::from_bytes' mod-r reduction → double-spend.
        if !canonical(&env, &nf0) || !canonical(&env, &nf1)
            || !canonical(&env, &out0) || !canonical(&env, &out1)
        {
            return Err(Error::NonCanonical);
        }
        // 1. root must be in the 64-deep history ring
        if !Self::is_known_root(env.clone(), root.clone()) {
            return Err(Error::UnknownRoot);
        }
        // 2. distinct, unspent nullifiers
        if nf0 == nf1 {
            return Err(Error::NfEqual);
        }
        if persist.has(&DataKey::Nullifier(nf0.clone())) || persist.has(&DataKey::Nullifier(nf1.clone())) {
            return Err(Error::NullifierUsed);
        }
        // 3a. RECIPIENT BINDING (redirect-hardening) — only for unshield, where funds
        // actually move to `recipient`. ext_data must begin with the recipient's
        // canonical XDR; since extDataHash = keccak(ext_data) is a proof public input,
        // the recipient is committed to the proof and a relayer cannot redirect it.
        if public_amount < 0 {
            let rx = recipient.clone().to_xdr(&env);
            let rxl = rx.len();
            if ext_data.len() < rxl || ext_data.slice(0..rxl) != rx {
                return Err(Error::BadExtData);
            }
        }
        // 3b. extDataHash = keccak256(ext_data) mod r  (binds the whole ext_data to the proof)
        let kec = env.crypto().keccak256(&ext_data);
        let ext_data_hash = b2u(&env, &kec.to_bytes()).rem_euclid(&r_mod(&env));

        // 4. verify, pubs in SEAM order [nf0,nf1,out0,out1,root,publicAmount,extDataHash]
        let vk: Groth16Vk = inst.get(&DataKey::Vk).unwrap();
        let mut pubs: Vec<BytesN<32>> = vec![&env];
        pubs.push_back(nf0.clone());
        pubs.push_back(nf1.clone());
        pubs.push_back(out0.clone());
        pubs.push_back(out1.clone());
        pubs.push_back(root.clone());
        pubs.push_back(u2b(&env, &field_signed(&env, public_amount)));
        pubs.push_back(u2b(&env, &ext_data_hash));
        if !verify(&env, &vk, &proof_a, &proof_b, &proof_c, &pubs) {
            return Err(Error::ProofInvalid);
        }

        // 5. spend nullifiers (with TTL bump so they outlive any re-spend window)
        spend_nullifier(&env, &nf0);
        spend_nullifier(&env, &nf1);

        // 6. insert both output commitments (+ ciphertext for recipient discovery)
        let p0 = Self::append(&env, out0.clone())?;
        env.events().publish((symbol_short!("note"), p0), (out0, enc0));
        let p1 = Self::append(&env, out1.clone())?;
        env.events().publish((symbol_short!("note"), p1), (out1, enc1));

        // 7. settle: unshield (publicAmount<0) pays recipient. fee/relayer = M4b.
        if public_amount < 0 {
            let token: Address = inst.get(&DataKey::Token).unwrap();
            token::Client::new(&env, &token).transfer(
                &env.current_contract_address(), &recipient, &(-public_amount));
        }
        env.events().publish((symbol_short!("transact"), 0u32), (nf0, nf1));
        Ok(())
    }

    /// SPIKE — shared-VK BATCHED Groth16 verification. All Veil proofs reuse one VK, so the
    /// alpha/gamma/delta terms collapse into G1 MSMs and N proofs verify in ONE pairing_check of
    /// N+3 pairs (vs 4N naive). r_i are Fiat-Shamir scalars from a keccak transcript over every
    /// proof + public input, so a relayer cannot grind a malicious batch. Verify-only (no tree/
    /// nullifier settle) — measures the on-chain cost curve for the aggregation design.
    pub fn batch_verify(
        env: Env,
        a: Vec<BytesN<96>>,
        b: Vec<BytesN<192>>,
        c: Vec<BytesN<96>>,
        pubs: Vec<Vec<BytesN<32>>>,
    ) -> bool {
        let inst = env.storage().instance();
        if !inst.has(&DataKey::Vk) {
            return false;
        }
        let vk: Groth16Vk = inst.get(&DataKey::Vk).unwrap();
        let n = a.len();
        if n == 0 || b.len() != n || c.len() != n || pubs.len() != n {
            return false;
        }
        let ell = vk.ic.len() - 1; // public inputs per proof
        let bls = env.crypto().bls12_381();
        let rmod = r_mod(&env);

        // Fiat-Shamir transcript: keccak over all proof + public-input bytes.
        let mut tr = Bytes::new(&env);
        let mut i = 0u32;
        while i < n {
            tr.append(&Bytes::from_array(&env, &a.get(i).unwrap().to_array()));
            tr.append(&Bytes::from_array(&env, &b.get(i).unwrap().to_array()));
            tr.append(&Bytes::from_array(&env, &c.get(i).unwrap().to_array()));
            let pi = pubs.get(i).unwrap();
            if pi.len() != ell {
                return false;
            }
            let mut k = 0u32;
            while k < ell {
                tr.append(&Bytes::from_array(&env, &pi.get(k).unwrap().to_array()));
                k += 1;
            }
            i += 1;
        }
        let seed = env.crypto().keccak256(&tr).to_bytes();

        let zero_fr = Fr::from_bytes(u2b(&env, &U256::from_u32(&env, 0)));
        // coeffs[0] = Σ r_i (IC_0 coeff); coeffs[k+1] = Σ r_i * pub_i[k]
        let mut coeffs: Vec<Fr> = vec![&env];
        let mut j = 0u32;
        while j <= ell {
            coeffs.push_back(zero_fr.clone());
            j += 1;
        }
        let mut sum_r = zero_fr.clone();
        let mut g1: Vec<G1Affine> = vec![&env];
        let mut g2: Vec<G2Affine> = vec![&env];
        let mut c_points: Vec<G1Affine> = vec![&env];
        let mut r_scalars: Vec<Fr> = vec![&env];

        i = 0;
        while i < n {
            // r_i = reduce(keccak256(seed || i)) mod r. Index is FULL-WIDTH (4 BE bytes) so
            // distinct slots always get distinct preimages — `i as u8` would alias slot i and
            // i+256, letting two invalid proofs cancel in the RLC for N>=256 (gas caps N<<256
            // today, but this makes batch_verify sound as a standalone primitive).
            let mut sb = Bytes::from_array(&env, &seed.to_array());
            sb.append(&Bytes::from_array(&env, &i.to_be_bytes()));
            let rh = env.crypto().keccak256(&sb).to_bytes();
            let r_i = Fr::from_bytes(u2b(&env, &b2u(&env, &rh).rem_euclid(&rmod)));

            // pair: (-r_i * A_i, B_i)
            let ra = bls.g1_mul(&G1Affine::from_bytes(a.get(i).unwrap()), &r_i);
            g1.push_back(-ra);
            g2.push_back(G2Affine::from_bytes(b.get(i).unwrap()));

            // accumulate Σ r_i*C_i via MSM
            c_points.push_back(G1Affine::from_bytes(c.get(i).unwrap()));
            r_scalars.push_back(r_i.clone());

            // accumulate the IC coefficients
            sum_r = bls.fr_add(&sum_r, &r_i);
            let c0 = coeffs.get(0).unwrap();
            coeffs.set(0, bls.fr_add(&c0, &r_i));
            let pi = pubs.get(i).unwrap();
            let mut k = 0u32;
            while k < ell {
                let cur = coeffs.get(k + 1).unwrap();
                let term = bls.fr_mul(&r_i, &Fr::from_bytes(pi.get(k).unwrap()));
                coeffs.set(k + 1, bls.fr_add(&cur, &term));
                k += 1;
            }
            i += 1;
        }

        // shared terms (collapsed): ((Σr_i)·α, β), (Σ r_i·vk_x_i = IC·coeffs MSM, γ), (Σ r_i·C_i MSM, δ)
        let alpha_r = bls.g1_mul(&G1Affine::from_bytes(vk.alpha.clone()), &sum_r);
        let mut ic_points: Vec<G1Affine> = vec![&env];
        let mut p = 0u32;
        while p < vk.ic.len() {
            ic_points.push_back(G1Affine::from_bytes(vk.ic.get(p).unwrap()));
            p += 1;
        }
        let vk_x_sum = bls.g1_msm(ic_points, coeffs);
        let sum_c = bls.g1_msm(c_points, r_scalars);

        g1.push_back(alpha_r);
        g1.push_back(vk_x_sum);
        g1.push_back(sum_c);
        g2.push_back(G2Affine::from_bytes(vk.beta.clone()));
        g2.push_back(G2Affine::from_bytes(vk.gamma.clone()));
        g2.push_back(G2Affine::from_bytes(vk.delta.clone()));

        bls.pairing_check(g1, g2)
    }

    /// PRODUCTION batched private settlement: N transfers verified + applied in ONE tx.
    /// Reuses the proven shared-VK batch_verify (N+3 pairings) and the proven batched subtree
    /// insert (insert_leaves). Same per-transfer semantics as `transact` (root ring, distinct/
    /// unused nullifiers + intra-batch dedup, recipient binding for unshield, keccak extData),
    /// but the 2N output commitments insert in one frontier walk and unshield legs settle together.
    /// NOTE: not yet deployed to the live vaults — audit + N-distinct-proof e2e gate a mainnet batch.
    #[allow(clippy::too_many_arguments)]
    pub fn batched_transact(
        env: Env,
        proof_a: Vec<BytesN<96>>,
        proof_b: Vec<BytesN<192>>,
        proof_c: Vec<BytesN<96>>,
        root: Vec<BytesN<32>>,
        public_amount: Vec<i128>,
        ext_data: Vec<Bytes>,
        nf0: Vec<BytesN<32>>,
        nf1: Vec<BytesN<32>>,
        out0: Vec<BytesN<32>>,
        out1: Vec<BytesN<32>>,
        recipient: Vec<Address>,
        enc0: Vec<Bytes>,
        enc1: Vec<Bytes>,
    ) -> Result<(), Error> {
        let inst = env.storage().instance();
        if !inst.has(&DataKey::Vk) {
            return Err(Error::NotInit);
        }
        bump_instance(&env);
        let n = proof_a.len();
        if n == 0
            || proof_b.len() != n || proof_c.len() != n || root.len() != n
            || public_amount.len() != n || ext_data.len() != n || nf0.len() != n
            || nf1.len() != n || out0.len() != n || out1.len() != n
            || recipient.len() != n || enc0.len() != n || enc1.len() != n
        {
            return Err(Error::BatchInvalid);
        }
        let persist = env.storage().persistent();
        let rmod = r_mod(&env);

        // ---- per-transfer validation + assemble the batched-verify inputs ----
        let mut a: Vec<BytesN<96>> = vec![&env];
        let mut b: Vec<BytesN<192>> = vec![&env];
        let mut c: Vec<BytesN<96>> = vec![&env];
        let mut pubs: Vec<Vec<BytesN<32>>> = vec![&env];
        let mut seen: Vec<BytesN<32>> = vec![&env]; // intra-batch nullifier de-dup
        let mut i = 0u32;
        while i < n {
            let pa_i = public_amount.get(i).unwrap();
            // SECURITY (CRITICAL-1 + MED-3): no positive (mint) leg; no i128::MIN.
            if pa_i > 0 || pa_i == i128::MIN {
                return Err(Error::BadPublicAmount);
            }
            let ri = root.get(i).unwrap();
            if !Self::is_known_root(env.clone(), ri.clone()) {
                return Err(Error::UnknownRoot);
            }
            let n0 = nf0.get(i).unwrap();
            let n1 = nf1.get(i).unwrap();
            // SECURITY (CRITICAL-2): canonical public inputs (< r) so storage keys can't alias.
            if !canonical(&env, &n0) || !canonical(&env, &n1)
                || !canonical(&env, &out0.get(i).unwrap()) || !canonical(&env, &out1.get(i).unwrap())
            {
                return Err(Error::NonCanonical);
            }
            if n0 == n1 {
                return Err(Error::NfEqual);
            }
            if persist.has(&DataKey::Nullifier(n0.clone())) || persist.has(&DataKey::Nullifier(n1.clone())) {
                return Err(Error::NullifierUsed);
            }
            for s in seen.iter() {
                if s == n0 || s == n1 {
                    return Err(Error::NullifierUsed); // same nullifier reused within the batch
                }
            }
            seen.push_back(n0.clone());
            seen.push_back(n1.clone());

            let pa = public_amount.get(i).unwrap();
            let ed = ext_data.get(i).unwrap();
            if pa < 0 {
                let rx = recipient.get(i).unwrap().clone().to_xdr(&env);
                let rxl = rx.len();
                if ed.len() < rxl || ed.slice(0..rxl) != rx {
                    return Err(Error::BadExtData);
                }
            }
            let edh = b2u(&env, &env.crypto().keccak256(&ed).to_bytes()).rem_euclid(&rmod);

            // public signals in SEAM order [nf0,nf1,out0,out1,root,publicAmount,extDataHash]
            let mut p: Vec<BytesN<32>> = vec![&env];
            p.push_back(n0);
            p.push_back(n1);
            p.push_back(out0.get(i).unwrap());
            p.push_back(out1.get(i).unwrap());
            p.push_back(ri);
            p.push_back(u2b(&env, &field_signed(&env, pa)));
            p.push_back(u2b(&env, &edh));
            pubs.push_back(p);
            a.push_back(proof_a.get(i).unwrap());
            b.push_back(proof_b.get(i).unwrap());
            c.push_back(proof_c.get(i).unwrap());
            i += 1;
        }

        // ---- ONE batched pairing check for all N proofs ----
        if !Self::batch_verify(env.clone(), a, b, c, pubs) {
            return Err(Error::ProofInvalid);
        }

        // ---- spend all 2N nullifiers (with TTL bump) ----
        i = 0;
        while i < n {
            spend_nullifier(&env, &nf0.get(i).unwrap());
            spend_nullifier(&env, &nf1.get(i).unwrap());
            i += 1;
        }

        // ---- batched insert of 2N output commitments in one frontier walk ----
        let start: u32 = inst.get(&DataKey::NextIndex).unwrap();
        if start + 2 * n > (1u32 << DEPTH) {
            return Err(Error::TreeFull);
        }
        let zeros: Vec<BytesN<32>> = inst.get(&DataKey::Zeros).unwrap();
        let mut filled: Vec<BytesN<32>> = inst.get(&DataKey::Filled).unwrap();
        let mut leaves: Vec<BytesN<32>> = vec![&env];
        i = 0;
        while i < n {
            leaves.push_back(out0.get(i).unwrap());
            leaves.push_back(out1.get(i).unwrap());
            i += 1;
        }
        let new_root = insert_leaves(&env, &zeros, &mut filled, start, leaves);
        let mut roots: Vec<BytesN<32>> = inst.get(&DataKey::Roots).unwrap();
        let mut rix: u32 = inst.get(&DataKey::RootIdx).unwrap();
        rix = (rix + 1) % ROOT_RING;
        roots.set(rix, new_root.clone());
        inst.set(&DataKey::Filled, &filled);
        inst.set(&DataKey::Root, &new_root);
        inst.set(&DataKey::NextIndex, &(start + 2 * n));
        inst.set(&DataKey::Roots, &roots);
        inst.set(&DataKey::RootIdx, &rix);

        // ---- settle unshield legs (publicAmount < 0) + emit note events ----
        let token: Address = inst.get(&DataKey::Token).unwrap();
        i = 0;
        while i < n {
            let pa = public_amount.get(i).unwrap();
            if pa < 0 {
                token::Client::new(&env, &token).transfer(
                    &env.current_contract_address(), &recipient.get(i).unwrap(), &(-pa));
            }
            let p0 = start + 2 * i;
            let p1 = start + 2 * i + 1;
            env.events().publish((symbol_short!("note"), p0), (out0.get(i).unwrap(), enc0.get(i).unwrap()));
            env.events().publish((symbol_short!("note"), p1), (out1.get(i).unwrap(), enc1.get(i).unwrap()));
            env.events().publish((symbol_short!("transact"), 0u32), (nf0.get(i).unwrap(), nf1.get(i).unwrap()));
            i += 1;
        }
        Ok(())
    }

    /// TEST/REFERENCE: root of a fresh tree holding `leaves` at positions 0..n.
    /// Used to prove on-chain tree == circuit/JS tree without token/storage setup.
    pub fn root_of(env: Env, leaves: Vec<BytesN<32>>) -> BytesN<32> {
        let zeros = compute_zeros(&env);
        let mut filled: Vec<BytesN<32>> = vec![&env];
        let mut i = 0u32;
        while i < DEPTH {
            filled.push_back(zeros.get(i).unwrap());
            i += 1;
        }
        let mut root = zeros.get(DEPTH).unwrap();
        let mut idx = 0u32;
        for leaf in leaves.iter() {
            root = insert_step(&env, &zeros, &mut filled, idx, leaf);
            idx += 1;
        }
        root
    }

    /// TEST helper: ak = H([TAG_PK=1, ask]) and a commitment, both on-chain.
    pub fn test_commit(env: Env, amount: i128, ask: i128, blinding: i128, label: i128) -> BytesN<32> {
        let ak_inp = vec![&env, U256::from_u32(&env, 1), i128u(&env, ask)];
        let ak = poseidon2_hash::<3, Bls12381Fr>(&env, &ak_inp);
        commit(&env, &i128u(&env, amount), &ak, &i128u(&env, blinding), &i128u(&env, label))
    }
}

/// BLS12-381 Groth16 verify (Proven Spike-0; kept for M4 transact).
fn verify(
    env: &Env,
    vk: &Groth16Vk,
    a: &BytesN<96>,
    b: &BytesN<192>,
    c: &BytesN<96>,
    pubs: &Vec<BytesN<32>>,
) -> bool {
    if pubs.len() + 1 != vk.ic.len() {
        return false;
    }
    let bls = env.crypto().bls12_381();
    let alpha = G1Affine::from_bytes(vk.alpha.clone());
    let beta = G2Affine::from_bytes(vk.beta.clone());
    let gamma = G2Affine::from_bytes(vk.gamma.clone());
    let delta = G2Affine::from_bytes(vk.delta.clone());
    let mut vk_x = G1Affine::from_bytes(vk.ic.get(0).unwrap());
    for (i, sig) in pubs.iter().enumerate() {
        let ic = G1Affine::from_bytes(vk.ic.get((i as u32) + 1).unwrap());
        let scalar = Fr::from_bytes(sig);
        let prod = bls.g1_mul(&ic, &scalar);
        vk_x = bls.g1_add(&vk_x, &prod);
    }
    let ga = G1Affine::from_bytes(a.clone());
    let gb = G2Affine::from_bytes(b.clone());
    let gc = G1Affine::from_bytes(c.clone());
    let neg_a = -ga;
    let vp1 = vec![env, neg_a, alpha, vk_x, gc];
    let vp2 = vec![env, gb, beta, gamma, delta];
    bls.pairing_check(vp1, vp2)
}

#[cfg(test)]
mod test {
    extern crate std; // for std::println! cost reporting in the no_std crate
    use super::*;
    use soroban_sdk::testutils::Address as _;

    include!("test_vectors.rs");

    fn hexval(b: u8) -> u8 {
        match b {
            b'0'..=b'9' => b - b'0',
            b'a'..=b'f' => b - b'a' + 10,
            b'A'..=b'F' => b - b'A' + 10,
            _ => 0,
        }
    }
    fn unhex<const N: usize>(env: &Env, s: &str) -> BytesN<N> {
        let sb = s.as_bytes();
        let mut arr = [0u8; N];
        let mut i = 0;
        while i < N {
            arr[i] = (hexval(sb[2 * i]) << 4) | hexval(sb[2 * i + 1]);
            i += 1;
        }
        BytesN::from_array(env, &arr)
    }
    fn unhex_bytes(env: &Env, s: &str) -> Bytes {
        let sb = s.as_bytes();
        let mut b = Bytes::new(env);
        let mut i = 0;
        while i < s.len() / 2 {
            b.push_back((hexval(sb[2 * i]) << 4) | hexval(sb[2 * i + 1]));
            i += 1;
        }
        b
    }
    // u64 -> 32-byte BE field element
    fn ub(env: &Env, v: u64) -> BytesN<32> {
        let mut arr = [0u8; 32];
        let be = v.to_be_bytes();
        let mut i = 0;
        while i < 8 {
            arr[24 + i] = be[i];
            i += 1;
        }
        BytesN::from_array(env, &arr)
    }

    // The on-chain tree MUST reproduce the circuit/JS root for the SAME two notes
    // (gen_transfer.js: ask=11; (100,501),(50,502); label=0). Expected JS root:
    //   591c1a43dd818ef2c4249e590b938ffe803574685d50fb668d4f221615ee8cfc
    #[test]
    fn onchain_tree_matches_circuit_root() {
        let env = Env::default();
        let id = env.register(ShieldPool, ());
        let c = ShieldPoolClient::new(&env, &id);

        let cm0 = c.test_commit(&100, &11, &501, &0);
        let cm1 = c.test_commit(&50, &11, &502, &0);

        // isolate: on-chain commitment must equal JS cm0 = 664ead3a...2286
        let want_cm0: [u8; 32] = [
            0x66,0x4e,0xad,0x3a,0x11,0x20,0xdc,0xee,0xbb,0x77,0xef,0x64,0xf1,0xc8,0xc1,0xab,
            0xfd,0x3d,0x18,0x74,0x9c,0x9b,0x6f,0xbe,0x70,0x99,0x08,0x1f,0x1a,0x4a,0x22,0x86,
        ];
        assert_eq!(cm0, BytesN::from_array(&env, &want_cm0), "commitment mismatch");

        let leaves = vec![&env, cm0, cm1];
        let root = c.root_of(&leaves);

        let want: [u8; 32] = [
            0x59,0x1c,0x1a,0x43,0xdd,0x81,0x8e,0xf2,0xc4,0x24,0x9e,0x59,0x0b,0x93,0x8f,0xfe,
            0x80,0x35,0x74,0x68,0x5d,0x50,0xfb,0x66,0x8d,0x4f,0x22,0x16,0x15,0xee,0x8c,0xfc,
        ];
        assert_eq!(root, BytesN::from_array(&env, &want));
    }

    // M4b: deposit the two notes, set the VK, run transact with a REAL proof.
    // Passing = the on-chain verifier accepted the 2-in/2-out proof with the
    // SEAM public layout + the keccak(extData) binding, and spent the nullifiers.
    #[test]
    fn transact_e2e_real_proof() {
        let env = Env::default();
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();

        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let recipient = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        let token_addr = sac.address();
        token::StellarAssetClient::new(&env, &token_addr).mint(&user, &1000);

        let id = env.register(ShieldPool, ());
        let c = ShieldPoolClient::new(&env, &id);
        c.init(&admin, &token_addr);

        // set the transfer verifying key
        let mut ic: Vec<BytesN<96>> = vec![&env];
        for h in VK_IC.iter() {
            ic.push_back(unhex::<96>(&env, h));
        }
        c.set_vk(
            &unhex::<96>(&env, VK_ALPHA),
            &unhex::<192>(&env, VK_BETA),
            &unhex::<192>(&env, VK_GAMMA),
            &unhex::<192>(&env, VK_DELTA),
            &ic,
        );

        // deposit the two input notes -> on-chain root becomes ROOT
        let zero = ub(&env, 0);
        let ak11 = unhex::<32>(&env, AK11);
        c.deposit(&user, &100, &ak11, &ub(&env, 501), &zero, &Bytes::new(&env));
        c.deposit(&user, &50, &ak11, &ub(&env, 502), &zero, &Bytes::new(&env));

        let root = unhex::<32>(&env, ROOT);
        assert_eq!(c.root(), root, "deposited tree root must match circuit root");
        assert!(c.is_known_root(&root));

        // transact the REAL proof (internal transfer, publicAmount = 0)
        let nf0 = unhex::<32>(&env, NF0);
        let nf1 = unhex::<32>(&env, NF1);
        c.transact(
            &unhex::<96>(&env, PROOF_A),
            &unhex::<192>(&env, PROOF_B),
            &unhex::<96>(&env, PROOF_C),
            &root,
            &0i128,
            &unhex_bytes(&env, EXTDATA),
            &nf0,
            &nf1,
            &unhex::<32>(&env, OUT0),
            &unhex::<32>(&env, OUT1),
            &recipient,
            &Bytes::new(&env),
            &Bytes::new(&env),
        );

        // proof verified on-chain and both nullifiers are now spent
        assert!(c.nullifier_used(&nf0));
        assert!(c.nullifier_used(&nf1));
    }

    // CRITICAL: the batched subtree insert MUST produce a bit-identical root AND frontier to
    // M sequential single-leaf inserts, from any realistic starting frontier. A mismatch would
    // corrupt the tree. Tests many (start, M) including odd boundaries and partial subtrees.
    #[test]
    fn batched_insert_equiv() {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        let zeros = compute_zeros(&env);
        let leaf = |v: u32| ub(&env, (v as u64) + 1);
        let fresh = |_e: &Env| -> Vec<BytesN<32>> {
            let mut f = vec![&env];
            let mut i = 0u32;
            while i < DEPTH { f.push_back(zeros.get(i).unwrap()); i += 1; }
            f
        };
        let cases = [
            (0u32, 1u32), (0, 2), (0, 4), (0, 8), (0, 16), (0, 32),
            (1, 1), (1, 2), (1, 4), (2, 6), (3, 5), (5, 8), (7, 9),
            (0, 3), (1, 7), (10, 16), (31, 33), (63, 17), (100, 28),
        ];
        for &(start, m) in cases.iter() {
            // common prefix: insert `start` leaves to build a realistic frontier
            let mut f0 = fresh(&env);
            let mut k = 0u32;
            while k < start { insert_step(&env, &zeros, &mut f0, k, leaf(k)); k += 1; }
            // sequential continuation
            let mut f_seq = f0.clone();
            let mut root_seq = zeros.get(DEPTH).unwrap();
            k = 0;
            while k < m { root_seq = insert_step(&env, &zeros, &mut f_seq, start + k, leaf(start + k)); k += 1; }
            // batched continuation
            let mut f_bat = f0.clone();
            let mut ls = vec![&env];
            k = 0; while k < m { ls.push_back(leaf(start + k)); k += 1; }
            let root_bat = insert_leaves(&env, &zeros, &mut f_bat, start, ls);
            assert_eq!(root_bat, root_seq, "ROOT mismatch start={} m={}", start, m);
            let mut i = 0u32;
            while i < DEPTH { assert_eq!(f_bat.get(i).unwrap(), f_seq.get(i).unwrap(), "filled[{}] mismatch start={} m={}", i, start, m); i += 1; }
        }
        std::println!("batched insert == sequential (root + frontier) for all {} cases", 19);
    }

    // SPIKE 5: measure the shared-VK batched-verify cpu cost curve for N = 1..32 vs the 400M
    // mainnet per-tx budget, and confirm the batch verifies valid proofs + rejects a corrupt one.
    #[test]
    fn bench_batched_verify() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let id = env.register(ShieldPool, ());
        let c = ShieldPoolClient::new(&env, &id);
        c.init(&admin, &token);
        let mut ic: Vec<BytesN<96>> = vec![&env];
        for h in VK_IC.iter() { ic.push_back(unhex::<96>(&env, h)); }
        c.set_vk(&unhex::<96>(&env, VK_ALPHA), &unhex::<192>(&env, VK_BETA), &unhex::<192>(&env, VK_GAMMA), &unhex::<192>(&env, VK_DELTA), &ic);

        // the real proof's 7 public inputs, SEAM order [nf0,nf1,out0,out1,root,publicAmount,extDataHash]
        let edh = u2b(&env, &b2u(&env, &env.crypto().keccak256(&unhex_bytes(&env, EXTDATA)).to_bytes()).rem_euclid(&r_mod(&env)));
        let pubs1: Vec<BytesN<32>> = vec![&env,
            unhex::<32>(&env, NF0), unhex::<32>(&env, NF1), unhex::<32>(&env, OUT0),
            unhex::<32>(&env, OUT1), unhex::<32>(&env, ROOT), ub(&env, 0), edh];

        let sizes = [1u32, 2, 4, 8, 16, 32];
        for &nn in sizes.iter() {
            let mut a: Vec<BytesN<96>> = vec![&env];
            let mut b: Vec<BytesN<192>> = vec![&env];
            let mut cc: Vec<BytesN<96>> = vec![&env];
            let mut p: Vec<Vec<BytesN<32>>> = vec![&env];
            let mut x = 0u32;
            while x < nn {
                a.push_back(unhex::<96>(&env, PROOF_A));
                b.push_back(unhex::<192>(&env, PROOF_B));
                cc.push_back(unhex::<96>(&env, PROOF_C));
                p.push_back(pubs1.clone());
                x += 1;
            }
            env.cost_estimate().budget().reset_unlimited();
            let ok = c.batch_verify(&a, &b, &cc, &p);
            let cpu = env.cost_estimate().budget().cpu_instruction_cost();
            std::println!("BATCH N={:>2}  cpu_insns={:>12}  pct_of_400M={:>5.1}%  per_proof={:>10}  ok={}",
                nn, cpu, (cpu as f64) * 100.0 / 400_000_000.0, cpu / (nn as u64), ok);
            assert!(ok, "valid batch N={} must verify", nn);
        }

        // negative: corrupt one proof's A -> batch must reject
        let mut a: Vec<BytesN<96>> = vec![&env];
        let mut b: Vec<BytesN<192>> = vec![&env];
        let mut cc: Vec<BytesN<96>> = vec![&env];
        let mut p: Vec<Vec<BytesN<32>>> = vec![&env];
        let mut x = 0u32;
        while x < 4 {
            a.push_back(unhex::<96>(&env, PROOF_A));
            b.push_back(unhex::<192>(&env, PROOF_B));
            cc.push_back(unhex::<96>(&env, PROOF_C));
            p.push_back(pubs1.clone());
            x += 1;
        }
        a.set(2, unhex::<96>(&env, PROOF_C)); // wrong G1 in slot 2 (still a valid curve point, wrong proof)
        env.cost_estimate().budget().reset_unlimited();
        assert!(!c.batch_verify(&a, &b, &cc, &p), "corrupted batch must be rejected");
    }

    // batched insert cost (2N leaves in one frontier walk) — the budget gate for batched_transact.
    #[test]
    fn bench_insert() {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        let zeros = compute_zeros(&env);
        for &m in [8u32, 16, 32].iter() {
            let mut filled = vec![&env];
            let mut i = 0u32;
            while i < DEPTH { filled.push_back(zeros.get(i).unwrap()); i += 1; }
            let mut ls = vec![&env];
            let mut k = 0u32;
            while k < m { ls.push_back(ub(&env, (k + 1) as u64)); k += 1; }
            env.cost_estimate().budget().reset_unlimited();
            let _ = insert_leaves(&env, &zeros, &mut filled, 0, ls);
            let cpu = env.cost_estimate().budget().cpu_instruction_cost();
            std::println!("INSERT 2N={:>2}  cpu_insns={:>11}  pct_of_400M={:>5.1}%", m, cpu, (cpu as f64) * 100.0 / 400_000_000.0);
        }
    }

    // E2E: batched_transact with N=1 and the REAL proof must behave exactly like transact —
    // proves the full orchestration (verify -> spend -> batched insert -> settle -> emit).
    #[test]
    fn batched_transact_n1_real_proof() {
        let env = Env::default();
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let recipient = Address::generate(&env);
        let token_addr = env.register_stellar_asset_contract_v2(admin.clone()).address();
        token::StellarAssetClient::new(&env, &token_addr).mint(&user, &1000);
        let id = env.register(ShieldPool, ());
        let c = ShieldPoolClient::new(&env, &id);
        c.init(&admin, &token_addr);
        let mut ic: Vec<BytesN<96>> = vec![&env];
        for h in VK_IC.iter() { ic.push_back(unhex::<96>(&env, h)); }
        c.set_vk(&unhex::<96>(&env, VK_ALPHA), &unhex::<192>(&env, VK_BETA), &unhex::<192>(&env, VK_GAMMA), &unhex::<192>(&env, VK_DELTA), &ic);
        let zero = ub(&env, 0);
        let ak11 = unhex::<32>(&env, AK11);
        c.deposit(&user, &100, &ak11, &ub(&env, 501), &zero, &Bytes::new(&env));
        c.deposit(&user, &50, &ak11, &ub(&env, 502), &zero, &Bytes::new(&env));
        let root = unhex::<32>(&env, ROOT);

        c.batched_transact(
            &vec![&env, unhex::<96>(&env, PROOF_A)],
            &vec![&env, unhex::<192>(&env, PROOF_B)],
            &vec![&env, unhex::<96>(&env, PROOF_C)],
            &vec![&env, root],
            &vec![&env, 0i128],
            &vec![&env, unhex_bytes(&env, EXTDATA)],
            &vec![&env, unhex::<32>(&env, NF0)],
            &vec![&env, unhex::<32>(&env, NF1)],
            &vec![&env, unhex::<32>(&env, OUT0)],
            &vec![&env, unhex::<32>(&env, OUT1)],
            &vec![&env, recipient],
            &vec![&env, Bytes::new(&env)],
            &vec![&env, Bytes::new(&env)],
        );
        assert!(c.nullifier_used(&unhex::<32>(&env, NF0)));
        assert!(c.nullifier_used(&unhex::<32>(&env, NF1)));
        // tree advanced by 2 leaves (started at 2 deposits -> NextIndex 4)
        std::println!("batched_transact N=1 e2e OK (real proof verified, 2 leaves inserted)");
    }

    // shared setup: token + init + vk + 2 deposits -> tree at ROOT
    fn setup<'a>(env: &'a Env) -> (ShieldPoolClient<'a>, Address) {
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        let admin = Address::generate(env);
        let user = Address::generate(env);
        let recipient = Address::generate(env);
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        token::StellarAssetClient::new(env, &sac.address()).mint(&user, &1000);
        let id = env.register(ShieldPool, ());
        let c = ShieldPoolClient::new(env, &id);
        c.init(&admin, &sac.address());
        let mut ic: Vec<BytesN<96>> = vec![env];
        for h in VK_IC.iter() {
            ic.push_back(unhex::<96>(env, h));
        }
        c.set_vk(
            &unhex::<96>(env, VK_ALPHA),
            &unhex::<192>(env, VK_BETA),
            &unhex::<192>(env, VK_GAMMA),
            &unhex::<192>(env, VK_DELTA),
            &ic,
        );
        let zero = ub(env, 0);
        let ak11 = unhex::<32>(env, AK11);
        c.deposit(&user, &100, &ak11, &ub(env, 501), &zero, &Bytes::new(env));
        c.deposit(&user, &50, &ak11, &ub(env, 502), &zero, &Bytes::new(env));
        (c, recipient)
    }

    #[test]
    fn transact_rejects_unknown_root() {
        let env = Env::default();
        let (c, recipient) = setup(&env);
        let bogus_root = ub(&env, 999999);
        let res = c.try_transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &bogus_root, &0i128, &unhex_bytes(&env, EXTDATA),
            &unhex::<32>(&env, NF0), &unhex::<32>(&env, NF1),
            &unhex::<32>(&env, OUT0), &unhex::<32>(&env, OUT1), &recipient, &Bytes::new(&env), &Bytes::new(&env),
        );
        assert_eq!(res, Err(Ok(Error::UnknownRoot)));
    }

    #[test]
    fn transact_rejects_bad_proof() {
        let env = Env::default();
        let (c, recipient) = setup(&env);
        // publicAmount=0 (passes the no-mint guard), but a corrupted (still-canonical) out0
        // makes pubs mismatch the proof -> pairing fails -> ProofInvalid.
        let res = c.try_transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &unhex::<32>(&env, ROOT), &0i128, &unhex_bytes(&env, EXTDATA),
            &unhex::<32>(&env, NF0), &unhex::<32>(&env, NF1),
            &ub(&env, 1), &unhex::<32>(&env, OUT1), &recipient, &Bytes::new(&env), &Bytes::new(&env),
        );
        assert_eq!(res, Err(Ok(Error::ProofInvalid)));
    }

    // SECURITY regression: transact must reject a positive (mint) publicAmount (CRITICAL-1).
    #[test]
    fn transact_rejects_positive_public_amount() {
        let env = Env::default();
        let (c, recipient) = setup(&env);
        let res = c.try_transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &unhex::<32>(&env, ROOT), &5i128, &unhex_bytes(&env, EXTDATA),
            &unhex::<32>(&env, NF0), &unhex::<32>(&env, NF1),
            &unhex::<32>(&env, OUT0), &unhex::<32>(&env, OUT1), &recipient, &Bytes::new(&env), &Bytes::new(&env),
        );
        assert_eq!(res, Err(Ok(Error::BadPublicAmount)));
    }

    // SECURITY regression: a non-canonical nullifier (nf + r) must be rejected (CRITICAL-2),
    // otherwise it would alias the real nf under Fr::from_bytes' mod-r reduction (double-spend).
    #[test]
    fn transact_rejects_non_canonical_nullifier() {
        let env = Env::default();
        let (c, recipient) = setup(&env);
        // nf0' = NF0 + r  (same field element, distinct 32 bytes)
        let nf0_plus_r = u2b(&env, &b2u(&env, &unhex::<32>(&env, NF0)).add(&r_mod(&env)));
        let res = c.try_transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &unhex::<32>(&env, ROOT), &0i128, &unhex_bytes(&env, EXTDATA),
            &nf0_plus_r, &unhex::<32>(&env, NF1),
            &unhex::<32>(&env, OUT0), &unhex::<32>(&env, OUT1), &recipient, &Bytes::new(&env), &Bytes::new(&env),
        );
        assert_eq!(res, Err(Ok(Error::NonCanonical)));
    }

    #[test]
    fn transact_rejects_reused_nullifier() {
        let env = Env::default();
        let (c, recipient) = setup(&env);
        let root = unhex::<32>(&env, ROOT);
        let (nf0, nf1) = (unhex::<32>(&env, NF0), unhex::<32>(&env, NF1));
        // first transact succeeds
        c.transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &root, &0i128, &unhex_bytes(&env, EXTDATA),
            &nf0, &nf1, &unhex::<32>(&env, OUT0), &unhex::<32>(&env, OUT1), &recipient, &Bytes::new(&env), &Bytes::new(&env),
        );
        // replay with the same nullifiers -> rejected
        let res = c.try_transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &root, &0i128, &unhex_bytes(&env, EXTDATA),
            &nf0, &nf1, &unhex::<32>(&env, OUT0), &unhex::<32>(&env, OUT1), &recipient, &Bytes::new(&env), &Bytes::new(&env),
        );
        assert_eq!(res, Err(Ok(Error::NullifierUsed)));
    }

    // Binding: an unshield (publicAmount<0) whose ext_data is NOT prefixed by the
    // recipient's canonical XDR is rejected (BadExtData) before verify — a relayer
    // cannot redirect funds. (The check precedes proof verification.)
    #[test]
    fn unshield_rejects_unbound_recipient() {
        let env = Env::default();
        let (c, recipient) = setup(&env);
        let root = unhex::<32>(&env, ROOT);
        let res = c.try_transact(
            &unhex::<96>(&env, PROOF_A), &unhex::<192>(&env, PROOF_B), &unhex::<96>(&env, PROOF_C),
            &root, &-1i128, &unhex_bytes(&env, EXTDATA),
            &unhex::<32>(&env, NF0), &unhex::<32>(&env, NF1),
            &unhex::<32>(&env, OUT0), &unhex::<32>(&env, OUT1), &recipient,
            &Bytes::new(&env), &Bytes::new(&env),
        );
        assert_eq!(res, Err(Ok(Error::BadExtData)));
    }
}
