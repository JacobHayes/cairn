#!/usr/bin/env bash
# The durability testbed's legs of `mise run sim` (PRACTICES, Simulation with
# patina). Not part of `mise run check`. Each leg fails loudly; none skips.
#
#   1. code: the unit tests (rustfmt and clippy are the check ladder's lint step);
#   2. build: release binary for unmodified-binary simulation under patina;
#   3. determinism: a crash-restart run replays identically under `patina replay`;
#   4. smoke sweep: buggify + disk faults with `patina.toml` (`--target smoke`) enforcing
#      `dst/rules.yaml` and per-target `allow-unmet` coverage scoping;
#   5. crash sweep: one run per crash point of each seed (`--target crash`), so every point
#      of a commit is hit whatever a seed draws; every run must reopen its store and complete;
#   6. crash under errors: crash-restart combined with disk faults (`--target crash-errors`),
#      also crashing during recovery.
#
# A sweep over drawn faults has enough seeds that missing an oracle it requires is rarer than
# one night in 1,000; the rarest (an interrupted commit that landed, leg 6) holds in about 3%
# of runs.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf 'sim: durability: %s\n' "$*"; }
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

patina run --config patina.toml --seed 3 --faults crash --out "$out/replay-run" \
  >"$out/replay-run.log" 2>&1 || {
  cat "$out/replay-run.log" >&2
  fail "recorded crash run failed"
}
patina replay "$out/replay-run" >"$out/replay.log" 2>&1 || {
  cat "$out/replay.log" >&2
  fail "patina replay failed"
}
say "leg 3 passed: crash-restart run replays identically"

patina sweep --config patina.toml --target smoke --seeds 1..64 \
  --faults buggify,disk --out "$out/smoke" \
  >"$out/smoke.log" 2>&1 || {
  cat "$out/smoke.log" >&2
  fail "smoke sweep failed"
}
say "leg 4 passed: smoke sweep (64 seeds, buggify+disk, rules.yaml + allow-unmet)"

patina sweep --config patina.toml --target crash --seeds 1..2 \
  --crash-points --out "$out/crash" \
  -- ./target/release/cairn-durability --must-complete \
  >"$out/crash.log" 2>&1 || {
  cat "$out/crash.log" >&2
  fail "crash sweep failed"
}
rm -rf "$out/crash" # a few GiB, and nothing to look into once it passed
say "leg 5 passed: crash sweep (2 seeds, every crash point, rules.yaml + allow-unmet)"

patina sweep --config patina.toml --target crash-errors --seeds 1..400 \
  --faults crash,disk,buggify --out "$out/crash-errors" \
  >"$out/crash-errors.log" 2>&1 || {
  cat "$out/crash-errors.log" >&2
  fail "crash-errors sweep failed"
}
say "leg 6 passed: crash-errors sweep (400 seeds, crash+disk+buggify, rules.yaml + allow-unmet)"
