#!/bin/bash
set -euxo pipefail

echo "=== STARTING BUILD ==="
echo "PWD: $(pwd)"
echo "Directory listing at start:"
ls -R .

###############################################
# 1. Install Rust
###############################################
echo "=== INSTALLING RUST TOOLCHAIN ==="

export RUSTUP_HOME=/tmp/rustup
export CARGO_HOME=/tmp/cargo
export PATH="$CARGO_HOME/bin:$PATH"

curl https://sh.rustup.rs -sSf | sh -s -- -y --no-modify-path

rustup --version
cargo --version

###############################################
# 2. Install Linux target for backend
###############################################
echo "=== ADDING LINUX TARGET ==="
rustup target add x86_64-unknown-linux-gnu

###############################################
# 3. Build backend binary
###############################################
echo "=== BUILDING BACKEND BINARY (hello) ==="

cargo build \
  --release \
  --target x86_64-unknown-linux-gnu \
  --bin hello \
  --features native

echo "=== CHECKING BACKEND BINARY EXISTS ==="
ls -l target/x86_64-unknown-linux-gnu/release/ || true
ls -l target/x86_64-unknown-linux-gnu/release/hello || echo "BINARY NOT FOUND!"

###############################################
# 4. Prepare Vercel function folder
###############################################
echo "=== PREPARING VERCEL FUNCTION FOLDER ==="

mkdir -p api/hello

echo "Folder contents BEFORE copy:"
ls -l api/hello

###############################################
# 5. Copy backend binary into Vercel function
###############################################
echo "=== COPYING BACKEND BINARY ==="

chmod +x target/x86_64-unknown-linux-gnu/release/hello || echo "chmod failed"
cp target/x86_64-unknown-linux-gnu/release/hello api/hello/hello || echo "COPY FAILED"

echo "Folder contents AFTER copy:"
ls -l api/hello

###############################################
# 6. Build WASM frontend
###############################################
echo "=== BUILDING WASM FRONTEND ==="

rustup target add wasm32-unknown-unknown
cargo install trunk

trunk build --release

###############################################
# 7. Final diagnostics
###############################################
echo "=== FINAL PROJECT STRUCTURE ==="
ls -R .

echo "=== BUILD COMPLETE ==="
