import { makePoseidon2, buildWitness, deriveIdentity } from './veil-browser.js';
import { registerPasskey, unlockSeed } from './passkey.js';

// --- Seedless login: a passkey derives the wallet, no seed phrase ---
document.getElementById('login').addEventListener('click', async () => {
  const idEl = document.getElementById('identity');
  try {
    idEl.textContent = 'waiting for passkey…';
    let credId = localStorage.getItem('veil_cred');
    if (!credId) {
      const reg = await registerPasskey('veil');
      credId = reg.credId; localStorage.setItem('veil_cred', credId);
      if (!reg.prfSupported) { idEl.textContent = '⚠ passkey created but PRF unsupported here — try a platform passkey'; return; }
    }
    const seedHex = await unlockSeed(credId);
    const P = await (await fetch('./params.json')).json();
    const { hash } = makePoseidon2(P);
    const id = await deriveIdentity(hash, seedHex);
    idEl.innerHTML = '✓ logged in — your shielded address <code>veil:' + id.ak.slice(0, 16) + '…</code> (derived from your passkey, never a seed phrase)';
  } catch (e) {
    idEl.textContent = '✗ ' + e.message;
  }
});

const log = (m) => { const el = document.getElementById('out'); el.textContent += m + '\n'; el.scrollTop = el.scrollHeight; };
const setStatus = (m, ok) => { const s = document.getElementById('status'); s.textContent = m; s.className = ok === true ? 'ok' : ok === false ? 'bad' : ''; };

// fixed demo extDataHash (= keccak256(extData) mod r for the demo extData)
const EXT_DATA_HASH = 36634544623547336621119390171566523350698685739977749489633186208855728404351n;

document.getElementById('prove').addEventListener('click', async () => {
  document.getElementById('prove').disabled = true;
  document.getElementById('out').textContent = '';
  try {
    setStatus('loading Poseidon2 params…');
    const P = await (await fetch('./params.json')).json();
    const { hash } = makePoseidon2(P);
    log('✓ Poseidon2 ready (' + P.RC.length + ' round constants)');

    setStatus('building witness (client-side)…');
    const t0 = performance.now();
    const { input, expected } = buildWitness(hash, EXT_DATA_HASH);
    log('✓ witness built in ' + (performance.now() - t0).toFixed(0) + ' ms');
    log('  root = ' + BigInt(input.root).toString(16).slice(0, 24) + '…');

    setStatus('proving in your browser (this is the ZK part)…');
    const tp = performance.now();
    const { proof, publicSignals } = await window.snarkjs.groth16.fullProve(input, './transfer.wasm', './transfer_final.zkey');
    const proveMs = performance.now() - tp;
    log('✓ PROOF GENERATED in ' + (proveMs / 1000).toFixed(1) + ' s (in-browser, BLS12-381)');

    setStatus('verifying with the ceremony VK…');
    const vk = await (await fetch('./transfer_vk.json')).json();
    const ok = await window.snarkjs.groth16.verify(vk, publicSignals, proof);
    log('✓ public signals match circuit: ' + (JSON.stringify(publicSignals) === JSON.stringify(expected)));
    log('');
    log('nullifier[0] = ' + BigInt(publicSignals[0]).toString(16).slice(0, 24) + '…');
    log('outCommit[0] = ' + BigInt(publicSignals[2]).toString(16).slice(0, 24) + '…');
    log('publicAmount = ' + publicSignals[5] + '  (0 = private transfer)');
    log('');
    if (ok) { setStatus('✓ VERIFIED — a shielded payment proven in your browser in ' + (proveMs / 1000).toFixed(1) + 's', true); log('VERIFIED ✓  This proof is what Stellar validators check on-chain.'); }
    else { setStatus('✗ verification failed', false); }
  } catch (e) {
    setStatus('error: ' + e.message, false); log('ERROR: ' + e.stack);
  } finally {
    document.getElementById('prove').disabled = false;
  }
});
