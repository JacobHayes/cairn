//! Journey and route lifecycle (A11, A17, A19, B1, B11): create, edit, status, and starting
//! the version a route patch publishes.

use cairn_schema::{
    GraphId, GraphRecord, IdentitySet, JourneyHeader, JourneyId, JourneyStatus, Lineage, Markdown,
    Mutation, NodeState, PatchTarget, Record, RouteHeader, RouteId, Title, VersionNumber,
    ViolationCode, Write,
};

use super::Session;

/// Applies a journey or route lifecycle mutation.
pub(super) fn apply(session: &mut Session<'_>, mutation: &Mutation) -> Vec<Write> {
    match (&session.patch.target.clone(), mutation) {
        (
            PatchTarget::Journey(id),
            Mutation::CreateJourney {
                name,
                description,
                owners,
                from,
            },
        ) => create_journey(
            session,
            id,
            JourneyDetails {
                name,
                description: description.as_ref(),
                owners,
            },
            from.as_ref(),
        ),
        (
            PatchTarget::Journey(_),
            Mutation::EditJourney {
                name,
                description,
                owners,
            },
        ) => edit_journey(session, |header| {
            header.name = name.clone();
            header.description.clone_from(description);
            if let Some(owners) = owners {
                header.owners = owners.clone();
            }
        }),
        (PatchTarget::Journey(_), Mutation::SetJourneyStatus { status }) => {
            set_status(session, *status)
        }
        (PatchTarget::Route(id), Mutation::CreateRoute { name, description }) => {
            vec![route_header(id, name, description.as_ref(), false)]
        }
        (PatchTarget::Route(id), route_mutation) => route(session, id, route_mutation),
        (_, other) => unreachable!("{other:?} is not a lifecycle mutation of this target"),
    }
}

/// What a new journey is called and who owns it.
#[derive(Clone, Copy)]
struct JourneyDetails<'a> {
    name: &'a Title,
    description: Option<&'a Markdown>,
    owners: &'a IdentitySet,
}

/// B1: a journey from a route version (nodes copied with their keys, every node in its
/// initial state, lineage recorded) or empty (no lineage).
fn create_journey(
    session: &mut Session<'_>,
    id: &JourneyId,
    details: JourneyDetails<'_>,
    from: Option<&Lineage>,
) -> Vec<Write> {
    assert!(
        session.journey().is_none(),
        "a create was admitted only for a new journey"
    );
    let header = JourneyHeader {
        id: id.clone(),
        name: details.name.clone(),
        description: details.description.cloned(),
        owners: details.owners.clone(),
        status: JourneyStatus::Active,
        lineage: from.cloned(),
        created_at: session.inputs.at,
        created_on: session.inputs.today,
    };
    let mut writes = vec![Write::Put(Record::JourneyHeader(header))];
    let Some(lineage) = from else {
        return writes;
    };
    if refuse_retired(session, &lineage.route) {
        return Vec::new();
    }
    let Some(version) = session.candidate.versions.get(lineage).cloned() else {
        session.reject(
            ViolationCode::LineageInvalid,
            None,
            format!(
                "route {} has no version {} (Invariants: lineage)",
                lineage.route, lineage.version
            ),
        );
        return Vec::new();
    };
    let graph = GraphId::Journey(id.clone());
    writes.push(Write::CopyGraph {
        from: GraphId::RouteVersion {
            route: lineage.route.clone(),
            version: lineage.version,
        },
        to: graph.clone(),
    });
    for node in version.graph.nodes.values() {
        writes.push(Write::Put(Record::Graph {
            graph: graph.clone(),
            record: GraphRecord::NodeState {
                node: node.key.clone(),
                state: NodeState::initial(node.kind()),
            },
        }));
    }
    let expanded_writes = if crate::compose::has_includes(&version.graph) {
        match expand_journey_includes(session, &graph, &lineage.route, &version.graph, &mut writes)
        {
            Some(count) => count,
            None => return Vec::new(),
        }
    } else {
        0
    };
    // B1, A21: the header, the copy, one initial state per copied node, and any include expansion writes.
    assert_eq!(
        writes.len(),
        version.graph.nodes.len() + 2 + expanded_writes
    );
    writes
}

/// Expands all route includes into `writes`, returning the number of writes appended or `None`
/// after recording every rejection on `session`.
fn expand_journey_includes(
    session: &mut Session<'_>,
    graph: &GraphId,
    route: &RouteId,
    version_graph: &cairn_schema::Graph,
    writes: &mut Vec<Write>,
) -> Option<usize> {
    let mut working = version_graph.clone();
    let sources = super::insertion::Sources {
        routes: &session.candidate.routes,
        versions: &session.candidate.versions,
    };
    let start = crate::compose::include_groups(&working, route);
    match crate::compose::expand(&mut working, &sources, &start) {
        Ok(records) => {
            let mut count = 0usize;
            for record in records {
                let state = match &record {
                    GraphRecord::Node(node) => {
                        Some((node.key.clone(), NodeState::initial(node.kind())))
                    }
                    _ => None,
                };
                writes.push(Write::Put(Record::Graph {
                    graph: graph.clone(),
                    record,
                }));
                count += 1;
                if let Some((node, state)) = state {
                    writes.push(Write::Put(Record::Graph {
                        graph: graph.clone(),
                        record: GraphRecord::NodeState { node, state },
                    }));
                    count += 1;
                }
            }
            Some(count)
        }
        Err(problems) => {
            let tree = crate::graph::Tree::build(version_graph);
            for problem in problems {
                let path = problem
                    .node
                    .as_ref()
                    .and_then(|key| tree.path(key).cloned());
                session.reject(problem.code, problem.node.as_ref(), problem.message);
                if let Some(found) = session.violations.last_mut() {
                    found.limit = problem.limit;
                    if found.at.path.is_none() {
                        found.at.path = path;
                    }
                }
            }
            None
        }
    }
}

/// A19: a retired route is closed to new journeys; the journeys already on it keep it.
fn refuse_retired(session: &mut Session<'_>, route: &RouteId) -> bool {
    let retired = session
        .candidate
        .routes
        .get(route)
        .is_some_and(|held| held.header.retired);
    if retired {
        session.reject(
            ViolationCode::LineageInvalid,
            None,
            format!("route {route} is retired: no new journey starts from it"),
        );
    }
    retired
}

fn edit_journey(session: &Session<'_>, change: impl FnOnce(&mut JourneyHeader)) -> Vec<Write> {
    let Some(journey) = session.journey() else {
        unreachable!("the journey's existence was admitted")
    };
    let mut header = journey.header.clone();
    change(&mut header);
    assert_eq!(
        header.id, journey.header.id,
        "an edit keeps the journey's id"
    );
    assert_eq!(header.created_at, journey.header.created_at);
    vec![Write::Put(Record::JourneyHeader(header))]
}

/// B11: a move the journey's status allows (`JourneyStatus::moves`).
fn set_status(session: &mut Session<'_>, status: JourneyStatus) -> Vec<Write> {
    let from = session.journey().map(|journey| journey.header.status);
    assert!(
        from.is_some(),
        "a status change was admitted only for an existing journey"
    );
    if !from.is_some_and(|from| from.moves().contains(&status)) {
        session.reject(
            ViolationCode::IllegalTransition,
            None,
            format!(
                "a journey cannot move from {} to {}",
                from.as_ref()
                    .map_or_else(|| "nothing".to_owned(), cairn_schema::wire_name),
                cairn_schema::wire_name(&status)
            ),
        );
        return Vec::new();
    }
    edit_journey(session, |header| header.status = status)
}

fn route_header(
    id: &RouteId,
    name: &Title,
    description: Option<&Markdown>,
    retired: bool,
) -> Write {
    Write::Put(Record::RouteHeader(RouteHeader {
        id: id.clone(),
        name: name.clone(),
        description: description.cloned(),
        retired,
    }))
}

/// A19: editing and retiring: the route's header, never a version.
fn route(session: &mut Session<'_>, id: &RouteId, mutation: &Mutation) -> Vec<Write> {
    let Some(route) = session.candidate.routes.get(id).cloned() else {
        unreachable!("the route's existence was admitted")
    };
    let header = &route.header;
    match mutation {
        Mutation::EditRoute { name, description } => {
            vec![route_header(id, name, description.as_ref(), header.retired)]
        }
        Mutation::SetRouteRetired { retired } => {
            vec![route_header(
                id,
                &header.name,
                header.description.as_ref(),
                *retired,
            )]
        }
        Mutation::SaveAsRoute { .. } => {
            session.reject(
                ViolationCode::MutationNotForTarget,
                None,
                "a save as route is drafted by Cairn into a proposal: write it with a proposal id, never directly",
            );
            Vec::new()
        }
        other => unreachable!("{other:?} is not a route lifecycle mutation"),
    }
}

/// A11: the first mutation that changes a route's graph starts the next version in the
/// candidate: its record and a copy of the latest version's graph (an empty graph for a route
/// that has none yet), which the mutations then edit and the validation stages check once,
/// the retired keys of the latest version carried. Later mutations find it started. None when
/// the latest version was not loaded, which is a violation.
pub(super) fn start_version(session: &mut Session<'_>) -> Option<Vec<Write>> {
    if session.publishing {
        return Some(Vec::new());
    }
    let PatchTarget::Route(id) = session.patch.target.clone() else {
        unreachable!("a version is started only in a patch to a route")
    };
    let latest = session
        .candidate
        .routes
        .get(&id)
        .and_then(|route| route.versions.iter().next_back().copied());
    let version = session.next_version;
    assert_eq!(
        version,
        latest.map_or(VersionNumber::FIRST, VersionNumber::next),
        "a version number is never reused (A11)"
    );
    let mut writes = vec![Write::Put(Record::RouteVersion {
        route: id.clone(),
        version,
        published_at: session.inputs.at,
    })];
    if let Some(latest) = latest {
        let lineage = Lineage {
            route: id.clone(),
            version: latest,
        };
        if !session.candidate.versions.contains_key(&lineage) {
            session.reject(
                ViolationCode::TargetMissing,
                None,
                format!("version {latest} of route {id}, which the change extends, was not loaded"),
            );
            return None;
        }
        writes.push(Write::CopyGraph {
            from: GraphId::RouteVersion {
                route: id.clone(),
                version: latest,
            },
            to: GraphId::RouteVersion {
                route: id.clone(),
                version,
            },
        });
    }
    session.publishing = true;
    session.published.push(Lineage { route: id, version });
    Some(writes)
}
