# The commit of remit-mail/reader whose contract the tests use.
remit := "205184d93125d739336b2346cdf05063955ae8b9"

default:
    @just --list

install:
    npm ci --no-audit --no-fund

build:
    npx tsc

fix:
    npx biome check --write .
    cargo fmt --manifest-path test/rust/Cargo.toml

lint:
    npx biome check --error-on-warnings .
    npx tsc -p test/tsconfig.json

test-unit:
    node --test --import=tsx 'src/*.test.ts'

# Fetch remit's contract.
contract:
    rm -rf build/remit/contract
    mkdir -p build/remit/contract
    curl -fsSL https://github.com/remit-mail/reader/archive/{{ remit }}.tar.gz | tar -xz -C build/remit/contract --strip-components=2 reader-{{ remit }}/typespec

# Write Rust types and samples for both contracts.
generate: build contract
    just emit example test/example/main.tsp
    just emit remit build/remit/contract/main.tsp

[private]
emit name main:
    npx tsp compile {{ main }} --config test/tspconfig.yaml --output-dir "$PWD/build/{{ name }}"
    npx tsx test/samples.ts {{ name }} build/{{ name }}

# Check what `generate` wrote: format, Clippy and the samples.
rust:
    cd test/rust && cargo fmt --check
    cd test/rust && cargo clippy --release --all-targets -- -D warnings
    cd test/rust && cargo test --release -- --show-output

check: lint test-unit generate rust
