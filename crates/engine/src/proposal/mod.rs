//! Proposal documents (I6, C14): resolving review items into the mutations a proposal
//! applies, and previewing what they would do.

mod fold;
mod preview;
mod resolve;

#[cfg(feature = "testing")]
pub(crate) use fold::fold_counted;
pub use fold::{Taken, fold};
pub use preview::{Candidate, candidate, destination_after, preview, preview_of};

pub(crate) use resolve::item_node;
pub use resolve::{Resolved, resolve, resolve_partial};
