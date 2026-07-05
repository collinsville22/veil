pragma circom 2.1.9;

// Domain-tagged Poseidon2 helpers for the Proven note/tree model (SEAM §3).
// Tags are the FIRST hash input; length-encoded IV + tag give domain separation.
//   TAG_PK=1  TAG_CM=2  TAG_NF=3  TAG_LEAF=4  TAG_NODE=5  TAG_RCPT=6

include "./poseidon2.circom";

// pubKey = H([TAG_PK, privKey])
template PubKey() {
    signal input privKey;
    signal output pubKey;
    component h = Poseidon2Hash(2);
    h.inp[0] <== 1;
    h.inp[1] <== privKey;
    pubKey <== h.out;
}

// commitment = H([TAG_CM, amount, pubKey, blinding])
template Commitment() {
    signal input amount;
    signal input pubKey;
    signal input blinding;
    signal output out;
    component h = Poseidon2Hash(4);
    h.inp[0] <== 2;
    h.inp[1] <== amount;
    h.inp[2] <== pubKey;
    h.inp[3] <== blinding;
    out <== h.out;
}

// leaf_hash = H([TAG_LEAF, commitment, leafIndex])
template LeafHash() {
    signal input commitment;
    signal input leafIndex;
    signal output out;
    component h = Poseidon2Hash(3);
    h.inp[0] <== 4;
    h.inp[1] <== commitment;
    h.inp[2] <== leafIndex;
    out <== h.out;
}

// nullifier = H([TAG_NF, privKey, leafIndex])  — epoch-independent, requires the secret
template Nullifier() {
    signal input privKey;
    signal input leafIndex;
    signal output out;
    component h = Poseidon2Hash(3);
    h.inp[0] <== 3;
    h.inp[1] <== privKey;
    h.inp[2] <== leafIndex;
    out <== h.out;
}

// node_hash = H([TAG_NODE, hL, vL, hR, vR])
template NodeHash() {
    signal input hL;
    signal input vL;
    signal input hR;
    signal input vR;
    signal output out;
    component h = Poseidon2Hash(5);
    h.inp[0] <== 5;
    h.inp[1] <== hL;
    h.inp[2] <== vL;
    h.inp[3] <== hR;
    h.inp[4] <== vR;
    out <== h.out;
}

// recipient_commit = H([TAG_RCPT, recipient, amount, nonce])
template RecipientCommit() {
    signal input recipient;
    signal input amount;
    signal input nonce;
    signal output out;
    component h = Poseidon2Hash(4);
    h.inp[0] <== 6;
    h.inp[1] <== recipient;
    h.inp[2] <== amount;
    h.inp[3] <== nonce;
    out <== h.out;
}
