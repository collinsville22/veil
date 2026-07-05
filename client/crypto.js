// Veil client crypto: key hierarchy (matches the circuit) + note encryption.
// Runs in Node and the browser (uses WebCrypto-compatible primitives via Node's crypto).
const crypto = require('crypto');
const { hash, r } = require('../prover/poseidon2');

const TAG_PK = 1n, TAG_NK = 7n;

// reduce wide bytes to a field element (canonical, no 32-byte truncation bias)
function toField(buf) { return BigInt('0x' + Buffer.from(buf).toString('hex')) % r; }

// Derive the full key set from a 32-byte seed (later: seed = passkey PRF output).
function deriveKeys(seedHex) {
  const seed = Buffer.from(seedHex, 'hex');
  const ask = toField(crypto.createHash('sha512').update(Buffer.concat([seed, Buffer.from('veil-spend')])).digest());
  const ak = hash([TAG_PK, ask]);
  const nk = hash([TAG_NK, ask]);
  // X25519 encryption keypair for note discovery (incoming-view key)
  const encSeed = crypto.createHash('sha256').update(Buffer.concat([seed, Buffer.from('veil-enc')])).digest();
  const encKp = crypto.createECDH ? null : null;
  // Node x25519 via KeyObject
  const priv = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), encSeed]),
    format: 'der', type: 'pkcs8',
  });
  const pub = crypto.createPublicKey(priv);
  const encPk = pub.export({ format: 'der', type: 'spki' }).slice(-32); // raw 32-byte x25519 pub
  return { ask, ak, nk, encSk: priv, encPkHex: encPk.toString('hex'),
           akHex: ak.toString(16).padStart(64, '0') };
}

function x25519PubFromRaw(rawHex) {
  return crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.from(rawHex, 'hex')]),
    format: 'der', type: 'spki',
  });
}

// Encrypt a note {amount, blinding, label} to a recipient's encPk (hex).
// enc = ephPub(32) || iv(12) || tag(16) || ciphertext
function encryptNote(note, recipientEncPkHex) {
  const eph = crypto.generateKeyPairSync('x25519');
  const ephPubRaw = eph.publicKey.export({ format: 'der', type: 'spki' }).slice(-32);
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: x25519PubFromRaw(recipientEncPkHex) });
  const key = crypto.createHash('sha256').update(shared).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const pt = Buffer.from(JSON.stringify({ a: note.amount.toString(), b: note.blinding.toString(), l: note.label.toString() }));
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([ephPubRaw, iv, tag, ct]).toString('hex');
}

// Try to decrypt; returns the note or null if not ours.
function decryptNote(encHex, encSk) {
  try {
    const buf = Buffer.from(encHex, 'hex');
    const ephPubRaw = buf.slice(0, 32), iv = buf.slice(32, 44), tag = buf.slice(44, 60), ct = buf.slice(60);
    const shared = crypto.diffieHellman({ privateKey: encSk, publicKey: x25519PubFromRaw(ephPubRaw.toString('hex')) });
    const key = crypto.createHash('sha256').update(shared).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    const o = JSON.parse(pt.toString());
    return { amount: BigInt(o.a), blinding: BigInt(o.b), label: BigInt(o.l) };
  } catch (e) { return null; }
}

module.exports = { deriveKeys, encryptNote, decryptNote, toField };

// self-test: Alice sends a note to Bob; Bob decrypts, Carol cannot.
if (require.main === module) {
  const bob = deriveKeys('bb'.repeat(32));
  const carol = deriveKeys('cc'.repeat(32));
  const note = { amount: 120n, blinding: 601n, label: 0n };
  const enc = encryptNote(note, bob.encPkHex);
  const bobGot = decryptNote(enc, bob.encSk);
  const carolGot = decryptNote(enc, carol.encSk);
  const ok = bobGot && bobGot.amount === 120n && bobGot.blinding === 601n && carolGot === null;
  console.log('Bob decrypts:', bobGot);
  console.log('Carol decrypts (should be null):', carolGot);
  console.log('ak(bob)=', bob.akHex.slice(0, 16), ' encPk(bob)=', bob.encPkHex.slice(0, 16));
  console.log(ok ? 'NOTE ENCRYPTION OK' : 'FAIL');
  process.exit(ok ? 0 : 1);
}
