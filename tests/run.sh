#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
for file in *.js; do node --check "$file"; done
node --test tests/data.test.cjs
baseline=$(mktemp -d)
trap 'rm -rf -- "$baseline"' EXIT
git archive --output="$baseline/base.tar" ac7691b1fd583300506285fc6f552bfeba1f5db1
tar -xf "$baseline/base.tar" -C "$baseline"
VC_BASELINE="$baseline" python3 tests/browser.py
python3 tests/browser.py
python3 tests/interruption.py
python3 tests/isolation.py "$baseline"
