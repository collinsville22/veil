// Veil runtime config — loaded (classic script) BEFORE veil-app.js so window.VEIL_CFG exists first.
// Auto-selects localhost for local dev; anything else uses your hosted backend.
//
// AFTER you deploy the backend (relayer + 2 indexers — see docs/DEPLOY.md), replace the three
// PROD placeholder origins below with your real URLs, then redeploy the frontend to Vercel.
// Each value is an ORIGIN (no trailing path): the app appends /relay, /sponsor, /events itself.
(function () {
  var host = location.hostname;
  var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '' || host === '0.0.0.0';

  window.VEIL_CFG = isLocal ? {
    relayer:     'http://localhost:8790',
    indexerXLM:  'http://localhost:8792',
    indexerUSDC: 'http://localhost:8793',
  } : {
    // Hosted backend (Render). See docs/DEPLOY.md.
    relayer:     'https://veil-relayer.onrender.com',
    indexerXLM:  'https://veil-indexer-xlm.onrender.com',
    indexerUSDC: 'https://veil-indexer-usdc.onrender.com',
    // rpc / horizon default to the public Stellar endpoints; override here only if you run your own.
  };
})();
