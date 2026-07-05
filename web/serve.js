// Minimal static server for the Veil web demo, with cross-origin-isolation headers
// (so snarkjs can use SharedArrayBuffer if available) + correct MIME types.
//   node serve.js   ->   http://localhost:8791
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8791;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
  '.json': 'application/json', '.wasm': 'application/wasm', '.zkey': 'application/octet-stream',
};
// Strict CSP: only self-hosted code runs. 'wasm-unsafe-eval' = the in-browser snarkjs/circom WASM
// prover; 'unsafe-inline' is style-only (inline style="" attrs, never script). connect-src lists the
// mainnet RPC, Horizon, and the local relayer (adjust RELAYER_ORIGIN for a hosted deployment).
const RELAYER_ORIGIN = process.env.RELAYER_ORIGIN || 'http://localhost:8790';
const INDEXER_ORIGIN = process.env.INDEXER_ORIGIN || 'http://localhost:8792 http://localhost:8793';
const BRIDGE_ORIGIN = process.env.BRIDGE_ORIGIN || 'https://1click.chaindefuser.com'; // NEAR Intents 1-Click API (bridge token list / quote / status) — browser calls it directly
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: https://stellar.myfilebase.com",
  `connect-src 'self' https://mainnet.sorobanrpc.com https://horizon.stellar.org https://api.stellar.expert ${RELAYER_ORIGIN} ${INDEXER_ORIGIN} ${BRIDGE_ORIGIN}`,
  "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'none'",
].join('; ');

http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, path.normalize(p));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Security-Policy': CSP,
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}).listen(PORT, () => console.log('Veil web demo: http://localhost:' + PORT));
