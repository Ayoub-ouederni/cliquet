#!/bin/sh
# Compiles the contracts and refreshes artifacts/. Needs Rust and stellar-cli.
# Everything else in this repository runs on the committed artifacts.
set -e
cd "$(dirname "$0")/.."
build() { stellar contract build --locked --out-dir artifacts "$@"; }

# Panic messages name source files: leave out the folders of this computer.
registry="${CARGO_HOME:-$HOME/.cargo}"
anywhere="--remap-path-prefix=$registry=cargo --remap-path-prefix=$PWD=."

# The adapter comes first: the Cliquet contract carries a copy of it.
build --package cliquet-adapter
build --package cliquet
build --package demo-vault --features fixed
mv artifacts/demo_vault.wasm artifacts/demo_vault_fixed.wasm
build --package demo-vault
build --package cliquet-playground

# A trap for the connector to fall into, in the tests.
build --package bait-token

# Not a contract: the patch engine for browsers and Node.
RUSTFLAGS="$anywhere" \
  cargo build --locked --release --target wasm32v1-none --package cliquet-patch-web
cp target/wasm32v1-none/release/cliquet_patch_web.wasm artifacts/patch_engine.wasm

# Not a contract either: a whole Stellar network, for playing offline.
RUSTFLAGS="$anywhere" \
  cargo build --locked --profile practice --target wasm32-unknown-unknown --package cliquet-local-network
cp target/wasm32-unknown-unknown/practice/cliquet_local_network.wasm artifacts/local_network.wasm

(cd artifacts && shasum -a 256 -- *.wasm | tee SHA256SUMS)
