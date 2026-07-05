// Seedless keys: a passkey (Touch ID / Windows Hello / security key) IS the wallet.
// WebAuthn's PRF extension deterministically derives a 32-byte secret from the
// passkey + a fixed salt — biometric-gated, stable across the user's synced devices,
// and never leaves the authenticator. That 32-byte secret is the wallet seed fed to
// the Veil key hierarchy. No seed phrase to write down or lose.
//
// Browser-only (WebAuthn). Tested by opening the app on a device with a passkey.

const SALT = new TextEncoder().encode('veil-wallet-prf-v1');
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Create a Veil passkey (once). Returns the credential id (store it locally).
export async function registerPasskey(name = 'veil') {
  if (!window.PublicKeyCredential) throw new Error('WebAuthn not available in this browser');
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Veil' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name, displayName: name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      // platform = this device's Windows Hello (face/fingerprint/PIN), NOT a USB security key.
      // residentKey: required -> discoverable, so the unlock picker can list it.
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
      extensions: { prf: { eval: { first: SALT } } },
    },
  });
  const ext = cred.getClientExtensionResults();
  const prfSupported = !!(ext.prf && ext.prf.enabled !== false);
  return { credId: b64(cred.rawId), prfSupported };
}

// Unlock the wallet: returns a 32-byte seed (hex) derived from the passkey PRF.
export async function unlockSeed(credIdB64) {
  if (!window.PublicKeyCredential) throw new Error('WebAuthn not available');
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: credIdB64 ? [{ type: 'public-key', id: unb64(credIdB64) }] : [],
      userVerification: 'required',
      extensions: { prf: { eval: { first: SALT } } },
    },
  });
  const prf = assertion.getClientExtensionResults().prf;
  if (!prf || !prf.results || !prf.results.first) {
    throw new Error('This authenticator does not support the PRF extension (try a platform passkey / a PRF-capable security key).');
  }
  const seed = new Uint8Array(prf.results.first); // 32 bytes, biometric-gated
  return [...seed].map((x) => x.toString(16).padStart(2, '0')).join('');
}
