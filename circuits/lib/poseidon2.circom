pragma circom 2.1.9;

// =============================================================================
// Proven — Poseidon2 over BLS12-381 Fr, matching soroban-poseidon / on-chain host.
//
// The PERMUTATION (Poseidon2Perm) is byte-for-byte identical to the soroban-env
// host CAP-0075 Poseidon2 (canonical HorizenLabs BLS12-381 t=3 params: d=5,
// R_F=8, R_P=56, diag=[1,1,2]) — proven on-chain in Spike 1.
//
// The HASH (Poseidon2Hash) replicates soroban-poseidon's Poseidon2Sponge<3,F>:
//   - state width T=3, RATE=2, capacity = state[2]
//   - init: rate lanes 0, capacity = (numInputs as u128) << 64
//   - absorb: state[idx] += input; permute when a block fills (idx==RATE)
//   - squeeze: one final permute, output = state[0]
// Proven equal to soroban-poseidon::compute_hash for N=2 (cargo test
// proven_circom_match_t3_bls); N=3,4,5 validated by circuits/test/poseidon2_vectors.
//
// MUST be compiled with `--prime bls12381`.
// =============================================================================

include "./params.circom";

// ---- x^5 S-box -------------------------------------------------------------
template SBox5() {
    signal input in;
    signal output out;
    signal x2;
    signal x4;
    x2  <== in * in;
    x4  <== x2 * x2;
    out <== x4 * in;
}

// ---- external matrix M_E (t=3): out_i = (s0+s1+s2) + s_i ---------------------
template MatExternal() {
    signal input  in[3];
    signal output out[3];
    signal sum;
    sum <== in[0] + in[1] + in[2];
    for (var i = 0; i < 3; i++) out[i] <== sum + in[i];
}

// ---- external (full) round: add RC, S-box every lane, apply M_E -------------
template ExternalRound(round) {
    signal input  in[3];
    signal output out[3];

    signal ark[3];
    for (var i = 0; i < 3; i++) ark[i] <== in[i] + P2_RC(round * 3 + i);

    component sb[3];
    signal sbox_out[3];
    for (var i = 0; i < 3; i++) {
        sb[i] = SBox5();
        sb[i].in <== ark[i];
        sbox_out[i] <== sb[i].out;
    }

    component m = MatExternal();
    for (var i = 0; i < 3; i++) m.in[i] <== sbox_out[i];
    for (var i = 0; i < 3; i++) out[i] <== m.out[i];
}

// ---- internal (partial) round: add RC[0], S-box lane 0, apply M_I ------------
// M_I: out_i = (s0+s1+s2) + DIAG_M1_i * s_i
template InternalRound(round) {
    signal input  in[3];
    signal output out[3];

    signal ark0;
    ark0 <== in[0] + P2_RC(round * 3 + 0);

    component sb = SBox5();
    sb.in <== ark0;

    signal s[3];
    s[0] <== sb.out;
    s[1] <== in[1];
    s[2] <== in[2];

    signal sum;
    sum <== s[0] + s[1] + s[2];
    for (var i = 0; i < 3; i++) out[i] <== sum + P2_DIAG_M1(i) * s[i];
}

// ---- the permutation: initial M_E, R_F/2 ext, R_P int, R_F/2 ext ------------
template Poseidon2Perm() {
    signal input  in[3];
    signal output out[3];

    var rf = P2_RF();
    var rp = P2_RP();
    var halfF = rf \ 2;
    var total = rf + rp;

    component pre = MatExternal();
    for (var i = 0; i < 3; i++) pre.in[i] <== in[i];

    component ext[8];   // rf == 8
    component intr[56]; // rp == 56

    signal st[65][3];   // total+1 == 65
    for (var i = 0; i < 3; i++) st[0][i] <== pre.out[i];

    var ei = 0;
    var ii = 0;
    for (var round = 0; round < total; round++) {
        if (round < halfF || round >= halfF + rp) {
            ext[ei] = ExternalRound(round);
            for (var i = 0; i < 3; i++) ext[ei].in[i] <== st[round][i];
            for (var i = 0; i < 3; i++) st[round + 1][i] <== ext[ei].out[i];
            ei++;
        } else {
            intr[ii] = InternalRound(round);
            for (var i = 0; i < 3; i++) intr[ii].in[i] <== st[round][i];
            for (var i = 0; i < 3; i++) st[round + 1][i] <== intr[ii].out[i];
            ii++;
        }
    }

    for (var i = 0; i < 3; i++) out[i] <== st[total][i];
}

// ---- generalized sponge hash (matches soroban-poseidon Poseidon2Sponge<3,F>) -
// N field-element inputs -> single U256 digest. T=3, RATE=2.
template Poseidon2Hash(N) {
    signal input inp[N];
    signal output out;

    var RATE = 2;
    var T = 3;
    var TWO64 = 18446744073709551616;       // 2^64
    var IV = N * TWO64;                       // capacity IV = N << 64
    var numBlocks = (N + RATE - 1) \ RATE;    // ceil(N/RATE)

    // state AFTER absorbing each block; one permutation between blocks + a squeeze
    signal absorbed[numBlocks][T];
    component perm[numBlocks];                // perm[0..numBlocks-2] = inter-block, perm[last] = squeeze

    // block 0: initial state [0, 0, IV] with rate lanes += inputs (0 + inp = inp)
    absorbed[0][0] <== inp[0];
    if (N > 1) { absorbed[0][1] <== inp[1]; } else { absorbed[0][1] <== 0; }
    absorbed[0][2] <== IV;

    // blocks 1..numBlocks-1: permute previous, then absorb (rate lanes += inputs)
    for (var b = 1; b < numBlocks; b++) {
        perm[b - 1] = Poseidon2Perm();
        for (var i = 0; i < T; i++) perm[b - 1].in[i] <== absorbed[b - 1][i];

        var base = b * RATE;
        absorbed[b][0] <== perm[b - 1].out[0] + inp[base + 0];          // base+0 < N (block exists)
        if (base + 1 < N) { absorbed[b][1] <== perm[b - 1].out[1] + inp[base + 1]; }
        else              { absorbed[b][1] <== perm[b - 1].out[1]; }
        absorbed[b][2] <== perm[b - 1].out[2];                          // capacity untouched by absorb
    }

    // squeeze: final permute, output lane 0
    perm[numBlocks - 1] = Poseidon2Perm();
    for (var i = 0; i < T; i++) perm[numBlocks - 1].in[i] <== absorbed[numBlocks - 1][i];
    out <== perm[numBlocks - 1].out[0];
}
