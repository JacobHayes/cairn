//! The pure engine (ARCHITECTURE, Engine): the graph model, the one write path (`apply`),
//! the per-kind state machines, derive and its projections, events, and replay. No I/O: the
//! clock, the actor, and every record a patch reads arrive as arguments, and an accepted
//! patch comes back as a change set for the host to commit.
#![forbid(unsafe_code)]

mod cascade;
mod compose;
pub mod derive;
mod edit;
pub mod format;
pub mod graph;
mod identity;
mod insertion;
mod insertion_plan;
mod mutate;
pub mod pipeline;
pub mod project;
pub mod proposal;
pub mod reads;
pub mod records;
pub mod replay;
pub mod rules;
mod save;
mod stages;
#[cfg(feature = "testing")]
pub mod testing;
pub mod transition;
pub mod trial;
mod validate;

pub use cascade::plan_removal;
pub use derive::{Derived, check_plan, consequences, derive};
pub use format::{export, from_file, import};
pub use graph::{Document, Graph, Tree};
pub use insertion_plan::plan_insertion;
pub use pipeline::{Applied, ApplyInputs, apply};
pub use project::{DerivedJourney, DraftContext, ProjectionError, history};
pub use proposal::{
    Candidate, Taken, candidate, destination_after, fold, preview, preview_of, resolve,
    resolve_partial,
};
pub use reads::{Reads, reads};
pub use records::Records;
pub use replay::replay;
pub use save::{DraftError, save_as_route};
pub use trial::trial;
