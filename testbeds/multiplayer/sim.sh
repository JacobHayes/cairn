#!/usr/bin/env bash
# The multiplayer testbed's legs of `mise run sim` (PRACTICES, Simulation with
# patina). Not part of `mise run check`. Each leg fails loudly; none skips.
#
#   1. code: the unit tests (rustfmt and clippy are the check ladder's lint step);
#   2. build: release binary for unmodified-binary simulation under patina;
#   3. determinism: recorded runs replay identically under `patina replay`;
#   4. smoke sweep: buggify + multi-thread scheduling (`--target smoke`) with
#      `patina.toml` enforcing `dst/rules.yaml` and per-target `allow-unmet`;
#   5. net sweep: network-faulted sweep (`--target net`) under `--faults net`.
#
# Each sweep has enough seeds that missing an oracle it requires is rarer than one night in
# 1,000; the rarest (a resubmission answered from its receipt, leg 5) holds in about 13% of runs.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf 'sim: multiplayer: %s\n' "$*"; }
fail() {
  say "FAILED: $*" >&2
  exit 1
}
command -v patina >/dev/null || fail "patina is missing: run mise install"

cargo test --locked || fail "unit tests failed"
say "leg 1 passed: code"

cargo build --release --locked || fail "cargo build --release"
say "leg 2 passed: built release binary"

out=target/patina
rm -rf "$out"
mkdir -p "$out"

for seed in 1 2; do
  patina run --config patina.toml --seed "$seed" --out "$out/seed-$seed" \
    >"$out/seed-$seed.log" 2>&1 || {
    cat "$out/seed-$seed.log" >&2
    fail "seed $seed failed"
  }
  patina replay "$out/seed-$seed" >"$out/seed-$seed-replay.log" 2>&1 || {
    cat "$out/seed-$seed-replay.log" >&2
    fail "seed $seed replay failed"
  }
done
say "leg 3 passed: recorded runs replay identically"

patina sweep --config patina.toml --target smoke --seeds 1..64 \
  --faults buggify --out "$out/smoke" \
  >"$out/smoke.log" 2>&1 || {
  cat "$out/smoke.log" >&2
  fail "smoke sweep failed"
}
say "leg 4 passed: smoke sweep (64 seeds, buggify, rules.yaml + allow-unmet)"

patina sweep --config patina.toml --target net --seeds 1..100 \
  --faults net --out "$out/net" \
  >"$out/net.log" 2>&1 || {
  cat "$out/net.log" >&2
  fail "net sweep failed"
}
say "leg 5 passed: net sweep (100 seeds, net faults, rules.yaml + allow-unmet)"
