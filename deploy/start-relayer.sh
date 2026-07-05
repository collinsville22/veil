#!/usr/bin/env bash
# Boot the Veil relayer on a host: configure the mainnet network alias, import the signing
# identity from a SECRET env var (you set it in the host's secret manager — it never touches
# the repo), then run relayer.js (which signs via the CLI keystore, unchanged).
set -euo pipefail

NET="${NETWORK:-mainnet}"
RPC_URL="${RPC:-https://mainnet.sorobanrpc.com}"
PASSPHRASE="Public Global Stellar Network ; September 2015"
IDENT="${SOURCE:-veil-mainnet}"

# 1) Ensure the network alias the relayer signs against exists.
stellar network add "$NET" --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" >/dev/null 2>&1 || true

# 2) Import the relayer identity from $RELAYER_SECRET_KEY (host secret; set it in Railway/Render/Fly).
#    NOTE: the exact `stellar keys add` flags are CLI-version dependent — verify against your version.
if [ -n "${RELAYER_SECRET_KEY:-}" ]; then
  if ! stellar keys address "$IDENT" >/dev/null 2>&1; then
    printf '%s' "$RELAYER_SECRET_KEY" | stellar keys add "$IDENT" --secret-key >/dev/null 2>&1 \
      || echo "[start] 'stellar keys add' failed — check your CLI version's flag for importing a secret key."
  fi
else
  echo "[start] WARNING: RELAYER_SECRET_KEY is not set — the relayer cannot sign. Set it as a host secret."
fi

# 3) Run the relayer (gasless /relay + CAP-0033 /sponsor). VAULTS/CONTRACT/PORT come from env.
exec node relayer.js
