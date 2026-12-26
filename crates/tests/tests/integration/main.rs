//! Every library crate's integration tests, built as one test binary so the workspace's
//! dependencies are linked once rather than once per crate (and each fresh executable is
//! scanned once on its first run). Each directory beside this one is the tests of the crate it
//! is named for, and each file in it a module; a test is named `<crate>::<file>::<test>`, and a
//! new test file is declared in its crate's `mod.rs` as `mod <file>;`. The steps of the validation
//! ladder pick tests by module path: `property::`, `conformance::` and `in_process::` (the
//! integration step), `cost::`, everything else in the unit step; scripts/ladder-tests counts each test for its crate.
//! The tests that run a binary of their own crate (`cairn`, `cairn-schema`) stay in those crates,
//! since Cargo only names a binary to the integration tests of its own package.

// A file's tests sit in a module named for that file or for the step that runs them, so
// the path often repeats a name (`notifier::notifier::`).
#![allow(clippy::module_inception)]
// Integration test harnesses freely spawn background servers and concurrent tasks.
#![allow(clippy::disallowed_methods)]

mod api;
mod architecture;
mod assistant;
mod auth;
mod engine;
mod fixtures;
mod mcp;
mod people;
mod served_text;
mod service;
mod store;
mod store_sqlite;
mod wasm;
