#!/bin/bash
ST=/root/.local/bin/stellar
for f in proven-mainnet spike0 veil-mainnet usdc-issuer; do
  ADDR=$("$ST" keys address "$f" 2>/dev/null)
  echo "$f $ADDR"
done
