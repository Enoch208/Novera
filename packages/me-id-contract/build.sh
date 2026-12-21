#!/usr/bin/env bash
# Build the contract for ME Hub, whose virtual machine accepts only the
# original WebAssembly instruction set.
set -euo pipefail
cd "$(dirname "$0")"
cargo build --release --locked --lib --target wasm32-unknown-unknown
wasm-opt -Oz --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int \
  --enable-reference-types --enable-multivalue --enable-mutable-globals \
  --signext-lowering --llvm-memory-copy-fill-lowering --llvm-nontrapping-fptoint-lowering \
  --strip-debug --strip-producers --strip-target-features \
  target/wasm32-unknown-unknown/release/novera_me_id_rewards.wasm \
  -o artifacts/novera_me_id_rewards.wasm
shasum -a 256 artifacts/novera_me_id_rewards.wasm
