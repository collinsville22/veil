# Veil transfer circuit — trusted setup ceremony

## Why this exists
Veil's `transfer` circuit uses Groth16, which needs a one-time trusted setup. The setup
produces secret "toxic waste". **Anyone who knows the combined toxic waste can forge a proof
for a false statement** (e.g. "I own a note worth 1,000,000 USDC") and drain the pool.

The setup is secure **iff at least one contributor in EACH phase honestly destroyed their
secret**. So a 1-of-1 setup (the throwaway key used on testnet) is a backdoor and must NOT
hold real funds. This ceremony replaces it with a multi-party key.

## Security model (be honest about it)
- **Phase 1 (powers of tau, circuit-independent):** assistant → **you** → public beacon.
- **Phase 2 (circuit-specific key):** assistant → **you** → public beacon.
- Secure against forgery as long as **(assistant OR you) destroyed their secret in phase 1**
  AND **(assistant OR you) destroyed their secret in phase 2**. Since you generate your
  entropy yourself and never share it, the key is safe even if the assistant is compromised.
- The **public beacon** (a future drand round, recorded below) is the final step of each
  phase. It does not add secret entropy — it prevents the last contributor from biasing the
  result and gives the ceremony a verifiable, unpredictable endpoint.
- **Honest caveat:** this is a small ceremony (2 secret contributors + beacon). It is right
  for a capped mainnet demo. For a large pool, recruit more independent contributors and get
  a professional audit before lifting the cap.

## Files & order (each contribution chains to the next)
```
PHASE 1 (bls12-381, 2^14)
  pot14_0000.ptau   new (no secret)
  pot14_0001.ptau   ← assistant contribution        [done]
  pot14_0002.ptau   ← YOUR contribution             [you run script 1]
  pot14_beacon.ptau ← public beacon                  [assistant, after you]
  pot14_final.ptau  ← prepare phase2                 [assistant]
PHASE 2 (transfer circuit)
  transfer_p2_0000.zkey  zkey new                    [assistant]
  transfer_p2_0001.zkey  ← assistant contribution    [assistant]
  transfer_p2_0002.zkey  ← YOUR contribution         [you run script 2]
  transfer_p2_beacon.zkey← public beacon             [assistant, after you]
  transfer_final.zkey    final proving key           [assistant]
  transfer_vk.json       VERIFYING KEY -> the contract
```

## Your part — two single commands
You contribute your own randomness that the assistant never sees. Run each via the `!`
prefix in this session (or, for maximum independence, on a separate machine). When prompted,
**type a long burst of random keyboard text** — that is your secret; you do not need to keep
or share it, just let snarkjs mix it in.

**Script 1 (phase 1)** — after the assistant says `pot14_0001.ptau` is ready:
```
cd /c/Users/USER/veil-shielded-wallet/ceremony && \
  NODE_OPTIONS=--max-old-space-size=8192 \
  snarkjs powersoftau contribute pot14_0001.ptau pot14_0002.ptau --name="your-name-phase1" -v
```

**Script 2 (phase 2)** — after the assistant says `transfer_p2_0001.zkey` is ready:
```
cd /c/Users/USER/veil-shielded-wallet/ceremony && \
  NODE_OPTIONS=--max-old-space-size=8192 \
  snarkjs zkey contribute transfer_p2_0001.zkey transfer_p2_0002.zkey --name="your-name-phase2" -v
```

## Verification (anyone can check the transcript)
```
snarkjs powersoftau verify pot14_final.ptau      # phase-1 chain valid
snarkjs zkey verify transfer.r1cs pot14_final.ptau transfer_final.zkey   # phase-2 valid + matches circuit
```
`zkey verify` printing `ZKey Ok!` proves the final key corresponds to the published
transfer.r1cs and that every contribution in the transcript is well-formed.

## Beacon record (filled in at finalize time)
- Phase-1 beacon: drand round `<TBD>`, randomness `<TBD>`
- Phase-2 beacon: drand round `<TBD>`, randomness `<TBD>`
- (drand is publicly verifiable at https://drand.love — the round's randomness is fixed and
  was not known until that round, so no contributor could have ground against it.)
