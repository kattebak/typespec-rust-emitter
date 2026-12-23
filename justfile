# The commit of remit-mail/reader whose contract the tests use.
remit := "205184d93125d739336b2346cdf05063955ae8b9"

default:
    @just --list

install:
    npm ci --no-audit --no-fund

build:
    node_modules/.bin/tsc

fix:
    node_modules/.bin/biome check --write .
    node_modules/.bin/tsp format test/example/main.tsp 'tsp/*.tsp'
    rustfmt --edition 2024 rust/*.rs test/rust/src/bin/*.rs test/rust/tests/*.rs

lint:
    node_modules/.bin/biome check --error-on-warnings .
    node_modules/.bin/tsc -p test/tsconfig.json
    node_modules/.bin/tsp format --check test/example/main.tsp 'tsp/*.tsp'

test-unit: build
    node --test --import=tsx 'src/*.test.ts'

# Fetch remit's contract.
contract:
    rm -rf build/remit/contract
    mkdir -p build/remit/contract
    curl -fsSL https://github.com/remit-mail/reader/archive/{{ remit }}.tar.gz | tar -xz -C build/remit/contract --strip-components=2 reader-{{ remit }}/typespec

# Write Rust and samples for both contracts.
generate: build contract
    just emit example test/example/main.tsp
    just emit remit build/remit/contract/main.tsp

[private]
emit name main:
    node_modules/.bin/tsp compile {{ main }} --config test/tspconfig.yaml --output-dir "$PWD/build/{{ name }}"
    node_modules/.bin/tsx test/samples.ts {{ name }} build/{{ name }}

# Check what `generate` wrote: format, Clippy and the samples.
rust:
    cd test/rust && cargo fmt --check
    cd test/rust && cargo clippy --locked --release --all-targets -- -D warnings
    cd test/rust && cargo test --locked --release -- --show-output

check: lint test-unit generate rust

# Make the package that a release holds.
pack:
    rm -rf build/package
    mkdir -p build/package
    npm pack --pack-destination build/package

# Install the file that `pack` made, from a path or an address, away from this folder, and
# use it. Anything else that comes along has to be in the lockfile.
installs package:
    #!/usr/bin/env bash
    set -euo pipefail
    package={{ quote(package) }}
    if [ -z "$package" ]; then
        echo "There is no path or address to install the package from." >&2
        exit 1
    fi
    if [ -f "$package" ]; then package=$(realpath "$package"); fi
    integrity=sha512-$(openssl dgst -sha512 -binary build/package/*.tgz | openssl base64 -A)
    folder=$(mktemp -d)
    trap 'rm -rf "$folder"' EXIT
    cp package.json package-lock.json test/installs.mjs test/example/main.tsp "$folder"
    cd "$folder"
    npm pkg set name=installs
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
    cp package-lock.json locked.json
    npm install --omit=dev --ignore-scripts --no-audit --no-fund "$package"
    node installs.mjs "$integrity"
    node_modules/.bin/tsp compile main.tsp --emit @kattebak/typespec-rust-emitter --output-dir "$folder/out"
    test -s out/@kattebak/typespec-rust-emitter/commands.rs
