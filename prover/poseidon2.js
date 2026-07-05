// Poseidon2 over BLS12-381 Fr — JS port matching circuits/lib/poseidon2.circom,
// soroban-poseidon, and the on-chain CAP-0075 host (all proven equal in Spike 1).
// Used by the prover service to build the Merkle-sum tree and witnesses off-chain.

const fs = require('fs');
const path = require('path');

// BLS12-381 scalar field modulus r
const r = 52435875175126190479447740508185965837690552500527637822603658699938581184513n;

function loadParams() {
  const txt = fs.readFileSync(path.join(__dirname, '..', 'circuits', 'lib', 'params.circom'), 'utf8');
  const RC = [];
  const re = /rc\[(\d+)\]\s*=\s*(\d+)\s*;/g;
  let m;
  while ((m = re.exec(txt))) RC[parseInt(m[1], 10)] = BigInt(m[2]);
  return { T: 3, RF: 8, RP: 56, DIAG: [1n, 1n, 2n], RC };
}
const P = loadParams();

const mod = (x) => ((x % r) + r) % r;
const pow5 = (x) => { const x2 = mod(x * x); const x4 = mod(x2 * x2); return mod(x4 * x); };

// external matrix M_E (t=3): out_i = (s0+s1+s2) + s_i
function matExternal(s) {
  const sum = mod(s[0] + s[1] + s[2]);
  return [mod(sum + s[0]), mod(sum + s[1]), mod(sum + s[2])];
}
function externalRound(s, round) {
  const ark = [
    mod(s[0] + P.RC[round * 3 + 0]),
    mod(s[1] + P.RC[round * 3 + 1]),
    mod(s[2] + P.RC[round * 3 + 2]),
  ];
  return matExternal([pow5(ark[0]), pow5(ark[1]), pow5(ark[2])]);
}
function internalRound(s, round) {
  const ark0 = mod(s[0] + P.RC[round * 3 + 0]);
  const ss = [pow5(ark0), s[1], s[2]];
  const sum = mod(ss[0] + ss[1] + ss[2]);
  return [
    mod(sum + mod(P.DIAG[0] * ss[0])),
    mod(sum + mod(P.DIAG[1] * ss[1])),
    mod(sum + mod(P.DIAG[2] * ss[2])),
  ];
}
// the permutation: initial M_E, RF/2 external, RP internal, RF/2 external
function perm(inp) {
  let s = matExternal([mod(inp[0]), mod(inp[1]), mod(inp[2])]);
  const halfF = P.RF / 2;
  const total = P.RF + P.RP;
  for (let round = 0; round < total; round++) {
    s = (round < halfF || round >= halfF + P.RP) ? externalRound(s, round) : internalRound(s, round);
  }
  return s;
}
// sponge compute_hash matching soroban-poseidon Poseidon2Sponge<3,F>:
// capacity (last cell) = len<<64, absorb into rate cells, squeeze state[0].
function hash(inputs) {
  const RATE = 2;
  const IV = mod(BigInt(inputs.length) << 64n);
  let state = [0n, 0n, IV];
  let idx = 0;
  for (let i = 0; i < inputs.length; i++) {
    if (idx === RATE) { state = perm(state); idx = 0; }
    state[idx] = mod(state[idx] + mod(inputs[i]));
    idx++;
  }
  state = perm(state); // squeeze
  return state[0];
}

const toHex = (x) => mod(x).toString(16).padStart(64, '0');

module.exports = { perm, hash, mod, r, toHex };

// self-test against the Spike-1 proven known answers
if (require.main === module) {
  const checks = [
    ['perm([0,1,2])[0]', toHex(perm([0n, 1n, 2n])[0]), '1b152349b1950b6a8ca75ee4407b6e26ca5cca5650534e56ef3fd45761fbf5f0'],
    ['hash([1,2])',      toHex(hash([1n, 2n])),         '389d7ccf1720fced1f4d22c769f41f1a7f34bfdd3f2435add4865687988a469b'],
    ['hash([1,2,3])',    toHex(hash([1n, 2n, 3n])),     '44097c9d838e75b7cb6bd6df687c9a33f3ccf1af1a848249b8235c22e3ab2c3d'],
    ['hash([1,2,3,4])',  toHex(hash([1n, 2n, 3n, 4n])), '71df4261c9a4ed1d6a36720a604354610b77bcc550c4e28cd5d2a0f2b0f44f99'],
    ['hash([1,2,3,4,5])',toHex(hash([1n,2n,3n,4n,5n])), '1f77eaf95fb20b7079445564b8a48725bf9f2975e5b531b93754dbae7b796cbe'],
  ];
  let ok = true;
  for (const [name, got, want] of checks) {
    const pass = got === want;
    ok = ok && pass;
    console.log((pass ? 'OK  ' : 'FAIL') + '  ' + name + ' = ' + got + (pass ? '' : '\n     want ' + want));
  }
  console.log(ok ? '\nALL POSEIDON2 VECTORS MATCH' : '\nMISMATCH');
  process.exit(ok ? 0 : 1);
}
