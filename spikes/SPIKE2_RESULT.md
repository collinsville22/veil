# Veil Spike 2 — On-chain Poseidon2 + verify cost gate — ✅ PASS (2026-06-26)

**Method:** Soroban budget meter on the **compiled WASM** (real on-chain cpu_insns, not
the underestimating native path), reusing the official `soroban-poseidon`
`poseidon2_hash::<T, Bls12381Fr>`. Harness embedded in
`~/rs-soroban-poseidon/tests/poseidon2_contract` (`hashn`, `commit_n`, `measure_bls_perm_cost`).

## Raw measurements (BLS12-381)

```
NODE_HASH (t=3, 2 inputs, 1 perm/call)        COMMIT5 (t=4, 5 inputs, 2 perms/call)
 n=  0 cpu=     321,995  mem=1,345,334          n=0 cpu=    322,003
 n=  1 cpu=   2,179,769  mem=1,410,750          n=1 cpu=  3,734,283
 n= 10 cpu=  18,923,144  mem=2,000,862          n=2 cpu=  7,149,164
 n= 20 cpu=  37,526,894  mem=2,656,542
 n= 40 cpu=  74,734,394  mem=3,967,902
 n= 80 cpu= 149,149,394  mem=6,590,622
```

## Derived

- **Per node-hash (t=3): 1,860,375 cpu_insns** — perfectly linear; (n80−n40)/40 = (n40−n20)/20 = (n20−n10)/10 = 1,860,375.
- **Per arity-5 commitment (t=4): 3,414,881 cpu_insns** (2 perms + framing).
- **Fixed dispatch overhead: ~322k.**
- **Memory: 3.97 MB at 40 hashes** (cap 40 MB) — not the constraint.

## Budget cap (CORRECTED)

Soroban mainnet per-tx CPU = **600,000,000** (`soroban-sdk 26.1.0`
`InvocationResourceLimits::mainnet().instructions`). The build bible's 100M was stale.

## Verdict — PASS with ~5× headroom

`transact` (2-in/2-out) @ depth 20:
- Groth16 verify @ 7 public inputs ≈ 43M (Spike-0 ~40M @ 4; +~1M/input) — to be confirmed precisely at M4.
- Merkle insert, worst-case naive `2·20` = 40 node-hashes × 1.86M = **74.4M**.
- keccak(extData) + 2 nullifier writes + USDC settlement + overhead ≈ **~5M**.
- **Total ≈ 122M ≈ 20% of 600M.**

Depth 20 (~1.05M notes) holds comfortably. Batched 2-leaf subtree insert (≈37M) optional.
Even depth 32 (~162M) fits. **No seam change required** — depth 20 confirmed.
