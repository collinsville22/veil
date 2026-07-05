// Browser+Node note crypto for the dynamic wallet. Primitives are injected so the
// SAME logic runs in the browser (CDN @noble) and Node (node_modules @noble).
// Scheme: X25519 ECDH -> SHA-256 -> AES-256-GCM. Layout: ephPk(32) || iv(12) || ct‖tag.
export function makeNoteCrypto({ x25519, sha256, gcm, randomBytes }) {
  const concat = (...a) => { const t = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { t.set(x, o); o += x.length; } return t; };
  const utf8 = (s) => new TextEncoder().encode(s);
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

  // Deterministic X25519 incoming-view keypair from a 32-byte seed (e.g. passkey PRF).
  function deriveEncKeys(seedHex) {
    const seed = unhex(seedHex);
    const scalar = sha256(concat(seed, utf8('veil-enc')));
    return { encSk: scalar, encPkHex: hex(x25519.getPublicKey(scalar)) };
  }
  // Encrypt {amount, blinding, label} to a recipient's encPk (hex).
  function encryptNote(note, recipientEncPkHex) {
    const ephSk = randomBytes(32);
    const ephPk = x25519.getPublicKey(ephSk);
    const key = sha256(x25519.getSharedSecret(ephSk, unhex(recipientEncPkHex)));
    const iv = randomBytes(12);
    const pt = utf8(JSON.stringify({ a: note.amount.toString(), b: note.blinding.toString(), l: note.label.toString() }));
    const ct = gcm(key, iv).encrypt(pt);
    return hex(concat(ephPk, iv, ct));
  }
  // Trial-decrypt; returns the note or null if not ours.
  function decryptNote(encHex, encSk) {
    try {
      const buf = unhex(encHex);
      const ephPk = buf.slice(0, 32), iv = buf.slice(32, 44), ct = buf.slice(44);
      const key = sha256(x25519.getSharedSecret(encSk, ephPk));
      const o = JSON.parse(new TextDecoder().decode(gcm(key, iv).decrypt(ct)));
      return { amount: BigInt(o.a), blinding: BigInt(o.b), label: BigInt(o.l) };
    } catch (e) { return null; }
  }
  return { deriveEncKeys, encryptNote, decryptNote };
}
