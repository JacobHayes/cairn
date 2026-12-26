//! Patina DST native invariant assertions and structured temporal lifecycle emitters.
//!
//! Single-event invariants use `patina_dst::always!` directly (with `patina-dst`'s native
//! `enforce` feature enabled on binary crates for dual DST + production runtime enforcement).
//! Multi-event temporal and lifecycle invariants are specified in `dst/rules.yaml` and paired
//! 1-to-1 with the `mark_*` emitters below.

use cairn_schema::{Domain, Patch, PatchId, PatchReceipt, ProposalId, Rejection, Revision};
use patina_dst::Value;

fn domain_key(domain: &Domain) -> String {
    match domain {
        Domain::Deployment => "deployment".to_owned(),
        Domain::Journey(id) => format!("journey:{id}"),
        Domain::Route(id) => format!("route:{id}"),
    }
}

fn rev_i64(revision: Revision) -> i64 {
    i64::from(revision.get())
}

fn rejection_kind(rejection: &Rejection) -> &'static str {
    match rejection {
        Rejection::Stale { .. } => "stale",
        Rejection::PatchIdReused { .. } => "patch_id_reused",
        Rejection::Invalid { .. } => "invalid",
    }
}

pub(crate) fn mark_patch_submitted(patch: &Patch) {
    let patch_id = patch.id.to_string();
    let domain = domain_key(&patch.target.domain());
    patina_dst::emit(
        "cairn.patch.submitted",
        &[
            ("patch_id", Value::Str(&patch_id)),
            ("domain", Value::Str(&domain)),
            ("base_rev", Value::I64(rev_i64(patch.base_revision))),
        ],
    );
}

pub(crate) fn mark_patch_commit_attempt(patch: &Patch, next_rev: Revision) {
    patina_dst::always!(
        next_rev == patch.base_revision.next(),
        "service-commit-next-revision-advances-by-one"
    );
    let patch_id = patch.id.to_string();
    let domain = domain_key(&patch.target.domain());
    patina_dst::emit(
        "cairn.patch.commit_attempt",
        &[
            ("patch_id", Value::Str(&patch_id)),
            ("domain", Value::Str(&domain)),
            ("base_rev", Value::I64(rev_i64(patch.base_revision))),
            ("next_rev", Value::I64(rev_i64(next_rev))),
        ],
    );
}

pub(crate) fn mark_patch_applied(patch: &Patch, receipt: &PatchReceipt, expected: &PatchReceipt) {
    patina_dst::always!(
        receipt == expected,
        "service-commit-receipt-matches-change-set"
    );
    patina_dst::always!(
        receipt.revision == patch.base_revision.next(),
        "service-commit-revision-advances-by-one"
    );
    let patch_id = receipt.patch_id.to_string();
    let domain = domain_key(&receipt.domain);
    patina_dst::emit(
        "cairn.patch.applied",
        &[
            ("patch_id", Value::Str(&patch_id)),
            ("domain", Value::Str(&domain)),
            ("base_rev", Value::I64(rev_i64(patch.base_revision))),
            ("new_rev", Value::I64(rev_i64(receipt.revision))),
        ],
    );
}

pub(crate) fn mark_patch_answered_from_receipt(patch: &Patch, receipt: &PatchReceipt) {
    patina_dst::always!(
        receipt.patch_id == patch.id,
        "service-receipt-matches-patch-id"
    );
    let patch_id = receipt.patch_id.to_string();
    let domain = domain_key(&receipt.domain);
    patina_dst::emit(
        "cairn.patch.answered_from_receipt",
        &[
            ("patch_id", Value::Str(&patch_id)),
            ("domain", Value::Str(&domain)),
            ("new_rev", Value::I64(rev_i64(receipt.revision))),
        ],
    );
}

pub(crate) fn mark_patch_rejected(patch: &Patch, rejection: &Rejection) {
    let patch_id = patch.id.to_string();
    let domain = domain_key(&patch.target.domain());
    patina_dst::emit(
        "cairn.patch.rejected",
        &[
            ("patch_id", Value::Str(&patch_id)),
            ("domain", Value::Str(&domain)),
            ("kind", Value::Str(rejection_kind(rejection))),
        ],
    );
}

pub(crate) fn mark_proposal_created(id: &ProposalId, destination: &Domain, patch_id: &PatchId) {
    let proposal_id = id.to_string();
    let dest = domain_key(destination);
    let pid = patch_id.to_string();
    patina_dst::emit(
        "cairn.proposal.created",
        &[
            ("proposal_id", Value::Str(&proposal_id)),
            ("destination", Value::Str(&dest)),
            ("patch_id", Value::Str(&pid)),
        ],
    );
}

pub(crate) fn mark_proposal_applied(
    id: &ProposalId,
    destination: &Domain,
    patch_id: &PatchId,
    new_rev: Revision,
) {
    let proposal_id = id.to_string();
    let dest = domain_key(destination);
    let pid = patch_id.to_string();
    patina_dst::emit(
        "cairn.proposal.applied",
        &[
            ("proposal_id", Value::Str(&proposal_id)),
            ("destination", Value::Str(&dest)),
            ("patch_id", Value::Str(&pid)),
            ("new_rev", Value::I64(rev_i64(new_rev))),
        ],
    );
}

pub(crate) fn mark_proposal_discarded(id: &ProposalId, destination: &Domain, patch_id: &PatchId) {
    let proposal_id = id.to_string();
    let dest = domain_key(destination);
    let pid = patch_id.to_string();
    patina_dst::emit(
        "cairn.proposal.discarded",
        &[
            ("proposal_id", Value::Str(&proposal_id)),
            ("destination", Value::Str(&dest)),
            ("patch_id", Value::Str(&pid)),
        ],
    );
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::fs;
    use std::path::{Path, PathBuf};

    fn non_test_prefix(src: &str) -> &str {
        src.split("\n#[cfg(test)]\nmod tests").next().unwrap_or(src)
    }

    fn strip_test_only_items(src: &str) -> String {
        let mut out = String::with_capacity(src.len());
        let mut lines = non_test_prefix(src).lines();
        while let Some(line) = lines.next() {
            if line.trim() != "#[cfg(test)]" {
                out.push_str(line);
                out.push('\n');
                continue;
            }
            let mut depth = 0isize;
            let mut opened = false;
            for skipped in lines.by_ref() {
                let t = skipped.trim();
                if !opened && (t.is_empty() || t.starts_with("#[") || t.starts_with("///")) {
                    continue;
                }
                for ch in skipped.chars() {
                    if ch == '{' {
                        depth += 1;
                        opened = true;
                    } else if ch == '}' {
                        depth -= 1;
                    }
                }
                if (opened && depth <= 0) || (!opened && t.ends_with(';')) {
                    break;
                }
            }
        }
        out
    }

    fn parse_rules_yaml(yaml: &str) -> (BTreeSet<String>, Vec<String>) {
        let mut events = BTreeSet::new();
        let mut rule_ids = Vec::new();
        let mut in_events = false;
        let mut in_rules = false;
        for line in yaml.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if trimmed == "events:" {
                in_events = true;
                in_rules = false;
                continue;
            }
            if trimmed == "rules:" {
                in_events = false;
                in_rules = true;
                continue;
            }
            if in_events
                && line.starts_with("  ")
                && !line.starts_with("    ")
                && trimmed.ends_with(':')
            {
                events.insert(trimmed.trim_end_matches(':').to_owned());
            }
            if in_rules && let Some(rest) = trimmed.strip_prefix("- id:") {
                let id = rest.trim().trim_matches('"').trim_matches('\'').to_owned();
                assert!(
                    !id.ends_with("-exercised"),
                    "junk `*-exercised` rule `{id}` is forbidden in dst/rules.yaml"
                );
                rule_ids.push(id);
            }
        }
        (events, rule_ids)
    }

    fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(dir).expect("read src dir") {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                collect_rs_files(&path, out);
            } else if path.extension().and_then(|s| s.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    fn find_literal_true_always(src: &str) -> Option<usize> {
        let needle = concat!("patina_dst::", "always", "!(");
        let mut pos = 0usize;
        while let Some(rel) = src[pos..].find(needle) {
            let idx = pos + rel;
            let after = src[idx + needle.len()..].trim_start();
            if let Some(rest) = after.strip_prefix("true")
                && rest.trim_start().starts_with(',')
            {
                return Some(src[..idx].bytes().filter(|&b| b == b'\n').count() + 1);
            }
            pos = idx + needle.len();
        }
        None
    }

    #[test]
    fn rules_yaml_schemas_have_live_emitters_and_callers() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let rules_yaml =
            fs::read_to_string(manifest_dir.join("../../dst/rules.yaml")).expect("read rules.yaml");
        let dst_rs = fs::read_to_string(manifest_dir.join("src/dst.rs")).expect("read src/dst.rs");
        let dst_prod = non_test_prefix(&dst_rs);

        let (declared_events, rule_ids) = parse_rules_yaml(&rules_yaml);
        assert!(
            !declared_events.is_empty(),
            "dst/rules.yaml must declare events"
        );
        assert!(
            rule_ids.len() >= 5,
            "dst/rules.yaml must declare temporal rules, found {}",
            rule_ids.len()
        );

        let mut emitted = BTreeSet::new();
        for part in dst_prod.split("\"cairn.").skip(1) {
            if let Some(end) = part.find('"') {
                emitted.insert(format!("cairn.{}", &part[..end]));
            }
        }
        assert_eq!(
            emitted, declared_events,
            "src/dst.rs emitted events and dst/rules.yaml `events:` must stay 1-to-1"
        );

        let mut src_files = Vec::new();
        collect_rs_files(&manifest_dir.join("src"), &mut src_files);
        let mut prod_corpus = String::new();
        for path in src_files {
            if path.file_name().and_then(|s| s.to_str()) == Some("dst.rs") {
                continue;
            }
            let content = fs::read_to_string(&path).expect("read src file");
            let stripped = strip_test_only_items(&content);
            assert!(
                find_literal_true_always(&stripped).is_none(),
                "tautological literal-true always assertion forbidden in {}",
                path.display()
            );
            prod_corpus.push_str(&stripped);
            prod_corpus.push('\n');
        }

        for line in dst_prod.lines() {
            if let Some(rest) = line.trim().strip_prefix("pub(crate) fn ")
                && let Some(name) = rest.split('(').next()
            {
                let call = format!("dst::{name}(");
                assert!(
                    prod_corpus.contains(&call),
                    "emitter `dst::{name}` in src/dst.rs has no live production caller in crates/service/src/"
                );
            }
        }
    }
}
