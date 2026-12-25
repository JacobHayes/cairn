//! Route files through the service (A13; ARCHITECTURE, File format; Portable data): a route
//! version exported to the file document, and a file imported as a proposal that creates the
//! route or publishes its next version, matched against the latest version. An import changes
//! nothing until a person applies its proposal (A11, I6).
//!
//! Cost: an export loads the route and the version; an import loads the route and its latest
//! version, builds the graph once (O(n log n) and one validation) and plans the changes from
//! that version to it, then writes one proposal of at most the file's nodes, roles, and kinds
//! as mutations.

use std::collections::{BTreeMap, BTreeSet};

use cairn_engine::format::{RouteHeading, plan};
use cairn_engine::{ApplyInputs, DerivedJourney, Graph, import};
use cairn_schema::{
    AgentRow, AnswerValue, Date, Deployment, Domain, EventType, KeyAllocator, Limit, ListQuery,
    Markdown, Mutation, Mutations, NodeKey, Patch, PatchId, PatchTarget, ProposalId, Rejection,
    Revision, RouteFile, RouteId, Subject, VersionNumber, Violation, ViolationCode, Violations,
};
use cairn_store::{EventQuery, PageSize};

use crate::write::{engine, violation};
use crate::{
    Call, DomainPatch, ProposalWritten, ProposeError, Proposing, Service, ServiceError, WriteError,
};

/// C14: the outcome of trying a route graph under hypothetical decision answers: either the
/// derived journey's nodes in rank order (first page and total count), or the violations the
/// answers broke.
#[derive(Clone, Debug, PartialEq)]
pub enum RouteTrial {
    /// Every answer applied cleanly: the derived journey started on `start`, never stored.
    Derived {
        /// The day the trial journey started.
        start: Date,
        /// The first page of nodes in rank order, in `list_nodes` row shape.
        nodes: Vec<AgentRow>,
        /// How many nodes the trial journey has in all.
        total: u32,
    },
    /// One or more answers broke a rule; the route itself is still valid.
    Violations(Vec<Violation>),
}

impl Service {
    /// C14: tries version `version` of `route` (the latest when none is given) under `answers`
    /// on `start` (the deployment's today for `call` when absent), deriving the journey it
    /// would start and never storing anything. None when the route or version does not exist.
    ///
    /// # Errors
    ///
    /// When the store fails or the engine panics.
    pub async fn route_trial(
        &self,
        call: &Call,
        route: &RouteId,
        version: Option<VersionNumber>,
        answers: &BTreeMap<NodeKey, AnswerValue>,
        start: Option<Date>,
    ) -> Result<Option<RouteTrial>, ServiceError> {
        let Some(held) = self.route(route).await? else {
            return Ok(None);
        };
        let number = version.unwrap_or_else(|| held.latest_version());
        let Some(found) = self.route_version(route, number).await? else {
            return Ok(None);
        };
        let domain = Domain::Route(route.clone());
        self.trial_graph(call, &domain, &found.graph, answers, start)
            .await
            .map(Some)
    }

    /// C14: tries an already-loaded route graph under `answers` on `start` (today when absent).
    pub(crate) async fn trial_graph(
        &self,
        call: &Call,
        domain: &Domain,
        graph: &cairn_schema::Graph,
        answers: &BTreeMap<NodeKey, AnswerValue>,
        start: Option<Date>,
    ) -> Result<RouteTrial, ServiceError> {
        let deployment = self.deployment().await?;
        let start = start.unwrap_or_else(|| self.settings.today(call.now));
        let inputs = ApplyInputs {
            today: start,
            at: call.now,
            actor: call.actor.clone(),
            note: None,
        };
        let mut derive_inputs =
            self.settings
                .derive_inputs(call.now, BTreeSet::new(), deployment.clone());
        derive_inputs.today = start;
        let route_id = match domain {
            Domain::Route(id) => Some(id),
            _ => None,
        };
        let (mut records, lineage, read_patch) =
            cairn_engine::trial::setup(route_id, graph, deployment.clone(), call.now);
        crate::load::fill_reads(&*self.store, &mut records, &read_patch).await?;
        engine(domain, || {
            match cairn_engine::trial(&records, lineage, answers, &inputs, &derive_inputs) {
                Ok((built, derived)) => {
                    let page = DerivedJourney::new(&built, &derived)
                        .list(&ListQuery::default(), &BTreeSet::new())
                        .unwrap_or_else(|error| {
                            unreachable!("a default list query names no missing node: {error}")
                        });
                    let nodes = page.rows.iter().map(AgentRow::of).collect();
                    RouteTrial::Derived {
                        start,
                        nodes,
                        total: page.total,
                    }
                }
                Err(Rejection::Invalid { violations }) => {
                    RouteTrial::Violations(violations.as_slice().to_vec())
                }
                Err(other) => unreachable!(
                    "an in-memory trial against scratch records is never stale or reused: {other:?}"
                ),
            }
        })
    }

    /// A13: version `version` of `route` as a file (the latest when none is given), every key
    /// kept and everything in one sorted order, naming the version it is. None when the route
    /// or version does not exist.
    ///
    /// # Errors
    ///
    /// When the store fails or the engine panics.
    ///
    /// # Panics
    ///
    /// Never: a stored graph that fails validation is a bug, caught with the engine's panics
    /// and answered as [`ServiceError::EnginePanic`].
    pub async fn export_route(
        &self,
        route: &RouteId,
        version: Option<VersionNumber>,
    ) -> Result<Option<RouteFile>, ServiceError> {
        let Some(held) = self.route(route).await? else {
            return Ok(None);
        };
        let number = version.unwrap_or_else(|| held.latest_version());
        let Some(found) = self.route_version(route, number).await? else {
            return Ok(None);
        };
        let (document, extends) = (found.graph, Some(number));
        let heading = RouteHeading {
            route: route.clone(),
            name: held.header.name,
            description: held.header.description,
            extends,
        };
        let domain = cairn_schema::Domain::Route(route.clone());
        Ok(Some(engine(&domain, || {
            // A route has no answers, so no deployment changes what it means.
            let graph = match Graph::new(document, &Deployment::default()) {
                Ok(graph) => graph,
                Err(violations) => panic!("a stored route graph is valid: {violations:?}"),
            };
            cairn_engine::export(&graph, &heading)
        })?))
    }

    /// A13: imports `file` as `call`'s actor: a proposal that creates the route when none has
    /// its id, or publishes its next version, titled for the file's route. The file is matched
    /// against the route's latest version, whichever one the file names as extended: an
    /// unchanged node keeps its key by path, a moved node the key it carries, and an unknown
    /// path a new key, never one the latest version holds or retired (a key the file carries
    /// that it retired is a violation). The proposal holds the changes from that version to
    /// the file. New keys are minted from the patch id, and so is the proposal's id, so a
    /// resubmission builds the same proposal and is answered from its receipt (H5).
    ///
    /// # Errors
    ///
    /// [`ProposeError::Write`] with every violation of the file (A15) or of its changes,
    /// when the file holds no change, or for a stale or reused patch, or when the store fails
    /// or the engine panics.
    pub async fn import_route(
        &self,
        call: &Call,
        patch_id: PatchId,
        file: &RouteFile,
    ) -> Result<ProposalWritten, ProposeError> {
        let route = &file.route;
        let id = imported_id(&patch_id, file);
        // H5: a resubmission is answered from the receipt of the write it repeats, whatever
        // the route has become since, and only when that write created this very proposal:
        // the proposal's id names the patch id and the file, so another file under the same
        // patch id is a reused id.
        if let Some(receipt) = self
            .store
            .receipt(&patch_id)
            .await
            .map_err(WriteError::from)?
        {
            let query = EventQuery {
                patch: Some(patch_id.clone()),
                size: PageSize::new(1),
                ..EventQuery::default()
            };
            let wrote = self.store.events(&query).await.map_err(WriteError::from)?;
            let created = wrote.items.first().is_some_and(|logged| {
                logged.event.event_type == EventType::ProposalCreated
                    && logged.event.subject == Subject::Proposal(id.clone())
            });
            if created && receipt.domain == cairn_schema::Domain::Route(route.clone()) {
                return Ok(ProposalWritten::AlreadySaved {
                    receipt,
                    proposal: id,
                });
            }
            return Err(WriteError::Rejected(Rejection::PatchIdReused { patch_id }).into());
        }
        let held = self.route(route).await?;
        let latest = held.as_ref().map(cairn_schema::Route::latest_version);
        if let Some(number) = file.extends
            && held
                .as_ref()
                .is_none_or(|found| !found.versions.contains(&number))
        {
            return Err(invalid(violation(
                ViolationCode::TargetMissing,
                None,
                format!(
                    "version {number} of route {route}, which the file extends, does not exist"
                ),
            ))
            .into());
        }
        let base_revision = held.as_ref().map_or(Revision::NONE, |found| found.revision);
        let patch = self
            .import_patch(&patch_id, file, base_revision, latest)
            .await?;
        let title = imported_title(file.name.as_str());
        let submitted = match DomainPatch::new(patch, Some(title)) {
            Ok(submitted) => submitted,
            Err(error) => unreachable!("a route patch is a domain patch: {error}"),
        };
        let proposing = Proposing::named(Some(id.clone()), None)?
            .unwrap_or_else(|| unreachable!("a proposal id was given"));
        self.propose(call, &submitted, &proposing).await
    }

    /// A13: the patch importing `file` at route revision `base_revision` (0 creates the
    /// route): the changes from version `against` (the latest) to the file's graph, its keys
    /// matched against that version and kept clear of every key it holds or retired.
    async fn import_patch(
        &self,
        patch_id: &PatchId,
        file: &RouteFile,
        base_revision: Revision,
        against: Option<VersionNumber>,
    ) -> Result<Patch, WriteError> {
        let route = &file.route;
        let base = match against {
            Some(number) => self
                .route_version(route, number)
                .await?
                .map(|found| found.graph),
            None => None,
        };
        let mut keys = PatchKeys::new(patch_id);
        let domain = cairn_schema::Domain::Route(route.clone());
        let graph = engine(&domain, || import(file, base.as_ref(), &mut keys))?
            .map_err(|violations| WriteError::Rejected(Rejection::Invalid { violations }))?;
        let mut mutations = Vec::new();
        if base_revision == Revision::NONE {
            mutations.push(Mutation::CreateRoute {
                name: file.name.clone(),
                description: file.description.clone(),
            });
        }
        mutations.extend(plan(base.as_ref(), graph.document()));
        if mutations.is_empty() {
            return Err(invalid(violation(
                ViolationCode::TargetMissing,
                None,
                format!("the file holds no change from route {route}'s latest version"),
            )));
        }
        let mutations = Mutations::new(mutations).map_err(|_| {
            let mut found = violation(
                ViolationCode::LimitExceeded,
                None,
                "the file builds more mutations than one patch may hold".to_owned(),
            );
            found.limit = Some(Limit::MutationCountPerPatch);
            invalid(found)
        })?;
        Ok(Patch {
            id: patch_id.clone(),
            target: PatchTarget::Route(route.clone()),
            base_revision,
            deployment_revision: None,
            mutations,
        })
    }
}

/// The proposal an import of `file` under `patch` is: its id derived from both, so a
/// resubmitted import is the same proposal and another file under the same patch id is not.
fn imported_id(patch: &PatchId, file: &RouteFile) -> ProposalId {
    let content = match cairn_schema::to_json(file) {
        Ok(content) => content,
        Err(error) => unreachable!("a route file serializes: {error}"),
    };
    let body = cairn_schema::id::fnv1a_body(&[
        b"import",
        &[0],
        patch.as_str().as_bytes(),
        &[0],
        content.as_bytes(),
    ]);
    match format!("pr_import_{body}").parse() {
        Ok(id) => id,
        Err(error) => unreachable!("a derived proposal id parses: {error}"),
    }
}

/// The title of an import of a route named `name`, cut at a character boundary to fit.
fn imported_title(name: &str) -> Markdown {
    let before = "Import ";
    let room = usize::try_from(cairn_schema::limits::TITLE_BYTES_MAX)
        .unwrap_or(usize::MAX)
        .saturating_sub(before.len());
    let kept = name
        .char_indices()
        .map(|(at, each)| at + each.len_utf8())
        .take_while(|end| *end <= room)
        .last()
        .map_or("", |end| &name[..end]);
    match format!("{before}{kept}").parse() {
        Ok(title) => title,
        Err(error) => unreachable!("a cut title fits: {error}"),
    }
}

fn invalid(found: cairn_schema::Violation) -> WriteError {
    match Violations::new(vec![found]) {
        Ok(violations) => WriteError::Rejected(Rejection::Invalid { violations }),
        Err(error) => unreachable!("one violation is a list: {error}"),
    }
}

/// Mints key bodies from a patch id (PRD, Login and references: the host decides how):
/// the FNV-1a hash of the id, the key's prefix, and a counter, as 16 hex digits. The same
/// patch id mints the same keys, so a resubmitted import is the same patch (H5); different
/// patch ids mint different keys with overwhelming likelihood, and the engine draws again for
/// a body a graph already holds or retired.
///

#[derive(Clone, Debug)]
pub struct PatchKeys {
    seed: String,
    count: u64,
}

impl PatchKeys {
    /// The keys `patch` mints, from its first.
    #[must_use]
    pub fn new(patch: &PatchId) -> Self {
        Self {
            seed: patch.to_string(),
            count: 0,
        }
    }
}

impl KeyAllocator for PatchKeys {
    fn next_body(&mut self, prefix: &'static str) -> String {
        self.count += 1;
        cairn_schema::id::fnv1a_body(&[
            self.seed.as_bytes(),
            &[0],
            prefix.as_bytes(),
            &[0],
            &self.count.to_le_bytes(),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_patch_id_mints_one_sequence_and_another_a_different_one() {
        let mint = |id: &str| {
            let mut keys = PatchKeys::new(&id.parse().unwrap());
            (0..4)
                .map(|_| keys.next_body("n_"))
                .collect::<Vec<String>>()
        };
        let first = mint("p_import");
        assert_eq!(first, mint("p_import"));
        assert_ne!(first, mint("p_import_again"));
        let distinct: std::collections::BTreeSet<&String> = first.iter().collect();
        assert_eq!(distinct.len(), first.len());
        for body in &first {
            assert!(format!("n_{body}").parse::<cairn_schema::NodeKey>().is_ok());
        }
    }
}
