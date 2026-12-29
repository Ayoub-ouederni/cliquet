#!/bin/sh
# Compiles the contracts and refreshes artifacts/. Needs Rust and stellar-cli.
# Everything else in this repository runs on the committed artifacts.
set -e
cd "$(dirname "$0")/.."
# The adapter comes first: the Cliquet contract carries a copy of it.
for package in cliquet-adapter cliquet demo-vault; do
    stellar contract build --locked --package "$package" --out-dir artifacts
done
(cd artifacts && shasum -a 256 -- *.wasm | tee SHA256SUMS)
