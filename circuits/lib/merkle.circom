pragma circom 2.1.9;

// Veil plain (non-sum) incremental Merkle membership — SEAM v2 §0.3.
// Node hash is UNTAGGED Poseidon2_{t=3}([left,right]) (Tornado HashLeftRight),
// validated equal to soroban-poseidon / on-chain host in Spike 1 + Spike 2.

include "./poseidon2.circom";

// node = Poseidon2_{t=3}([left, right])
template HashLeftRight() {
    signal input left;
    signal input right;
    signal output out;
    component h = Poseidon2Hash(2);
    h.inp[0] <== left;
    h.inp[1] <== right;
    out <== h.out;
}

// Merkle inclusion for `leaf` at the position encoded by pathIndex bits
// (pathIndex[l]==0 => current node is the LEFT child at level l).
// Outputs the computed root AND leafIndex = Σ pathIndex[l]·2^l (for nullifier binding).
template MerkleProof(depth) {
    signal input leaf;
    signal input pathElements[depth];
    signal input pathIndex[depth];
    signal output root;
    signal output leafIndex;

    component hashers[depth];
    signal cur[depth + 1];
    signal left[depth];
    signal right[depth];
    signal idxAcc[depth + 1];

    cur[0] <== leaf;
    idxAcc[0] <== 0;

    for (var i = 0; i < depth; i++) {
        // path bit is boolean
        pathIndex[i] * (pathIndex[i] - 1) === 0;

        // mux: idx=0 -> (left,right)=(cur,sib) ; idx=1 -> (sib,cur)
        left[i]  <== cur[i] + pathIndex[i] * (pathElements[i] - cur[i]);
        right[i] <== pathElements[i] + pathIndex[i] * (cur[i] - pathElements[i]);

        hashers[i] = HashLeftRight();
        hashers[i].left  <== left[i];
        hashers[i].right <== right[i];
        cur[i + 1] <== hashers[i].out;

        // accumulate index (1<<i is a compile-time constant => linear constraint)
        idxAcc[i + 1] <== idxAcc[i] + pathIndex[i] * (1 << i);
    }

    root <== cur[depth];
    leafIndex <== idxAcc[depth];
}
