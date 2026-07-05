pragma circom 2.1.9;

// Minimal, dependency-free helpers (circomlib-equivalent) for Proven.

// Decompose `in` into n bits and assert it equals their recomposition.
// Proves in ∈ [0, 2^n). Standard circomlib Num2Bits.
template Num2Bits(n) {
    signal input in;
    signal output out[n];
    var lc1 = 0;
    var e2 = 1;
    for (var i = 0; i < n; i++) {
        out[i] <-- (in >> i) & 1;
        out[i] * (out[i] - 1) === 0;   // boolean
        lc1 += out[i] * e2;
        e2 = e2 + e2;
    }
    lc1 === in;                        // recomposition
}

// Assert 0 <= in < 2^n (range check) without exposing the bits.
template RangeCheck(n) {
    signal input in;
    component b = Num2Bits(n);
    b.in <== in;
}

// Assert a <= b, given both are known to be < 2^n. Proves (b - a) ∈ [0, 2^n),
// i.e. no underflow ⇒ a <= b.
template LessEqThan(n) {
    signal input a;
    signal input b;
    component diff = Num2Bits(n);
    diff.in <== b - a;
}

// Assert x is 0 or 1.
template Boolean() {
    signal input in;
    in * (in - 1) === 0;
}
