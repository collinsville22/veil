# Veil relayer launcher — runs on YOUR machine with YOUR veil-mainnet key.
# The secret is read locally and never leaves this process. Gasless deposits + sends.
$ErrorActionPreference = 'Stop'
Write-Host "Reading veil-mainnet key from your local Stellar keystore..." -ForegroundColor Cyan
$S = (wsl bash -lc "/root/.local/bin/stellar keys show veil-mainnet").Trim()
if (-not $S.StartsWith('S')) { Write-Error "Could not read veil-mainnet secret (got: $S)"; exit 1 }

$env:CONTRACT       = 'CB44YIJOK7S6LT4DSJF6MH3KRACTY5ETGCYICZBJEX6KMMIOH2NFCUS7'
$env:RELAYER_SECRET = $S
$env:RPC            = 'https://mainnet.sorobanrpc.com'
$env:PASSPHRASE     = 'Public Global Stellar Network ; September 2015'
$env:PORT           = '8790'

Set-Location "$PSScriptRoot\client"
Write-Host "Starting Veil relayer on :8790 (mainnet vault CB44YIJO...)" -ForegroundColor Green
node relayer.js
