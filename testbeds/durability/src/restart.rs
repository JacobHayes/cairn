//! What a restarted incarnation learns before and after it opens the store: the step that
//! was in flight when the process stopped, the last commit point the store reported for it,
//! and whether the crash left a torn tail on SQLite's write-ahead log, which the store's open
//! must discard (SQLite's frame-level atomicity: a frame cut short, or one whose checksum
//! does not follow from the frames before it, ends recovery).
//!
//! The coverage oracles here fire only in a restarted incarnation, so only the sweeps that
//! crash the machine require them (`patina.toml`).

use std::collections::BTreeSet;
use std::path::Path;

use cairn_service::Written;

use crate::audit::Audit;
use crate::ledger::{Entry, Ledger, read_if_present};
use crate::world::{Stop, World, database, report_violation};

/// The write-ahead log's header length.
const LOG_HEADER_LENGTH: usize = 32;
/// A frame's header length; the page follows it.
const FRAME_HEADER_LENGTH: usize = 24;

/// What the disk and the ledger say before the store opens.
pub struct Before {
    in_flight: Option<usize>,
    last_point: Option<String>,
    torn_tail: bool,
    log_bytes: usize,
    ledger_torn_bytes: u64,
}

impl Before {
    pub fn read(directory: &Path, ledger: &Ledger) -> Result<Before, Stop> {
        let mut in_flight = None;
        let mut last_point = None;
        for entry in ledger.entries() {
            match entry {
                Entry::Intent { index } => {
                    in_flight = Some(*index);
                    last_point = None;
                }
                Entry::Ack { .. } => in_flight = None,
                Entry::Point { point, .. } => last_point = Some(point.clone()),
                Entry::Plan { .. } | Entry::Restart => {}
            }
        }
        let mut log = database(directory).into_os_string();
        log.push("-wal");
        let bytes = read_if_present(&log.into()).map_err(|error| Stop::Abort {
            label: "durability-store-files-readable",
            detail: error.to_string(),
        })?;
        Ok(Before {
            in_flight,
            last_point: last_point.filter(|_| in_flight.is_some()),
            torn_tail: bytes.as_deref().is_some_and(torn),
            log_bytes: bytes.as_ref().map_or(0, Vec::len),
            ledger_torn_bytes: ledger.torn_bytes,
        })
    }

    /// Fires the restart oracles once the restart audit has passed, and answers the step
    /// in flight with whether its commit landed.
    pub fn observe(&self, audit: &Audit) -> Option<(usize, bool)> {
        patina_dst::sometimes!(
            !audit.committed.is_empty(),
            "durability-restart-recovered-commits"
        );
        patina_dst::sometimes!(self.torn_tail, "durability-torn-log-tail-discarded");
        let in_flight = self.in_flight?;
        let landed = audit.committed.contains(&in_flight);
        patina_dst::sometimes!(!landed, "durability-crash-interrupted-commit-lost");
        patina_dst::sometimes!(landed, "durability-crash-interrupted-commit-landed");
        let between = self.last_point.as_deref() == Some("BetweenStateAndEvents");
        patina_dst::sometimes!(between, "durability-crash-between-state-and-events");
        eprintln!(
            "DURABILITY_RESTART in_flight={in_flight} landed={landed} last_point={} torn_tail={} log_bytes={} ledger_torn_bytes={}",
            self.last_point.as_deref().unwrap_or("none"),
            self.torn_tail,
            self.log_bytes,
            self.ledger_torn_bytes,
        );
        Some((in_flight, landed))
    }
}

/// Whether a write-ahead log holds a frame only part of which was written. The header names
/// the page size (bytes 8 to 11, big-endian), and every frame is its header and one page.
/// SQLite writes a frame's page before its header, so a crash between the two leaves the log
/// a whole number of frames long with a blank header, whose page number, 0, no written frame
/// has; a shortened write leaves it ending inside its header or a frame. A coverage oracle
/// only: after a checkpoint SQLite writes the log again from its start without shortening the
/// file, so a frame torn there still has its old header.
fn torn(log: &[u8]) -> bool {
    if log.is_empty() {
        return false;
    }
    let page = log
        .get(8..12)
        .and_then(|bytes| <[u8; 4]>::try_from(bytes).ok());
    let (Some(page), Some(frames)) = (page, log.get(LOG_HEADER_LENGTH..)) else {
        return true;
    };
    let page = usize::try_from(u32::from_be_bytes(page)).unwrap_or(usize::MAX);
    let length = FRAME_HEADER_LENGTH.saturating_add(page);
    frames
        .chunks(length)
        .any(|frame| frame.len() < length || frame.starts_with(&[0; 4]))
}

/// The steps the ledger records as acknowledged.
pub fn acknowledged(world: &World) -> BTreeSet<usize> {
    world
        .entries()
        .iter()
        .filter_map(|entry| match entry {
            Entry::Ack { index, .. } => Some(*index),
            _ => None,
        })
        .collect()
}

/// H5 across a crash: the step in flight, submitted again, is answered from its receipt
/// exactly when its commit landed before the crash.
pub fn judge_resubmission(
    in_flight: usize,
    index: usize,
    landed: bool,
    written: &Written,
) -> Result<(), Stop> {
    let from_receipt = matches!(written, Written::AlreadyApplied { .. });
    if index != in_flight || from_receipt == landed {
        return Ok(());
    }
    let detail = format!("step {index} landed={landed} answered_from_receipt={from_receipt}");
    report_violation(
        "durability-crash-resubmission-answered-from-receipt-when-landed",
        &detail,
    );
    Err(Stop::Violated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_is_torn_when_part_of_its_header_or_a_frame_is_missing() {
        let mut header = vec![0u8; LOG_HEADER_LENGTH];
        header[8..12].copy_from_slice(&512u32.to_be_bytes());
        let mut whole = header.clone();
        whole.extend_from_slice(&[7u8; FRAME_HEADER_LENGTH + 512]);
        let mut page_alone = whole.clone();
        page_alone.extend_from_slice(&[0u8; FRAME_HEADER_LENGTH]);
        page_alone.extend_from_slice(&[7u8; 512]);
        let cases: [(&[u8], bool); 6] = [
            (&[], false),
            (&header, false),
            (&header[..10], true),
            (&whole, false),
            (&whole[..whole.len() - 1], true),
            (&page_alone, true),
        ];
        for (log, expected) in cases {
            assert_eq!(torn(log), expected, "{} bytes", log.len());
        }
    }
}
