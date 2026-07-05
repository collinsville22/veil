pragma circom 2.1.9;

// =============================================================================
// Veil transfer — 2-in / 2-out shielded join-split (Tornado-Nova class).
// SEAM v2: ownership ask->ak->nk->nullifier, membership, conservation,
// extDataHash binding. Compile with `--prime bls12381`.
//
// PUBLIC SIGNALS (circom OUTPUTS first, then declared public inputs) — SEAM §0.7:
//   [ nullifier[0], nullifier[1], outCommitment[0], outCommitment[1],
//     root, publicAmount, extDataHash ]
//
// publicAmount is signed (field_signed): >0 deposit, =0 internal, <0 unshield.
// Conservation:  sumIn + publicAmount === sumOut  (exact; amounts range-checked <2^64).
// Dummy inputs carry amount=0 and are exempt from membership (a 0-value note adds
// nothing to sumIn and cannot help steal). Deposits use the contract's deposit()
// entrypoint, not this circuit.
// =============================================================================

include "./lib/utils.circom";
include "./lib/merkle.circom";
include "./lib/txnote.circom";

template Transfer(depth) {
    // ---- public inputs ----
    signal input root;
    signal input publicAmount;
    signal input extDataHash;

    // ---- private: 2 spend (input) notes ----
    signal input inAsk[2];
    signal input inAmount[2];
    signal input inBlinding[2];
    signal input inLabel[2];
    signal input inPathElements[2][depth];
    signal input inPathIndex[2][depth];

    // ---- private: 2 output notes ----
    signal input outAmount[2];
    signal input outAk[2];
    signal input outBlinding[2];
    signal input outLabel[2];

    // ---- public outputs (declaration order fixes the public-signal layout) ----
    signal output nullifier[2];
    signal output outCommitment[2];

    // ===================== INPUTS =====================
    component inRange[2];
    component ak[2];
    component nk[2];
    component cm[2];
    component mp[2];
    component nf[2];

    for (var i = 0; i < 2; i++) {
        // 0 <= inAmount < 2^64
        inRange[i] = RangeCheck(64);
        inRange[i].in <== inAmount[i];

        // ownership keys
        ak[i] = AkKey();
        ak[i].ask <== inAsk[i];
        nk[i] = NkKey();
        nk[i].ask <== inAsk[i];

        // open the spent note
        cm[i] = CommitmentV2();
        cm[i].amount   <== inAmount[i];
        cm[i].ak       <== ak[i].ak;
        cm[i].blinding <== inBlinding[i];
        cm[i].label    <== inLabel[i];

        // membership -> computedRoot, leafIndex
        mp[i] = MerkleProof(depth);
        mp[i].leaf <== cm[i].out;
        for (var l = 0; l < depth; l++) {
            mp[i].pathElements[l] <== inPathElements[i][l];
            mp[i].pathIndex[l]    <== inPathIndex[i][l];
        }
        // enforce root match ONLY for real inputs (amount != 0)
        (mp[i].root - root) * inAmount[i] === 0;

        // nullifier = H([TAG_NF, nk, leafIndex]) — index bound to path position
        nf[i] = NullifierV2();
        nf[i].nk        <== nk[i].nk;
        nf[i].leafIndex <== mp[i].leafIndex;
        nullifier[i] <== nf[i].out;
    }

    signal sumIn;
    sumIn <== inAmount[0] + inAmount[1];

    // ===================== OUTPUTS =====================
    component outRange[2];
    component ocm[2];

    for (var j = 0; j < 2; j++) {
        outRange[j] = RangeCheck(64);
        outRange[j].in <== outAmount[j];

        ocm[j] = CommitmentV2();
        ocm[j].amount   <== outAmount[j];
        ocm[j].ak       <== outAk[j];
        ocm[j].blinding <== outBlinding[j];
        ocm[j].label    <== outLabel[j];
        outCommitment[j] <== ocm[j].out;
    }

    signal sumOut;
    sumOut <== outAmount[0] + outAmount[1];

    // ===================== CONSERVATION =====================
    sumIn + publicAmount === sumOut;

    // ===================== nf0 != nf1 =====================
    signal nfDiffInv;
    nfDiffInv <-- 1 / (nullifier[0] - nullifier[1]);
    (nullifier[0] - nullifier[1]) * nfDiffInv === 1;

    // ===================== bind extDataHash =====================
    // value is recomputed/compared on-chain; here we only force it into the
    // constraint system so it cannot be malleated out of the proof.
    signal extHashSq;
    extHashSq <== extDataHash * extDataHash;
}

component main { public [root, publicAmount, extDataHash] } = Transfer(20);
