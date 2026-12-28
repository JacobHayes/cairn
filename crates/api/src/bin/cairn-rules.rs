//! Writes what the web app reads from the server's own definitions: `cairn-rules <rules.ts>
//! <addresses.ts>`, the rule tables, and the linkable address patterns with the names a
//! refused sign-in's address carries. Run by
//! `mise run gen` (mise-tasks/gen/openapi). The engine's tables come first; after them, the
//! patterns of what text a person or an agent reads never cites, which the repository's
//! documents give: the integration tests hold served text to them, and the browser tests
//! hold every screen to them.

use std::collections::BTreeSet;
use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

fn main() -> ExitCode {
    let mut paths = std::env::args_os().skip(1).map(PathBuf::from);
    let (Some(path), Some(addresses), None) = (paths.next(), paths.next(), paths.next()) else {
        eprintln!("usage: cairn-rules <rules.ts> <addresses.ts>");
        return ExitCode::FAILURE;
    };
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let citations = match citations(&root) {
        Ok(citations) => citations,
        Err(error) => {
            eprintln!("cairn-rules: reading the documents: {error}");
            return ExitCode::FAILURE;
        }
    };
    let text = cairn_engine::rules::typescript() + &stream_limits() + &citations;
    if let Err(error) = std::fs::write(&path, text) {
        eprintln!("cairn-rules: writing {}: {error}", path.display());
        return ExitCode::FAILURE;
    }
    println!("cairn-rules: wrote {}", path.display());
    if let Err(error) = std::fs::write(&addresses, address_patterns()) {
        eprintln!("cairn-rules: writing {}: {error}", addresses.display());
        return ExitCode::FAILURE;
    }
    println!("cairn-rules: wrote {}", addresses.display());
    ExitCode::SUCCESS
}

/// The patterns of the pages agents are linked to, by the app's address name: the app's
/// router reads them, so the server's links and the router's pages are one definition. And
/// the query parameter a refused sign-in comes back with, with its names, which the sign-in
/// screen reads.
fn address_patterns() -> String {
    let mut out = String::from(
        "// Generated from crates/schema and crates/auth by `mise run gen`; do not edit.\n\
         /** The path pattern of each page an agent may link a person to, by the app's address name. */\n\
         export const PATTERNS = {\n",
    );
    for (name, path) in cairn_schema::PATTERNS {
        let _ = writeln!(out, "  {name}: \"{path}\",");
    }
    out.push_str("} as const;\n");
    let problems: Vec<String> = cairn_auth::SignInProblem::ALL
        .iter()
        .map(|problem| format!("\"{}\"", problem.as_str()))
        .collect();
    let _ = write!(
        out,
        "/** The query parameter a refused sign-in's address names why in, and every name it takes. */\n\
         export const SIGN_IN_PROBLEM_PARAMETER = \"{}\";\n\
         export const SIGN_IN_PROBLEMS = [{}] as const;\n",
        cairn_auth::SIGN_IN_PROBLEM_PARAMETER,
        problems.join(", ")
    );
    out
}

/// The limits of the server's change stream the page backs off by, in milliseconds: how
/// often a subscriber is handed ticks, and how long a write may go untaken. The engine crate
/// cannot see them.
fn stream_limits() -> String {
    format!(
        "\n/** The shortest wait before a closed change stream is reopened: the coalescing interval. */\n\
         export const SSE_COALESCING_INTERVAL_MS = {};\n\
         /** The longest wait: the time a stalled subscriber is cut after. */\n\
         export const SSE_WRITE_STALL_MS = {};\n",
        cairn_api::limits::SSE_COALESCING_INTERVAL.as_millis(),
        cairn_api::limits::SSE_WRITE_STALL.as_millis()
    )
}

/// The patterns of what a reader cannot follow, as regular expressions both test suites
/// read (ECMAScript, as JSON Schema's `pattern` is): a requirement id (a letter of one of the
/// PRD's requirement sections, each a `### X.` heading, one or two digits, and an optional
/// lowercase letter, standing alone; a backtick beside it marks code, not a citation) and the
/// name of one of the repository's documents (the Markdown files at its root named in
/// capitals), as a word.
fn citations(root: &Path) -> std::io::Result<String> {
    let prd = std::fs::read_to_string(root.join("PRD.md"))?;
    let sections: String = prd
        .lines()
        .filter_map(|line| line.strip_prefix("### "))
        .filter_map(|heading| match heading.as_bytes() {
            [letter, b'.', ..] if letter.is_ascii_uppercase() => Some(char::from(*letter)),
            _ => None,
        })
        .collect::<BTreeSet<char>>()
        .into_iter()
        .collect();
    let mut documents: Vec<String> = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let name = entry?.file_name();
        let stem = name.to_str().and_then(|name| name.strip_suffix(".md"));
        if let Some(stem) = stem
            && !stem.is_empty()
            && stem.bytes().all(|byte| byte.is_ascii_uppercase())
        {
            documents.push(stem.to_owned());
        }
    }
    assert!(!sections.is_empty(), "the PRD has requirement sections");
    assert!(!documents.is_empty(), "the root has documents");
    documents.sort_unstable();
    let word = "A-Za-z0-9_";
    let requirement = format!("(?<![{word}`])[{sections}][0-9]{{1,2}}[a-z]?(?![{word}`])");
    let document = format!("(?<![{word}])(?:{})(?![{word}])", documents.join("|"));
    let mut out = String::from(
        "\n// What text a person or an agent reads never cites, from the repository's documents.\n",
    );
    for (comment, name, pattern) in [
        (
            "A requirement id: a section letter, one or two digits, an optional lowercase letter.",
            "REQUIREMENT_ID_PATTERN",
            requirement,
        ),
        (
            "The name of one of the repository's documents, as a word.",
            "DOCUMENT_NAME_PATTERN",
            document,
        ),
    ] {
        let literal = serde_json::to_string(&pattern).map_err(std::io::Error::other)?;
        let _ = writeln!(out, "/** {comment} */\nexport const {name} = {literal};");
    }
    Ok(out)
}
