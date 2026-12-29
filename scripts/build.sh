#!/bin/sh
# Compiles the contracts and refreshes artifacts/. Needs Rust and stellar-cli.
# Everything else in this repository runs on the committed artifacts.
set -e
cd "$(dirname "$0")/.."
stellar contract build --locked --out-dir artifacts "$@"
(cd artifacts && shasum -a 256 -- *.wasm > SHA256SUMS && cat SHA256SUMS)
