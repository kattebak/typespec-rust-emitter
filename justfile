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
    npx tsp format test/example/main.tsp 'tsp/*.tsp'
    rustfmt --edition 2024 rust/*.rs test/rust/src/bin/*.rs test/rust/tests/*.rs

lint:
    npx biome check --error-on-warnings .
    npx tsc -p test/tsconfig.json
    npx tsp format --check test/example/main.tsp 'tsp/*.tsp'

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
    npx tsp compile {{ main }} --config test/tspconfig.yaml --output-dir "$PWD/build/{{ name }}"
    npx tsx test/samples.ts {{ name }} build/{{ name }}

# Check what `generate` wrote: format, Clippy and the samples.
rust:
    cd test/rust && cargo fmt --check
    cd test/rust && cargo clippy --release --all-targets -- -D warnings
    cd test/rust && cargo test --release -- --show-output

check: lint test-unit generate rust

# Make the package that a release holds.
pack:
    rm -rf build/package
    mkdir -p build/package
    npm pack --pack-destination build/package

# Install the package from a file or an address, away from this folder, and use it.
installs package:
    #!/usr/bin/env bash
    set -euo pipefail
    folder=$(mktemp -d)
    trap 'rm -rf "$folder"' EXIT
    cp test/example/main.tsp test/tspconfig.yaml "$folder"
    package=$(realpath -q {{ package }} || echo {{ package }})
    cd "$folder"
    npm init --yes > npm.log
    npm install --no-audit --no-fund "$package"
    npx tsp compile main.tsp --config tspconfig.yaml --output-dir "$folder/out"
    test -s out/rust/commands.rs

# Put the version of package.json on a GitHub release and install it from there. A commit
# that didn't make the release of its version has nothing to do. CI runs this.
release: pack
    #!/usr/bin/env bash
    set -euo pipefail
    version=v$(node -p 'require("./package.json").version')
    head=$(git rev-parse HEAD)
    if ! gh release view "$version" > build/package/release.txt; then
        gh release create "$version" build/package/*.tgz --target "$head" --generate-notes
    elif [ "$(gh release view "$version" --json targetCommitish --jq .targetCommitish)" != "$head" ]; then
        echo "$version is released already."
        exit
    fi
    just installs "$(gh release view "$version" --json assets --jq '.assets[0].url')"
