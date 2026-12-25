//! The records a patch reads (ARCHITECTURE, Write path;
//! decisions/2026-10-06-apply-works-over-loaded-records-and-replay-shares-its-write.md): the
//! engine's `Records` assembled from store loads, and the revisions the commit must recheck.
//! The engine never sees the store, and the store never sees the engine. A patch to a
//! proposal (I6) loads the proposal; a patch that applies one loads it too, and everything
//! its mutations read, as if the patch held them.
//!
//! Cost: one load for the deployment, one for the target, one per proposal the patch edits or
//! applies, one per route version the patch reads, for each identity merge one index query
//! plus one load per journey referencing any of its identities, for each identity delete (or
//! edit that keeps an identity to a journey) one index query plus at most
//! `chain_count_per_rejection_max` loads of the graphs referring to it (E6, E8; a route
//! version also loads its route's header), for each journey an identity written with a
//! journey names one load, and for each hard delete one load of the journey or route, plus for
//! a route one index query and at most `chain_count_per_rejection_max` loads of the graphs
//! using it (A19); every load is one graph within `graph_bytes_max`.

use std::collections::{BTreeMap, BTreeSet};

use cairn_engine::Records;
use cairn_schema::{
    DeletedId, Deployment, Domain, GraphId, IdentityKey, JourneyId, Lineage, Mutation, Patch,
    PatchTarget, ProposalId, Revision, RevisionOf, RouteId, Subject,
    limits::CHAIN_COUNT_PER_REJECTION_MAX,
};
use cairn_store::{Document, LoadTarget, Precondition, Store, StoreError};

/// What was loaded for one patch.
#[derive(Debug)]
pub(crate) struct Loaded {
    /// The records the patch reads.
    pub records: Records,
    /// E6: each identity merge's identities and the journeys it named, at their revisions.
    merges: Vec<(BTreeSet<IdentityKey>, BTreeMap<JourneyId, Revision>)>,
    /// E6: the identities each identity delete removes, which no graph may refer to.
    deletes: Vec<Deletion>,
    /// A19: each journey and route a hard delete removes, at the revision it names.
    hard_deletes: Vec<(DeletedId, Revision)>,
}

/// E6, E8: one identity delete, or one edit that keeps an identity to a journey: the identity,
/// and the keys that stand for it in the patch.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Deletion {
    identity: IdentityKey,
    keys: BTreeSet<IdentityKey>,
    /// The journey an edit keeps the identity to, which may still refer to it (E8).
    except: Option<JourneyId>,
}

impl Loaded {
    /// The revisions the commit rechecks besides the target's base (ARCHITECTURE, Store
    /// trait: `commit`): the deployment revision a journey or route patch was validated
    /// against (E6, H5), for each merge the journeys it was checked against and the set
    /// referencing its identities, and for each delete that no graph refers to its identity
    /// (E6).
    ///
    /// A journey that names an identity (an owner included), or whose conditions compare an identity decision's
    /// answer, is valid only under the identities and aliases it was checked with (E6: a merge
    /// can change what such a condition evaluates to, a delete leaves a reference dangling), so
    /// a patch leaving one is also held to the deployment revision it was loaded at, whether or
    /// not it named one: a merge or delete committed in between makes it stale rather than
    /// letting it commit unchecked (F5, A15). `after` is what `apply` produced.
    pub fn preconditions(&self, patch: &Patch, after: &Records) -> Vec<Precondition> {
        let mut found = Vec::new();
        let compared = match &patch.target {
            PatchTarget::Journey(id) => after.journeys.get(id).is_some_and(|journey| {
                compares_identities(&journey.graph) || !journey.identity_mentions().is_empty()
            }),
            // A route version this patch publishes that names an identity (an assignment)
            // was validated against the deployment as loaded: a delete committed in between
            // must make it stale.
            PatchTarget::Route(id) => after.versions.iter().any(|(lineage, version)| {
                lineage.route == *id
                    && !self.records.versions.contains_key(lineage)
                    && (!version.graph.identity_mentions().is_empty()
                        || !version.graph.condition_identity_mentions().is_empty())
            }),
            PatchTarget::Deployment | PatchTarget::Proposal { .. } => false,
        };
        let expected = patch
            .deployment_revision
            .or(compared.then_some(self.records.deployment.revision));
        if let Some(expected) = expected
            && patch.target != PatchTarget::Deployment
        {
            assert!(
                patch
                    .deployment_revision
                    .is_none_or(|named| named == self.records.deployment.revision),
                "apply accepted the deployment revision the patch named"
            );
            found.push(Precondition::Revision {
                of: RevisionOf::Domain(Domain::Deployment),
                expected,
            });
        }
        // I6, H5: the proposal revision each reviewer applied must still be current at commit.
        for (proposal, reviewed) in applied_proposals(patch) {
            found.push(Precondition::Revision {
                of: RevisionOf::Proposal(proposal.clone()),
                expected: reviewed,
            });
        }
        self.kept_preconditions(patch, after, &mut found);
        self.deployment_preconditions(after, &mut found);
        found
    }

    /// E8: each person the patch leaves newly kept to a journey (as `after` has them) is still
    /// named by no graph beyond that journey at commit, and the journey is still at the
    /// revision it was loaded at, so a hard delete committed in between cannot leave the
    /// person kept to nothing.
    fn kept_preconditions(&self, patch: &Patch, after: &Records, found: &mut Vec<Precondition>) {
        let held = &self.records.deployment.identities;
        let kept = after.deployment.identities.values().filter(|identity| {
            identity.journey.is_some()
                && held
                    .get(&identity.key)
                    .is_none_or(|before| before.journey != identity.journey)
        });
        let mut journeys = BTreeSet::new();
        for identity in kept {
            let Some(journey) = &identity.journey else {
                continue;
            };
            let mut keys = BTreeSet::from([identity.key.clone()]);
            keys.extend(
                after
                    .deployment
                    .aliases
                    .iter()
                    .filter(|(_, target)| **target == identity.key)
                    .map(|(alias, _)| alias.clone()),
            );
            found.push(Precondition::Unreferenced {
                identities: keys,
                except: Some(journey.clone()),
            });
            journeys.insert(journey);
        }
        for journey in journeys {
            if patch.target != PatchTarget::Journey(journey.clone())
                && let Some(loaded) = self.records.journeys.get(journey)
            {
                found.push(Precondition::Revision {
                    of: RevisionOf::Domain(Domain::Journey(journey.clone())),
                    expected: loaded.revision,
                });
            }
        }
    }

    /// The preconditions of a deployment patch's merges, identity deletes and hard deletes:
    /// what each was checked against is still so at commit.
    fn deployment_preconditions(&self, after: &Records, found: &mut Vec<Precondition>) {
        for (identities, named) in &self.merges {
            for (journey, expected) in named {
                found.push(Precondition::Revision {
                    of: RevisionOf::Domain(Domain::Journey(journey.clone())),
                    expected: *expected,
                });
            }
            found.push(Precondition::ReferencingJourneys {
                identities: identities.clone(),
                journeys: named.keys().cloned().collect(),
            });
        }
        for deletion in &self.deletes {
            found.push(Precondition::Unreferenced {
                identities: deletion.keys.clone(),
                except: deletion.except.clone(),
            });
        }
        // A19: each deleted journey and route is still at the revision the deletion named, and
        // nothing has started using a deleted route.
        let mut routes = BTreeSet::new();
        for (deleted, named) in &self.hard_deletes {
            found.push(Precondition::Revision {
                of: RevisionOf::Domain(deleted.domain()),
                expected: *named,
            });
            if let DeletedId::Route(route) = deleted {
                routes.insert(route.clone());
            }
        }
        // E8: the identities kept to a deleted journey that the patch removes with it (as
        // `after` has them), and nothing else refers to them.
        for (deleted, _) in &self.hard_deletes {
            let DeletedId::Journey(journey) = deleted else {
                continue;
            };
            let kept: BTreeSet<IdentityKey> = self
                .records
                .deployment
                .identities
                .values()
                .filter(|identity| identity.journey.as_ref() == Some(journey))
                .map(|identity| identity.key.clone())
                .filter(|key| {
                    after.deployment.identities.get(key).is_none()
                        && !after.deployment.aliases.contains_key(key)
                })
                .collect();
            if !kept.is_empty() {
                found.push(Precondition::Unreferenced {
                    identities: kept,
                    except: None,
                });
            }
        }
        if !routes.is_empty() {
            found.push(Precondition::Unused { routes });
        }
    }
}

/// Loads what `patch` reads: the deployment (always: identity references resolve through
/// it), its target domain unless the patch creates it, the proposal it edits or applies, the
/// published route versions it (or a proposal it applies) copies or moves from and to, and
/// for an identity merge every journey referencing any of its identities as well as every
/// journey it names, so the engine sees any difference between the two, for an identity
/// delete the graphs referring to it (E6), and for a hard delete what it deletes and the graphs
/// using a route it deletes (A19).
pub(crate) async fn records(store: &dyn Store, patch: &Patch) -> Result<Loaded, StoreError> {
    let mut records = Records::default();
    match store.load(&LoadTarget::Deployment).await? {
        Some(Document::Deployment(deployment)) => records.deployment = deployment,
        other => unreachable!("the deployment always loads, not {other:?}"),
    }
    let mut proposals: Vec<ProposalId> = applied_proposals(patch)
        .into_iter()
        .map(|(id, _)| id.clone())
        .collect();
    match &patch.target {
        PatchTarget::Journey(id) => {
            if let Some(journey) = journey(store, id).await? {
                records.journeys.insert(id.clone(), journey);
            }
        }
        PatchTarget::Route(id) => {
            if let Some(Document::Route(route)) = store.load(&LoadTarget::Route(id.clone())).await?
            {
                records.routes.insert(id.clone(), route);
            }
        }
        PatchTarget::Deployment => {}
        PatchTarget::Proposal { id, destination } => {
            proposals.push(id.clone());
            load_destination_if_saved(store, &mut records, patch, destination).await?;
        }
    }
    load_proposals(store, &mut records, proposals).await?;
    let mutations = effective_mutations(&records, patch);
    let read = versions_read(&records, patch, &mutations);
    let merges = merges(&mutations);
    let deletes = deletes(&records.deployment, &mutations);
    let kept_journeys = kept_journeys(&records.deployment, &mutations);
    let hard_deletes = hard_deletes(&mutations);
    for id in headers_read(&mutations) {
        if !records.routes.contains_key(&id)
            && let Some(Document::Route(route)) = store.load(&LoadTarget::Route(id.clone())).await?
        {
            records.routes.insert(id, route);
        }
    }
    for lineage in read {
        let target = LoadTarget::RouteVersion {
            route: lineage.route.clone(),
            version: lineage.version,
        };
        if let Some(Document::RouteVersion(version)) = store.load(&target).await? {
            records.versions.insert(lineage, version);
        }
    }
    for id in &kept_journeys {
        if !records.journeys.contains_key(id)
            && let Some(found) = journey(store, id).await?
        {
            records.journeys.insert(id.clone(), found);
        }
    }
    load_referencing(store, &mut records, &merges, &deletes).await?;
    load_deleted(store, &mut records, &hard_deletes).await?;
    Ok(Loaded {
        records,
        merges,
        deletes: deletes
            .into_iter()
            .filter(|deletion| deletion.except.is_none())
            .collect(),
        hard_deletes,
    })
}

/// The proposals `records` holds, as the store has them now.
async fn load_proposals(
    store: &dyn Store,
    records: &mut Records,
    proposals: Vec<ProposalId>,
) -> Result<(), StoreError> {
    for id in proposals {
        if let Some(proposal) = store.proposal(&id).await? {
            records.proposals.insert(id, proposal);
        }
    }
    Ok(())
}

/// Whether a proposal write saves content, which is folded against its destination (a discard
/// saves none).
fn saves_content(patch: &Patch) -> bool {
    patch
        .mutations
        .as_slice()
        .iter()
        .any(|mutation| !matches!(mutation, Mutation::DiscardProposal {}))
}

/// The destination's graph, when the write saves content to fold against it.
async fn load_destination_if_saved(
    store: &dyn Store,
    records: &mut Records,
    patch: &Patch,
    destination: &Domain,
) -> Result<(), StoreError> {
    if saves_content(patch) {
        load_destination(store, records, destination).await?;
    }
    Ok(())
}

/// The graph a proposal's destination holds now (saving a proposal folds its draft against it): a
/// journey's, or a route's latest published version (the one the next starts from).
async fn load_destination(
    store: &dyn Store,
    records: &mut Records,
    destination: &Domain,
) -> Result<(), StoreError> {
    match destination {
        Domain::Journey(id) => {
            if let Some(found) = journey(store, id).await? {
                records.journeys.insert(id.clone(), found);
            }
        }
        Domain::Route(id) => load_route_with_latest(store, records, id).await?,
        Domain::Deployment => {}
    }
    Ok(())
}

/// A route and its latest published version, which a draft opened on it reads.
async fn load_route_with_latest(
    store: &dyn Store,
    records: &mut Records,
    id: &cairn_schema::RouteId,
) -> Result<(), StoreError> {
    let Some(Document::Route(found)) = store.load(&LoadTarget::Route(id.clone())).await? else {
        return Ok(());
    };
    if let Some(latest) = found.versions.iter().next_back().copied() {
        let target = LoadTarget::RouteVersion {
            route: id.clone(),
            version: latest,
        };
        if let Some(Document::RouteVersion(version)) = store.load(&target).await? {
            records.versions.insert(
                Lineage {
                    route: id.clone(),
                    version: latest,
                },
                version,
            );
        }
    }
    records.routes.insert(id.clone(), found);
    Ok(())
}

/// A19: the journeys and routes a patch deletes, and for each route the graphs using it beyond
/// those the patch deletes: up to the rejection limit loaded, so a refusal names them, and the
/// rest counted.
async fn load_deleted(
    store: &dyn Store,
    records: &mut Records,
    hard_deletes: &[(DeletedId, Revision)],
) -> Result<(), StoreError> {
    let gone: BTreeSet<Domain> = hard_deletes
        .iter()
        .map(|(deleted, _)| deleted.domain())
        .collect();
    for (deleted, _) in hard_deletes {
        match deleted {
            DeletedId::Journey(id) => {
                load_graph(store, records, &GraphId::Journey(id.clone())).await?;
            }
            DeletedId::Route(id) => {
                if !records.routes.contains_key(id)
                    && let Some(Document::Route(route)) =
                        store.load(&LoadTarget::Route(id.clone())).await?
                {
                    records.routes.insert(id.clone(), route);
                }
            }
        }
    }
    for (deleted, _) in hard_deletes {
        let DeletedId::Route(route) = deleted else {
            continue;
        };
        let users = store
            .graphs_using(route)
            .await?
            .into_iter()
            .filter(|graph| !gone.contains(&graph.domain()));
        let (named, left_out) = load_some(store, records, users).await?;
        let unlisted: BTreeSet<String> = left_out
            .iter()
            .map(subject_id)
            .filter(|subject| !named.contains(subject))
            .collect();
        if !unlisted.is_empty() {
            records.unlisted_references.insert(
                Subject::Route(route.clone()),
                u32::try_from(unlisted.len()).unwrap_or(u32::MAX),
            );
        }
    }
    Ok(())
}

/// Loads `graphs` until `chain_count_per_rejection_max` journeys and routes are named (a route
/// once, however many of its graphs are among them, and one already loaded for nothing): the
/// subjects named, and the graphs left out.
async fn load_some(
    store: &dyn Store,
    records: &mut Records,
    graphs: impl IntoIterator<Item = GraphId>,
) -> Result<(BTreeSet<String>, Vec<GraphId>), StoreError> {
    let mut room = CHAIN_COUNT_PER_REJECTION_MAX as usize;
    let mut named = BTreeSet::new();
    let mut left_out = Vec::new();
    for graph in graphs {
        if named.contains(&subject_id(&graph)) {
            continue;
        }
        if is_loaded(records, &graph) {
            named.insert(subject_id(&graph));
        } else if room > 0 {
            room -= 1;
            load_graph(store, records, &graph).await?;
            named.insert(subject_id(&graph));
        } else {
            left_out.push(graph);
        }
    }
    Ok((named, left_out))
}

/// E6: the journeys a merge reads (those referencing its identities and those it names) and the
/// graphs a delete is checked against, loaded into `records`.
async fn load_referencing(
    store: &dyn Store,
    records: &mut Records,
    merges: &[(BTreeSet<IdentityKey>, BTreeMap<JourneyId, Revision>)],
    deletes: &[Deletion],
) -> Result<(), StoreError> {
    for (identities, named) in merges {
        let referencing = store.graphs_referencing(identities).await?;
        let journeys = referencing
            .iter()
            .filter_map(|graph| match graph {
                GraphId::Journey(id) => Some(id),
                GraphId::RouteVersion { .. } => None,
            })
            .chain(named.keys());
        for id in journeys {
            if !records.journeys.contains_key(id)
                && let Some(journey) = journey(store, id).await?
            {
                records.journeys.insert(id.clone(), journey);
            }
        }
    }
    let mut omitted: Vec<(&IdentityKey, BTreeSet<String>, Vec<GraphId>)> = Vec::new();
    for deletion in deletes {
        // A rejection names at most the limit of journeys and routes; those past it are
        // counted below, once everything is loaded.
        let referring = store
            .graphs_referencing(&deletion.keys)
            .await?
            .into_iter()
            .filter(|graph| match (graph, &deletion.except) {
                (GraphId::Journey(id), Some(except)) => id != except,
                _ => true,
            });
        let (named, left_out) = load_some(store, records, referring).await?;
        omitted.push((&deletion.identity, named, left_out));
    }
    for (identity, mut named, left_out) in omitted {
        // What a later deletion loaded is named by this one too, since it refers to this one.
        named.extend(
            left_out
                .iter()
                .filter(|graph| is_loaded(records, graph))
                .map(subject_id),
        );
        let unlisted: BTreeSet<_> = left_out
            .iter()
            .map(subject_id)
            .filter(|subject| !named.contains(subject))
            .collect();
        if !unlisted.is_empty() {
            records.unlisted_references.insert(
                Subject::Identity(identity.clone()),
                u32::try_from(unlisted.len()).unwrap_or(u32::MAX),
            );
        }
    }
    Ok(())
}

/// I6: the proposals a domain patch applies, with the revision each reviewer saw.
fn applied_proposals(patch: &Patch) -> Vec<(&ProposalId, Revision)> {
    patch
        .mutations
        .as_slice()
        .iter()
        .filter_map(|mutation| match mutation {
            Mutation::ApplyProposal {
                proposal,
                reviewed_revision,
            } => Some((proposal, *reviewed_revision)),
            _ => None,
        })
        .collect()
}

/// The mutations the patch runs, in order: each proposal it applies stands for the mutations
/// it was drafted with (the resolutions of its items merge nothing, and the version they read
/// is the route's latest, which `versions_read` loads).
fn effective_mutations<'a>(records: &'a Records, patch: &'a Patch) -> Vec<&'a Mutation> {
    let mut found = Vec::new();
    for mutation in patch.mutations.as_slice() {
        match mutation {
            Mutation::ApplyProposal { proposal, .. } => found.extend(
                records
                    .proposals
                    .get(proposal)
                    .map_or_default(|held| held.draft.mutations.as_slice()),
            ),
            other => found.push(other),
        }
    }
    found
}

/// B8: what drafting a save as route reads: the deployment, the journey, and the route it
/// saves to with its latest version, which the proposal's changes are planned against.
pub(crate) async fn drafting(
    store: &dyn Store,
    id: &JourneyId,
    route: &cairn_schema::RouteId,
) -> Result<Records, StoreError> {
    let mut records = Records::default();
    match store.load(&LoadTarget::Deployment).await? {
        Some(Document::Deployment(deployment)) => records.deployment = deployment,
        other => unreachable!("the deployment always loads, not {other:?}"),
    }
    if let Some(held) = journey(store, id).await? {
        records.journeys.insert(id.clone(), held);
    }
    load_route_with_latest(store, &mut records, route).await?;
    Ok(records)
}

async fn journey(
    store: &dyn Store,
    id: &JourneyId,
) -> Result<Option<cairn_schema::Journey>, StoreError> {
    Ok(match store.load(&LoadTarget::Journey(id.clone())).await? {
        Some(Document::Journey(journey)) => Some(journey),
        None => None,
        Some(other) => unreachable!("a journey load returned {other:?}"),
    })
}

/// The published versions `mutations` read, in order: a journey created from one (B1), a route
/// inserted (B13), and for a change to a route's graph (A11) the route's latest version, which
/// the next one starts as a copy of. A proposal applied to a route reads that version too,
/// whatever it was drafted with: its items' choices resolve against it (B8: an excluded node
/// the route holds is removed). A version that does not exist is simply not loaded, and the
/// engine rejects the mutation naming it.
fn versions_read(records: &Records, patch: &Patch, mutations: &[&Mutation]) -> BTreeSet<Lineage> {
    let mut read = BTreeSet::new();
    if let PatchTarget::Route(id) = &patch.target
        && !applied_proposals(patch).is_empty()
        && let Some(latest) = records
            .routes
            .get(id)
            .and_then(|route| route.versions.iter().next_back())
    {
        read.insert(Lineage {
            route: id.clone(),
            version: *latest,
        });
    }
    for mutation in mutations {
        match (mutation, &patch.target) {
            (
                Mutation::CreateJourney {
                    from: Some(from), ..
                },
                _,
            ) => {
                read.insert(from.clone());
            }
            (Mutation::InsertRoute { route, .. }, _) => {
                read.insert(route.clone());
            }
            (change, PatchTarget::Route(id)) if change.edits_graph() => {
                // A11: a change to a route's graph publishes the next version, which starts
                // as a copy of the latest.
                if let Some(latest) = records
                    .routes
                    .get(id)
                    .and_then(|route| route.versions.iter().next_back())
                {
                    read.insert(Lineage {
                        route: id.clone(),
                        version: *latest,
                    });
                }
            }
            _ => {}
        }
    }
    read
}

/// The routes whose header the mutations check (A19: a retired route is closed): the one a
/// journey is created from, or a route is inserted from.
fn headers_read(mutations: &[&Mutation]) -> BTreeSet<RouteId> {
    mutations
        .iter()
        .filter_map(|mutation| match mutation {
            Mutation::CreateJourney {
                from: Some(from), ..
            }
            | Mutation::InsertRoute { route: from, .. } => Some(from.route.clone()),
            _ => None,
        })
        .collect()
}

/// E6: each identity merge's identities (the survivor and every merged one) and the journeys it
/// names.
fn merges(mutations: &[&Mutation]) -> Vec<(BTreeSet<IdentityKey>, BTreeMap<JourneyId, Revision>)> {
    mutations
        .iter()
        .filter_map(|mutation| match mutation {
            Mutation::MergeIdentities {
                survivor,
                merged,
                journeys,
            } => Some((
                std::iter::once(survivor.clone())
                    .chain(merged.iter().cloned())
                    .collect(),
                journeys.clone(),
            )),
            _ => None,
        })
        .collect()
}

/// A19: each journey and route the mutations hard-delete, with the revision it names.
fn hard_deletes(mutations: &[&Mutation]) -> Vec<(DeletedId, Revision)> {
    mutations
        .iter()
        .filter_map(|mutation| match mutation {
            Mutation::DeleteJourney { journey, revision } => {
                Some((DeletedId::Journey(journey.clone()), *revision))
            }
            Mutation::DeleteRoute { route, revision } => {
                Some((DeletedId::Route(route.clone()), *revision))
            }
            _ => None,
        })
        .collect()
}

/// E8: the journeys the identities the mutations write are kept to. Loaded whatever the patch
/// does after: the engine decides where each person ends.
fn kept_journeys(deployment: &Deployment, mutations: &[&Mutation]) -> BTreeSet<JourneyId> {
    let mut found = BTreeSet::new();
    for mutation in mutations {
        let (Mutation::CreateIdentity { identity } | Mutation::EditIdentity { identity }) =
            mutation
        else {
            continue;
        };
        if let Some(journey) = &identity.journey {
            found.insert(journey.clone());
        }
        if !identity.emails.is_empty() {
            for existing in deployment.identities.values() {
                if existing.key == identity.key || existing.journey == identity.journey {
                    continue;
                }
                let Some(other_journey) = &existing.journey else {
                    continue;
                };
                if identity
                    .emails
                    .iter()
                    .any(|email| existing.emails.contains(email))
                {
                    found.insert(other_journey.clone());
                }
            }
        }
    }
    found
}

/// E6, E8: the identities each identity delete removes, and each edit that keeps an identity
/// to a journey checks: the identity, and the keys an earlier merge in the same patch folded
/// into it, which graphs may still name though no alias says so yet.
fn deletes(deployment: &Deployment, mutations: &[&Mutation]) -> Vec<Deletion> {
    let mut folded: BTreeMap<IdentityKey, BTreeSet<IdentityKey>> = BTreeMap::new();
    let mut found: Vec<Deletion> = Vec::new();
    for mutation in mutations {
        match mutation {
            Mutation::MergeIdentities {
                survivor, merged, ..
            } => {
                let mut keys: BTreeSet<IdentityKey> = merged.iter().cloned().collect();
                for key in merged.iter() {
                    keys.extend(folded.remove(key).unwrap_or_default());
                }
                folded.entry(survivor.clone()).or_default().extend(keys);
            }
            Mutation::DeleteIdentity { identity } => {
                let mut keys = BTreeSet::from([identity.clone()]);
                keys.extend(folded.get(identity).cloned().unwrap_or_default());
                found.push(Deletion {
                    identity: identity.clone(),
                    keys,
                    except: None,
                });
            }
            Mutation::EditIdentity { identity }
                if identity.journey.is_some()
                    && deployment
                        .identities
                        .get(&identity.key)
                        .is_none_or(|held| held.journey != identity.journey) =>
            {
                let mut keys = BTreeSet::from([identity.key.clone()]);
                keys.extend(folded.get(&identity.key).cloned().unwrap_or_default());
                found.push(Deletion {
                    identity: identity.key.clone(),
                    keys,
                    except: identity.journey.clone(),
                });
            }
            _ => {}
        }
    }
    found
}

/// Whether `records` already holds the graph.
fn is_loaded(records: &Records, graph: &GraphId) -> bool {
    match graph {
        GraphId::Journey(id) => records.journeys.contains_key(id),
        GraphId::RouteVersion { route, version } => records.versions.contains_key(&Lineage {
            route: route.clone(),
            version: *version,
        }),
    }
}

/// The journey or route the graph belongs to, as a string key that tells the two apart.
fn subject_id(graph: &GraphId) -> String {
    match graph {
        GraphId::Journey(id) => format!("journey:{id}"),
        GraphId::RouteVersion { route: id, .. } => format!("route:{id}"),
    }
}

/// Loads the graph `graph` names, with the journey, route or version it belongs to, unless
/// already loaded.
async fn load_graph(
    store: &dyn Store,
    records: &mut Records,
    graph: &GraphId,
) -> Result<(), StoreError> {
    match graph {
        GraphId::Journey(id) => {
            if !records.journeys.contains_key(id)
                && let Some(found) = journey(store, id).await?
            {
                records.journeys.insert(id.clone(), found);
            }
        }
        GraphId::RouteVersion { route, version } => {
            let lineage = Lineage {
                route: route.clone(),
                version: *version,
            };
            if let std::collections::btree_map::Entry::Vacant(e) = records.versions.entry(lineage) {
                let target = LoadTarget::RouteVersion {
                    route: route.clone(),
                    version: *version,
                };
                if let Some(Document::RouteVersion(found)) = store.load(&target).await? {
                    e.insert(found);
                }
            }
            // A refusal names the route (E8), so its header is read beside its version.
            if !records.routes.contains_key(route)
                && let Some(Document::Route(found)) =
                    store.load(&LoadTarget::Route(route.clone())).await?
            {
                records.routes.insert(route.clone(), found);
            }
        }
    }
    Ok(())
}

/// E6: whether any condition in `graph` compares the answer of an identity decision, which
/// reads the deployment's aliases.
fn compares_identities(graph: &cairn_schema::Graph) -> bool {
    graph
        .nodes
        .values()
        .filter_map(|node| node.relevant_when.as_ref())
        .flat_map(|condition| condition.decisions())
        .any(|decision| graph.is_identity_decision(decision))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cairn_schema::{Graph, from_yaml};

    fn journey_with(nodes: &str) -> Records {
        let graph: Graph = if nodes.is_empty() {
            Graph::default()
        } else {
            from_yaml(&format!("nodes:\n{nodes}")).unwrap()
        };
        let mut records = Records::default();
        records.deployment.revision = Revision::NONE.next();
        let journey = cairn_schema::Journey {
            header: from_yaml(
                "id: j_one\nname: One\nstatus: active\ncreated_at: \"2026-10-01T00:00:00Z\"\ncreated_on: \"2026-10-01\"\n",
            )
            .unwrap(),
            revision: Revision::NONE.next(),
            graph,
        };
        records.journeys.insert("j_one".parse().unwrap(), journey);
        records
    }

    fn note_patch() -> Patch {
        from_yaml(
            "id: p_note\ntarget: {journey: j_one}\nbase_revision: 1\nmutations:\n- op: add_annotation\n  annotation: {key: a_note, note: Hi.}\n",
        )
        .unwrap()
    }

    #[test]
    fn a_journey_comparing_identities_is_held_to_the_deployment_it_was_checked_with() {
        let decision = "- {key: n_who, id: who, kind: decision, title: Who, prompt: Who?, answer_type: identity}\n";
        let compared = format!(
            "{decision}- {{key: n_do, id: do, kind: action, title: Do, relevant_when: {{equals: {{decision: n_who, value: who_a}}}}}}\n"
        );
        let plain = format!("{decision}- {{key: n_do, id: do, kind: action, title: Do}}\n");
        let deployment = Precondition::Revision {
            of: RevisionOf::Domain(Domain::Deployment),
            expected: Revision::NONE.next(),
        };
        for (nodes, expected) in [(compared, vec![deployment]), (plain, Vec::new())] {
            let records = journey_with(&nodes);
            let loaded = Loaded {
                records: records.clone(),
                merges: Vec::new(),
                deletes: Vec::new(),
                hard_deletes: Vec::new(),
            };
            assert_eq!(
                loaded.preconditions(&note_patch(), &records),
                expected,
                "{nodes}"
            );
        }
    }

    /// E6: a route version a patch publishes that assigns an identity was validated against the
    /// deployment as loaded, so a delete committed in between makes it stale; one naming none
    /// is not held.
    #[test]
    fn a_route_version_naming_an_identity_is_held_to_the_deployment_it_was_checked_with() {
        let route = |nodes: &str| {
            let graph: Graph = from_yaml(&format!("nodes:\n{nodes}")).unwrap();
            let mut records = Records::default();
            records.deployment.revision = Revision::NONE.next();
            records.routes.insert(
                "r_one".parse().unwrap(),
                cairn_schema::Route {
                    header: from_yaml("id: r_one\nname: One\n").unwrap(),
                    revision: Revision::NONE.next(),
                    versions: BTreeSet::default(),
                },
            );
            let before = records.clone();
            let lineage = Lineage {
                route: "r_one".parse().unwrap(),
                version: cairn_schema::VersionNumber::FIRST,
            };
            records.versions.insert(
                lineage.clone(),
                cairn_schema::RouteVersion {
                    route: lineage.route,
                    version: lineage.version,
                    published_at: "2026-11-04T12:00:00Z".parse().unwrap(),
                    graph,
                },
            );
            (before, records)
        };
        let patch: Patch = from_yaml(
            "id: p_route\ntarget: {route: r_one}\nbase_revision: 1\nmutations:\n- op: edit_route\n  name: Other\n",
        )
        .unwrap();
        let decision = "- {key: n_who, id: who, kind: decision, title: Who, prompt: Who?, answer_type: identity}\n";
        let held = format!(
            "{decision}- {{key: n_do, id: do, kind: action, title: Do, relevant_when: {{equals: {{decision: n_who, value: who_a}}}}}}\n"
        );
        let free = format!("{decision}- {{key: n_do, id: do, kind: action, title: Do}}\n");
        for (nodes, held_count) in [(held, 1), (free, 0)] {
            let (before, after) = route(&nodes);
            let loaded = Loaded {
                records: before,
                merges: Vec::new(),
                deletes: Vec::new(),
                hard_deletes: Vec::new(),
            };
            assert_eq!(
                loaded.preconditions(&patch, &after).len(),
                held_count,
                "{nodes}"
            );
        }
    }

    /// E6: a journey patch that leaves an identity named in an answer is held to the deployment
    /// revision it was loaded at, named by the patch or not: a delete committed in between
    /// makes it stale.
    #[test]
    fn a_journey_naming_an_identity_is_held_to_the_deployment_it_was_checked_with() {
        let nodes = "- {key: n_who, id: who, kind: decision, title: Who, prompt: Who?, answer_type: identity}\n";
        let mut records = journey_with(nodes);
        let journey = records.journeys.values_mut().next().unwrap();
        journey.graph.state.answers.insert(
            "n_who".parse().unwrap(),
            cairn_schema::AnswerValue::Identity("who_a".parse().unwrap()),
        );
        let loaded = Loaded {
            records: records.clone(),
            merges: Vec::new(),
            deletes: Vec::new(),
            hard_deletes: Vec::new(),
        };
        assert_eq!(
            loaded.preconditions(&note_patch(), &records),
            vec![Precondition::Revision {
                of: RevisionOf::Domain(Domain::Deployment),
                expected: Revision::NONE.next(),
            }]
        );
    }

    /// E6: a delete that follows a merge in the same patch is checked against the keys the merge
    /// folded into the identity as well, which no alias names yet.
    #[test]
    fn a_delete_after_a_merge_in_one_patch_checks_the_folded_keys() {
        let patch: Patch = from_yaml(
            "id: p_both\ntarget: deployment\nbase_revision: 1\nmutations:\n- op: merge_identities\n  survivor: who_b\n  merged: [who_a]\n  journeys: {}\n- op: delete_identity\n  identity: who_b\n",
        )
        .unwrap();
        let mutations: Vec<&Mutation> = patch.mutations.as_slice().iter().collect();
        let keys = |names: &[&str]| -> BTreeSet<IdentityKey> {
            names.iter().map(|name| name.parse().unwrap()).collect()
        };
        assert_eq!(
            deletes(&Deployment::default(), &mutations),
            vec![Deletion {
                identity: "who_b".parse().unwrap(),
                keys: keys(&["who_a", "who_b"]),
                except: None,
            }]
        );
    }

    /// The patch's effect on the guards: what `preconditions` asks of the result `after`, whose
    /// identities are given as YAML.
    fn kept_guards(mutations: &str, before: &str, after: &str) -> Vec<Precondition> {
        let patch: Patch = from_yaml(&format!(
            "id: p_keep\ntarget: deployment\nbase_revision: 1\nmutations:\n{mutations}"
        ))
        .unwrap();
        let deployment = |identities: &str| -> Deployment {
            from_yaml(&format!("revision: 1\nidentities: {identities}\n")).unwrap()
        };
        let mut records = journey_with("");
        records.deployment = deployment(before);
        let mut result = records.clone();
        result.deployment = deployment(after);
        let loaded = Loaded {
            records,
            merges: Vec::new(),
            deletes: Vec::new(),
            hard_deletes: Vec::new(),
        };
        loaded.preconditions(&patch, &result)
    }

    /// E8: an edit that keeps an identity to a journey is searched like a delete, except that
    /// the journey may still refer to the person; the commit guards the person on the result
    /// and holds the journey's revision as loaded. Sharing, or an edit that leaves the
    /// journey as it is, needs neither.
    #[test]
    fn a_keep_is_guarded_like_a_delete_but_for_its_own_journey() {
        let keep = "- op: edit_identity\n  identity: {key: who_a, name: A, journey: j_one}\n";
        let patch: Patch = from_yaml(&format!(
            "id: p_keep\ntarget: deployment\nbase_revision: 1\nmutations:\n{keep}- op: edit_identity\n  identity: {{key: who_b, name: B}}\n"
        ))
        .unwrap();
        let mutations: Vec<&Mutation> = patch.mutations.as_slice().iter().collect();
        assert_eq!(
            deletes(&Deployment::default(), &mutations),
            vec![Deletion {
                identity: "who_a".parse().unwrap(),
                keys: BTreeSet::from(["who_a".parse().unwrap()]),
                except: Some("j_one".parse().unwrap()),
            }],
            "sharing needs no search"
        );
        let held: Deployment =
            from_yaml("revision: 1\nidentities: [{key: who_a, name: A, journey: j_one}]\n")
                .unwrap();
        assert_eq!(deletes(&held, &mutations), Vec::new());
        assert_eq!(
            kept_journeys(&held, &mutations),
            BTreeSet::from(["j_one".parse().unwrap()])
        );
        let held = kept_guards(
            keep,
            "[{key: who_a, name: A}]",
            "[{key: who_a, name: A, journey: j_one}]",
        );
        assert!(held.contains(&Precondition::Unreferenced {
            identities: BTreeSet::from(["who_a".parse().unwrap()]),
            except: Some("j_one".parse().unwrap()),
        }));
        assert!(held.contains(&Precondition::Revision {
            of: RevisionOf::Domain(Domain::Journey("j_one".parse().unwrap())),
            expected: Revision::NONE.next(),
        }));
        let left = "[{key: who_a, name: A, journey: j_one}]";
        assert_eq!(kept_guards(keep, left, left), Vec::new());
    }

    /// E8: a keep that ends shared, merged into a shared person, or removed by a delete
    /// guards nothing as a keep: the guards follow where the result leaves each person.
    #[test]
    fn a_keep_that_the_patch_undoes_needs_no_keep_guard() {
        let keep = "- op: edit_identity\n  identity: {key: who_a, name: A, journey: j_one}\n";
        let before = "[{key: who_a, name: A}, {key: who_b, name: B}]";
        for (after_mutations, after) in [
            (
                "- op: edit_identity\n  identity: {key: who_a, name: A}\n",
                before,
            ),
            (
                "- op: merge_identities\n  survivor: who_b\n  merged: [who_a]\n  journeys: {}\n",
                "[{key: who_b, name: B}]",
            ),
            (
                "- op: delete_identity\n  identity: who_a\n",
                "[{key: who_b, name: B}]",
            ),
        ] {
            let held = kept_guards(&format!("{keep}{after_mutations}"), before, after);
            assert_eq!(held, Vec::new(), "{after_mutations}");
        }
    }

    /// E8: a journey deleted after the person kept to it was shared stays out of the deleted
    /// journey's guard: the person is still there.
    #[test]
    fn a_person_shared_before_their_journey_is_deleted_is_not_guarded_as_removed() {
        let mutations = "- op: edit_identity\n  identity: {key: who_a, name: A}\n- op: delete_journey\n  journey: j_one\n  revision: 1\n";
        let before = "[{key: who_a, name: A, journey: j_one}]";
        let patch: Patch = from_yaml(&format!(
            "id: p_share\ntarget: deployment\nbase_revision: 1\nmutations:\n{mutations}"
        ))
        .unwrap();
        let records = journey_with("");
        let deployment = |identities: &str| -> Deployment {
            from_yaml(&format!("revision: 1\nidentities: {identities}\n")).unwrap()
        };
        let guards = |after: &str| {
            let mut loaded = records.clone();
            loaded.deployment = deployment(before);
            let mut result = records.clone();
            result.deployment = deployment(after);
            Loaded {
                records: loaded,
                merges: Vec::new(),
                deletes: Vec::new(),
                hard_deletes: vec![(
                    DeletedId::Journey("j_one".parse().unwrap()),
                    Revision::NONE.next(),
                )],
            }
            .preconditions(&patch, &result)
            .into_iter()
            .filter(|found| matches!(found, Precondition::Unreferenced { .. }))
            .count()
        };
        assert_eq!(guards("[{key: who_a, name: A}]"), 0, "shared first");
        assert_eq!(guards("[]"), 1, "removed with the journey");
    }
}
