pragma circom 2.1.9;

// Veil wallet note gadgets — SEAM v2 §0.1–0.2. Extends Proven's note.circom:
//   - commitment is ARITY-5 (label baked in)
//   - nullifier consumes nk (= H([TAG_NK, ask])), NOT the raw ask
// Tags: TAG_PK=1 TAG_CM=2 TAG_NF=3 TAG_NK=7 TAG_LABEL=8

include "./poseidon2.circom";

// ak = H([TAG_PK=1, ask])
template AkKey() {
    signal input ask;
    signal output ak;
    component h = Poseidon2Hash(2);
    h.inp[0] <== 1;
    h.inp[1] <== ask;
    ak <== h.out;
}

// nk = H([TAG_NK=7, ask])  (shareable as part of the full viewing key)
template NkKey() {
    signal input ask;
    signal output nk;
    component h = Poseidon2Hash(2);
    h.inp[0] <== 7;
    h.inp[1] <== ask;
    nk <== h.out;
}

// commitment = H([TAG_CM=2, amount, ak, blinding, label])  (arity 5, t=4)
template CommitmentV2() {
    signal input amount;
    signal input ak;
    signal input blinding;
    signal input label;
    signal output out;
    component h = Poseidon2Hash(5);
    h.inp[0] <== 2;
    h.inp[1] <== amount;
    h.inp[2] <== ak;
    h.inp[3] <== blinding;
    h.inp[4] <== label;
    out <== h.out;
}

// nullifier = H([TAG_NF=3, nk, leafIndex])
template NullifierV2() {
    signal input nk;
    signal input leafIndex;
    signal output out;
    component h = Poseidon2Hash(3);
    h.inp[0] <== 3;
    h.inp[1] <== nk;
    h.inp[2] <== leafIndex;
    out <== h.out;
}

// label = H([TAG_LABEL=8, scope, deposit_index])  (set at deposit; MVP default)
template Label() {
    signal input scope;
    signal input depositIndex;
    signal output out;
    component h = Poseidon2Hash(3);
    h.inp[0] <== 8;
    h.inp[1] <== scope;
    h.inp[2] <== depositIndex;
    out <== h.out;
}
