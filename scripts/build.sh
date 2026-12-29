#!/bin/sh
# Compiles the contracts and refreshes artifacts/. Needs Rust and stellar-cli.
# Everything else in this repository runs on the committed artifacts.
set -e
cd "$(dirname "$0")/.."
build() { stellar contract build --locked --out-dir artifacts "$@"; }

# The adapter comes first: the Cliquet contract carries a copy of it.
build --package cliquet-adapter
build --package cliquet
build --package demo-vault --features fixed
mv artifacts/demo_vault.wasm artifacts/demo_vault_fixed.wasm
build --package demo-vault
build --package cliquet-playground

# Not a contract: the patch engine for browsers and Node.
cargo build --locked --release --target wasm32v1-none --package cliquet-patch-web
cp target/wasm32v1-none/release/cliquet_patch_web.wasm artifacts/patch_engine.wasm

(cd artifacts && shasum -a 256 -- *.wasm | tee SHA256SUMS)
