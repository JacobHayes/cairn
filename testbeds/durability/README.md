# Durability testbed

The durability testbed (PRACTICES, Simulation with patina: Testbeds, `durability`). The service runs on
the real SQLite store in a directory of patina's simulated filesystem, under filesystem
faults (`EIO`, `ENOSPC`, `EINTR`, short reads and writes) and crash-restart with torn
writes. The question it answers: after every restart, does the state equal the replayed
log, and is every acknowledged commit still there? Exploratory: `mise run sim` runs it,
locally and nightly in CI; `mise run check` formats and lints it (its own Cargo workspace) and
runs its unit tests, but never simulates it.

## The program

- `plan.rs`: a seeded plan of 24 domain patches over three journeys and the deployment
  (journey creates, nodes, renames, transitions, edges, identity creates, some riding in a
  journey patch). A pure function of its seed; its tests apply every patch of 64 plans
  through the engine, so a rejection in a run is a finding.
- `ledger.rs`: the client's memory on the same disk: the plan's seed, an intent before
  each submission, each commit point the store's fault hook reports for the step in
  flight (`BetweenStateAndEvents` and the rest, so a crash selector can land right after one),
  and the acknowledgement with its revision. Each entry is checksummed and synced before
  the client acts on it; a torn last entry is cut off on reopen.
- `world.rs`: the service over `SqliteStore` as a composition root builds it, opened again
  after a failed open as a supervisor would start the server again. One client
  submits each step until it is answered, retrying a failed write with the same patch id
  (H5) and reopening the store after three failures in a row, unless the store has failed
  closed, which ends the run `unavailable`. Buggify sites lose an
  acknowledgement (the resend must be answered from the receipt) and reopen the store
  between steps.
- `audit.rs`: the invariants, read from the store: every acknowledged step has its events
  and its receipt at the acknowledged revision; a commit is whole or absent; the log holds
  only planned, submitted steps, once each, as a prefix of the plan; every journey and the
  deployment equal the engine's replay of the log from empty (J3). Each broken invariant
  is a `violation` verdict and the run exits 1.
- `restart.rs`: in an incarnation that starts on an existing ledger, before the store
  opens it notes the step in flight, its last commit point, and whether SQLite's
  write-ahead log holds a partly written frame; after the restart audit it fires the crash oracles and checks
  that the step in flight, resubmitted, is answered from its receipt exactly when it
  landed.

Arguments: `--dir`, `--steps`, `--plan-seed`, `--must-complete`, `--bug ack-before-commit` (the planted
client bug). A run ends with a `pass` verdict
whose detail is echoed as `DURABILITY_RESULT outcome=complete ...`, or `outcome=unavailable`
when the store did not open on an erroring disk or failed closed (the server would exit and
be restarted).

```
cargo build --release --locked
patina run --config patina.toml --seed 1 --faults crash
mise run sim     # every leg of sim.sh, from the repository root
```

## sim.sh

Its comments say what each leg checks, and `patina.toml` which oracles each sweep may leave
unmet. In the leg that crashes under disk errors, a run whose store fails closed ends
`unavailable`, as one whose store does not open does. The testbed does not judge a failed
sync itself: that path is pinned by the store's deterministic test (the store finding below).

No check here depends on one seed's outcome: a seed reproduces a run on one binary only.

## Findings

Each finding is recorded in `decisions/`, linked at the end of its item.

- **Store: a commit it cannot settle fails it closed.** After a failed log `fsync` the
  store fails closed and the server exits for its supervisor to restart; every open drops
  the files' cached pages first. Patina keeps the dirty data of a failed fsync (Linux drops
  it) and accepts `posix_fadvise` without changing anything, so a run cannot show the
  restart reading from disk: the world ends the run when the store fails closed, instead
  of reopening it in-process. The rule is pinned by
  `crates/tests/tests/integration/store_sqlite/conformance/conformance/fail_closed.rs`,
  which injects the failure in place of the `COMMIT`; the testbed does not judge sync
  failures. Recorded in
  [`decisions/2026-10-21-the-store-is-sqlite-with-one-writer.md`](../../decisions/2026-10-21-the-store-is-sqlite-with-one-writer.md).
- **SQLite: a `SIGBUS` in the log index, and fail-closed on every write fault.** With SQLite's default VFS, two campaign generations died of `SIGBUS` writing the
  write-ahead log's index into a memory-mapped `-shm` file. The cause is patina's: the shim
  loads a newly mapped file with one fault-injected read and sizes the mapping to what that
  read returned, so a short read leaves pages past it unbacked, which Linux never does (a
  mapping's size is the file's). The store now opens on `unix-excl`, which keeps that index
  in memory, so nothing is mapped. SQLite writes a
  commit's log frames only at `COMMIT`, so any write fault in a commit fails the store
  closed: leg 6 completes few runs, with no invariant broken. A
  read fault can answer "database disk image is malformed": SQLite reports `EIO` on a read as
  `SQLITE_IOERR_CORRUPTFS`; the retry succeeds. The world retries a failed open, as a
  supervisor's restart would, since SQLite opens again cleanly in-process. Recorded in
  [`decisions/2026-10-21-the-store-is-sqlite-with-one-writer.md`](../../decisions/2026-10-21-the-store-is-sqlite-with-one-writer.md).
- Shared with the multiplayer testbed: kebab-case literal site labels
  and verdicts rather than `always!`
  ([`decisions/2026-10-18-testbed-invariants-stay-verdicts.md`](../../decisions/2026-10-18-testbed-invariants-stay-verdicts.md)).
