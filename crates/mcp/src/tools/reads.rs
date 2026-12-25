//! The store-backed read tools: the route and journey indexes, a route's graph and its
//! file, a proposal under review, search, and history; and the shipped workflows.

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    Actor, AgentId, AgentRow, AnswerValue, AttachmentKey, Consequences, Cursor, Date, Domain,
    EventType, Identity, IdentityKey, JourneyId, JourneyStatus, KeyRefs, Lineage, Markdown,
    Mutation, Node, NodeKey, ParticipationKind, PatchEvents, PatchId, Proposal, ProposalClosing,
    ProposalId, ProposalOutline, ProposalPreview, ProposalStatus, ReviewItem, Revision,
    RevisionConflict, Role, RoleKey, RouteHeader, RouteId, Subject, Timestamp, Title, TouchedSet,
    UnresolvedItem, UserId, VersionNumber, Violation, WebAddress, Write, to_yaml,
};
use cairn_service::{Call, ProposalListing, ProposalReview, RouteTrial, StaleBase};
use cairn_store::{JourneyQuery, PageSize, ProposalCursor, SearchHit, SearchQuery};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::{Cut, Paged, page};
use crate::instructions::{self, Workflow};
use crate::toolset::{Spec, Writes, output, parse, schema};
use crate::{ToolError, ToolSet};

/// The store-backed read tools.
pub(crate) const SPECS: &[Spec] = &[
    Spec {
        name: "list_journeys",
        description: "Journeys, paged: status, owners, route version, revision. Filter by \
            status, route, owner, or the identities they refer \
            to.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<ListJourneys>,
        output: schema::<JourneysOutput>,
    },
    Spec {
        name: "list_identities",
        description: "People and teams, paged, users first. `text` matches a name or email; \
            `journey` keeps to who that journey can name.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<ListIdentities>,
        output: schema::<IdentitiesOutput>,
    },
    Spec {
        name: "list_routes",
        description: "Routes, paged: name, latest version, \
            open proposals.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<ListRoutes>,
        output: schema::<RoutesOutput>,
    },
    Spec {
        name: "get_route",
        description: "A route's latest, or a given `version`: roles, kinds, default \
            owner, and a page of nodes; `answers` tries it as an unstored journey.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<GetRoute>,
        output: schema::<RouteOutput>,
    },
    Spec {
        name: "export_route",
        description: "A route version (the latest by default) as a YAML route file.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<ExportRoute>,
        output: schema::<ExportOutput>,
    },
    Spec {
        name: "list_proposals",
        description: "Open proposals, newest first, paged: under one destination, waiting on you, or \
            creating a journey or route. A proposal stays listed until applied or discarded, so \
            this finds one whose id you lost.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<ListProposals>,
        output: schema::<ProposalsOutput>,
    },
    Spec {
        name: "get_proposal",
        description: "A proposal's header, a page of its review items and what it does in counts; `review` \
            adds what applying it now would do, `mutations` a page of its drafted mutations, \
            `answers` tries a route proposal.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<GetProposal>,
        output: schema::<ProposalOutput>,
    },
    Spec {
        name: "search",
        description: "Text search over journeys: names, descriptions, node titles and \
            descriptions, notes, resources.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<Search>,
        output: schema::<SearchOutput>,
    },
    Spec {
        name: "get_history",
        description: "A journey's or one node's history by patch, paged: who, when, what, \
            and the note.",
        writes: Writes::Nothing,
        destructive: false,
        schema: schema::<GetHistory>,
        output: schema::<HistoryOutput>,
    },
    Spec {
        name: "get_workflow",
        description: "A workflow: the steps for one kind of job, by name. Read the one that \
            fits before you do its job.",
        writes: Writes::Nothing,
        destructive: false,
        schema: workflow_schema,
        output: schema::<Workflow>,
    },
];

impl ToolSet {
    /// Runs the store-backed read tool `name`.
    pub(crate) async fn read(
        &self,
        call: &Call,
        name: &str,
        arguments: Value,
    ) -> Result<Value, ToolError> {
        match name {
            "list_journeys" => output(self.list_journeys(call, parse(&arguments)?).await),
            "list_identities" => output(self.list_identities(parse(&arguments)?).await),
            "list_routes" => output(self.list_routes(parse(&arguments)?).await),
            "get_route" => output(self.get_route(call, parse(&arguments)?).await),
            "export_route" => output(self.export_route(parse(&arguments)?).await),
            "list_proposals" => output(self.list_proposals(call, parse(&arguments)?).await),
            "get_proposal" => output(self.get_proposal(call, parse(&arguments)?).await),
            "search" => output(self.search(parse(&arguments)?).await),
            "get_history" => output(self.get_history(parse(&arguments)?).await),
            "get_workflow" => output(workflow(parse(&arguments)?)),
            _ => Err(ToolError::UnknownTool {
                name: name.to_owned(),
            }),
        }
    }
}

/// `list_identities`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ListIdentities {
    /// Matches a name or email, ignoring case.
    #[serde(default)]
    text: Option<String>,
    /// Only who this journey can name: shared people and those kept to it.
    #[serde(default)]
    journey: Option<JourneyId>,
    #[serde(default)]
    cursor: Cursor,
}

/// A page of the identities.
#[derive(Debug, Serialize, JsonSchema)]
struct IdentitiesOutput {
    /// The deployment revision: the `base_revision` of a `manage_identity` write, or of an
    /// `apply_patch` to the deployment.
    revision: Revision,
    identities: Paged<IdentityRow>,
}

/// An identity in the list.
#[derive(Debug, Serialize, JsonSchema)]
struct IdentityRow {
    #[serde(flatten)]
    identity: Identity,
    /// Keys merged into it: journeys that name one of these name this identity.
    merged: Vec<IdentityKey>,
    /// Signs in: a login's verified email is theirs.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    user: bool,
}

/// `list_routes`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ListRoutes {
    #[serde(default)]
    after: Option<RouteId>,
}

/// A page of the route index.
#[derive(Debug, Serialize, JsonSchema)]
struct RoutesOutput {
    routes: Vec<RouteRow>,
    /// Pass as `after` for the next page; absent on the last.
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<RouteId>,
}

/// A route in the index.
#[derive(Debug, Serialize, JsonSchema)]
struct RouteRow {
    /// The page that shows the route.
    url: String,
    #[serde(flatten)]
    header: RouteHeader,
    revision: Revision,
    latest_version: VersionNumber,
    /// Proposals open against the route.
    open_proposals: u32,
}

/// `get_route`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct GetRoute {
    route: RouteId,
    /// The latest version when absent.
    #[serde(default)]
    version: Option<VersionNumber>,
    #[serde(default)]
    cursor: Cursor,
    #[serde(default)]
    versions_cursor: Cursor,
    /// Try the route under these answers, by decision key: returns `trial`, a journey of it
    /// started on `start` (today when absent) with them recorded, never stored.
    #[serde(default)]
    answers: Option<BTreeMap<NodeKey, AnswerValue>>,
    /// With `answers`: the day the trial journey starts.
    #[serde(default)]
    start: Option<Date>,
}

/// A route and one of its graphs.
#[derive(Debug, Serialize, JsonSchema)]
struct RouteOutput {
    /// The page that shows the route, at the `version` asked for.
    url: String,
    #[serde(flatten)]
    header: RouteHeader,
    /// The route revision: the `base_revision` of a route patch.
    revision: Revision,
    /// Its published versions, newest first, a page of them; pass `next` as
    /// `versions_cursor` for the next page.
    versions: Paged<VersionNumber>,
    /// The graph asked for.
    graph: GraphPage,
    /// The route's open proposals, newest first: the first page of them and how many there
    /// are in all; `list_proposals` with this route as the destination reads the rest.
    proposals: Cut<RouteProposal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trial: Option<Trial>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    trial_violations: Vec<Violation>,
}

/// A journey started from a route under hypothetical answers, derived and never stored.
#[derive(Debug, Serialize, JsonSchema)]
struct Trial {
    start: Date,
    /// Every node in rank order, in `list_nodes` row shape.
    nodes: Cut<AgentRow>,
}

/// An open proposal on a route.
#[derive(Debug, Serialize, JsonSchema)]
struct RouteProposal {
    id: ProposalId,
    title: Title,
    /// The page that shows the proposal for review.
    url: String,
}

/// A page of a route graph.
#[derive(Debug, Serialize, JsonSchema)]
struct GraphPage {
    /// The version.
    version: VersionNumber,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_owner: Option<RoleKey>,
    roles: Vec<Role<KeyRefs>>,
    participation_kinds: Vec<ParticipationKind<KeyRefs>>,
    nodes: Paged<Node<KeyRefs>>,
}

impl GraphPage {
    fn of(graph: &cairn_schema::Graph, version: VersionNumber, cursor: Cursor) -> Self {
        Self {
            version,
            default_owner: graph.default_owner.clone(),
            roles: graph.roles.values().cloned().collect(),
            participation_kinds: graph.participation_kinds.values().cloned().collect(),
            nodes: page(graph.nodes.values().cloned().collect(), cursor),
        }
    }
}

/// `list_journeys`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ListJourneys {
    #[serde(default)]
    statuses: BTreeSet<JourneyStatus>,
    #[serde(default)]
    route: Option<RouteId>,
    // PRD: H3.
    /// Journeys that refer to the caller.
    #[serde(default)]
    mine: bool,
    /// Journeys that refer to any of these identities (owner, answer, role fill,
    /// participation, condition).
    #[serde(default)]
    referencing: BTreeSet<IdentityKey>,
    #[serde(default)]
    owners: BTreeSet<IdentityKey>,
    #[serde(default)]
    after: Option<JourneyId>,
}

/// A page of the journey index.
#[derive(Debug, Serialize, JsonSchema)]
struct JourneysOutput {
    journeys: Vec<JourneyRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<JourneyId>,
}

/// A journey in the index.
#[derive(Debug, Serialize, JsonSchema)]
struct JourneyRow {
    id: JourneyId,
    /// The page that shows the journey.
    url: String,
    name: Title,
    status: JourneyStatus,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    owners: Vec<IdentityKey>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lineage: Option<Lineage>,
    revision: Revision,
}

/// `export_route`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ExportRoute {
    route: RouteId,
    /// The latest version when absent.
    #[serde(default)]
    version: Option<VersionNumber>,
}

/// A route file.
#[derive(Debug, Serialize, JsonSchema)]
struct ExportOutput {
    route: RouteId,
    /// The route file, in YAML.
    file: String,
}

/// Which open proposals `list_proposals` lists.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProposalsScope {
    /// The ones under `destination`.
    Destination,
    /// The ones waiting on the caller.
    Waiting,
    /// The ones that would create a journey.
    NewJourneys,
    /// The ones that would create a route.
    NewRoutes,
}

/// `list_proposals`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ListProposals {
    scope: ProposalsScope,
    /// For the `destination` scope.
    #[serde(default)]
    destination: Option<Domain>,
    #[serde(default)]
    after: Option<ProposalAfter>,
}

/// Where a proposal page resumes.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProposalAfter {
    created_at: Timestamp,
    id: ProposalId,
}

/// A page of open proposals.
#[derive(Debug, Serialize, JsonSchema)]
struct ProposalsOutput {
    /// How many open proposals the scope holds in all.
    count: u32,
    proposals: Vec<ProposalListed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<ProposalAfter>,
}

/// An open proposal in a listing.
#[derive(Debug, Serialize, JsonSchema)]
struct ProposalListed {
    id: ProposalId,
    /// The page that shows the proposal for review.
    url: String,
    destination: Domain,
    title: Title,
    /// Its editing revision.
    revision: Revision,
    created_by: UserId,
    #[serde(skip_serializing_if = "Option::is_none")]
    proposing_agent: Option<AgentId>,
    created_at: Timestamp,
    /// Whether its destination exists yet; a proposal can create it.
    destination_exists: bool,
    /// Whether its destination moved since it was drafted (written, created, or removed
    /// since): refresh it before applying.
    stale: bool,
}

/// `get_proposal`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct GetProposal {
    proposal: ProposalId,
    /// Also preview what applying it now would do.
    #[serde(default)]
    review: bool,
    /// Also a page of its drafted mutations, in order.
    #[serde(default)]
    mutations: bool,
    /// With `mutations`, where the page starts.
    #[serde(default)]
    cursor: Cursor,
    /// Where the page of review items starts, from the `next` of the last page of them.
    #[serde(default)]
    items_cursor: Cursor,
    /// Try the route under these answers, by decision key: returns `trial`, a journey of it
    /// started on `start` (today when absent) with them recorded, never stored.
    #[serde(default)]
    answers: Option<BTreeMap<NodeKey, AnswerValue>>,
    /// With `answers`: the day the trial journey starts.
    #[serde(default)]
    start: Option<Date>,
}

/// A proposal's header and outline, its review when asked for, and its drafted mutations when
/// asked for.
#[derive(Debug, Serialize, JsonSchema)]
struct ProposalOutput {
    proposal: ProposalHeader,
    /// A page of its review items (identity mappings, exclusions, cascades) with the choices
    /// made; absent for a proposal you drafted yourself. More pages come with `items_cursor`.
    #[serde(skip_serializing_if = "Option::is_none")]
    items: Option<Paged<ReviewItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mutations: Option<Paged<Mutation>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<Review>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trial: Option<Trial>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    trial_violations: Vec<Violation>,
}

// PRD: C14, I6.
/// A proposal without its drafted mutations.
#[derive(Debug, Serialize, JsonSchema)]
struct ProposalHeader {
    id: ProposalId,
    title: Title,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<Markdown>,
    destination: Domain,
    status: ProposalStatus,
    /// Its editing revision: the next change to it and `reviewed_revision` name it.
    revision: Revision,
    /// The destination's revision it was drafted against: the base of anything added.
    destination_revision: Revision,
    created_by: UserId,
    #[serde(skip_serializing_if = "Option::is_none")]
    proposing_agent: Option<AgentId>,
    created_at: Timestamp,
    /// Who applied or discarded it, and when; absent while it is open.
    #[serde(skip_serializing_if = "Option::is_none")]
    closed: Option<ProposalClosing>,
    /// What it does, in counts.
    outline: ProposalOutline,
    /// The page that shows the proposal for review.
    url: String,
}

impl ProposalHeader {
    fn of(proposal: Proposal, outline: ProposalOutline, url: String) -> Self {
        let Proposal {
            id,
            destination,
            revision,
            status,
            draft,
            proposing_agent,
            created_by,
            created_at,
            closed,
        } = proposal;
        Self {
            id,
            title: draft.title,
            description: draft.description,
            destination,
            status,
            revision,
            destination_revision: draft.destination_revision,
            created_by,
            proposing_agent,
            created_at,
            closed,
            outline,
            url,
        }
    }
}

// PRD: C14, D7.
/// What applying a proposal now would do.
#[derive(Debug, Serialize, JsonSchema)]
struct Review {
    /// Review items that still need a choice before it can be applied.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unresolved: Vec<UnresolvedItem>,
    /// Every violation of the result; empty when it would apply.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    violations: Vec<Violation>,
    /// For a journey, the start of its frontier after, in rank order; once it is applied,
    /// `list_nodes` pages the whole of it.
    #[serde(default, skip_serializing_if = "Cut::is_empty")]
    frontier: Cut<NodeKey>,
    // PRD: D7.
    /// What it would cause, by journey.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    consequences: BTreeMap<JourneyId, Consequences>,
    /// When the destination moved since it was drafted: the revisions and what changed.
    /// Refresh it (`edit_proposal` with `refresh`) and review again.
    #[serde(skip_serializing_if = "Option::is_none")]
    stale: Option<Stale>,
}

/// A proposal's destination that moved.
#[derive(Debug, Serialize, JsonSchema)]
struct Stale {
    conflict: RevisionConflict,
    intervening: TouchedSet,
}

impl From<ProposalReview> for Review {
    fn from(review: ProposalReview) -> Self {
        let ProposalReview {
            proposal: _,
            preview,
            after: _,
            consequences,
            stale,
        } = review;
        let ProposalPreview {
            unresolved,
            violations,
            frontier,
            consequences: _,
            outline: _,
        } = preview;
        Self {
            unresolved,
            violations,
            frontier: Cut::of(frontier),
            consequences,
            stale: stale.map(
                |StaleBase {
                     conflict,
                     intervening,
                 }| Stale {
                    conflict,
                    intervening,
                },
            ),
        }
    }
}

/// `search`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Search {
    text: Title,
    #[serde(default)]
    after: Option<JourneyId>,
}

/// A page of search results.
#[derive(Debug, Serialize, JsonSchema)]
struct SearchOutput {
    journeys: Vec<Found>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<JourneyId>,
}

/// One journey's matches, the first page of them.
#[derive(Debug, Serialize, JsonSchema)]
struct Found {
    journey: JourneyId,
    name: Title,
    /// Where the text was found, the first of them; narrower text finds the rest.
    hits: Hits,
}

/// Where the text was found, grouped by where: a flag for the journey's own name and
/// description, the nodes whose title or description matched, the notes by their key, and the
/// resources with the node they belong to.
#[derive(Debug, Default, PartialEq, Eq, Serialize, JsonSchema)]
struct Hits {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    journey_name: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    journey_description: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    node_title: Vec<NodeKey>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    node_description: Vec<NodeKey>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    annotation: Vec<AttachmentKey>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    resource: Vec<ResourceHit>,
    /// How many places the text was found in all.
    total: u32,
}

/// A resource that matched, with the node it is on.
#[derive(Debug, PartialEq, Eq, Serialize, JsonSchema)]
struct ResourceHit {
    node: NodeKey,
    resource: AttachmentKey,
}

impl Hits {
    /// The first page of `hits`, grouped by where each was found.
    fn of(hits: BTreeSet<SearchHit>) -> Self {
        let Cut { items, total } = Cut::of(hits.into_iter().collect());
        let mut grouped = Self {
            total,
            ..Self::default()
        };
        for hit in items {
            match hit {
                SearchHit::JourneyName => grouped.journey_name = true,
                SearchHit::JourneyDescription => grouped.journey_description = true,
                SearchHit::NodeTitle(node) => grouped.node_title.push(node),
                SearchHit::NodeDescription(node) => grouped.node_description.push(node),
                SearchHit::Annotation(annotation) => grouped.annotation.push(annotation),
                SearchHit::Resource { node, resource } => {
                    grouped.resource.push(ResourceHit { node, resource });
                }
            }
        }
        grouped
    }
}

/// `get_history`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct GetHistory {
    journey: JourneyId,
    #[serde(default)]
    node: Option<NodeKey>,
    #[serde(default)]
    after: Option<u64>,
    /// Also each event's stored changes.
    #[serde(default)]
    deltas: bool,
}

/// A page of history.
#[derive(Debug, Serialize, JsonSchema)]
struct HistoryOutput {
    /// At most `page_item_count_max` events, grouped by patch, in log order.
    patches: Vec<PatchSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    next: Option<u64>,
}

/// One patch: who made it, when, and its events on this page.
#[derive(Debug, Serialize, JsonSchema)]
struct PatchSummary {
    patch_id: PatchId,
    /// Who made it.
    actor: Actor,
    /// When it was committed.
    at: Timestamp,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<Markdown>,
    events: Vec<EventSummary>,
}

/// One event: its type and what it is about; the stored changes only on request.
#[derive(Debug, Serialize, JsonSchema)]
struct EventSummary {
    #[serde(rename = "type")]
    event_type: EventType,
    subject: Subject,
    /// Who made it, when that is not the patch's actor: applying a proposal in a patch with
    /// direct changes is the proposal's author's.
    #[serde(skip_serializing_if = "Option::is_none")]
    actor: Option<Actor>,
    /// Who confirmed it, when a proposal was applied.
    #[serde(skip_serializing_if = "Option::is_none")]
    confirming_user: Option<UserId>,
    /// What it wrote, as after-state; only with `deltas`.
    #[serde(skip_serializing_if = "Option::is_none")]
    delta: Option<Vec<Write>>,
}

impl PatchSummary {
    // PRD: J4, H2.
    /// The patch's facts once (its first event's actor, time and note), each event reduced to
    /// its type and subject, and to its own actor where that differs, and the user who
    /// confirmed it. A patch groups events, so it has at least one.
    fn of(patch: PatchEvents, deltas: bool) -> Self {
        let PatchEvents { patch_id, events } = patch;
        assert!(!events.is_empty(), "a patch in a history has events");
        let (actor, at, note) = (
            events[0].actor.clone(),
            events[0].at,
            events[0].note.clone(),
        );
        let events = events
            .into_iter()
            .map(|event| EventSummary {
                event_type: event.event_type,
                subject: event.subject,
                actor: (event.actor != actor).then_some(event.actor),
                confirming_user: event.confirming_user,
                delta: deltas.then_some(event.delta),
            })
            .collect();
        Self {
            patch_id,
            actor,
            at,
            note,
            events,
        }
    }
}

impl ToolSet {
    async fn list_routes(&self, arguments: ListRoutes) -> Result<RoutesOutput, ToolError> {
        let page = self
            .service
            .routes(arguments.after.as_ref(), PageSize::MAX)
            .await?;
        let routes = page.items.into_iter().map(|summary| RouteRow {
            url: self.url(&WebAddress::Route {
                route: summary.header.id.clone(),
                version: None,
            }),
            header: summary.header,
            revision: summary.revision,
            latest_version: summary.latest_version,
            open_proposals: summary.open_proposals,
        });
        Ok(RoutesOutput {
            routes: routes.collect(),
            next: page.next,
        })
    }

    async fn get_route(&self, call: &Call, arguments: GetRoute) -> Result<RouteOutput, ToolError> {
        let id = &arguments.route;
        let route = self
            .service
            .route(id)
            .await?
            .ok_or_else(|| ToolError::not_found(format_args!("route {id}")))?;
        let number = arguments.version.unwrap_or_else(|| route.latest_version());
        let version = self.service.route_version(id, number).await?;
        let version = version
            .ok_or_else(|| ToolError::not_found(format_args!("version {number} of route {id}")))?;
        let graph = GraphPage::of(&version.graph, number, arguments.cursor);
        let open = self
            .service
            .proposals(
                call,
                ProposalListing::Destination(Domain::Route(id.clone())),
                None,
                PageSize::MAX,
            )
            .await?;
        let url = self.url(&WebAddress::Route {
            route: arguments.route.clone(),
            version: arguments.version,
        });
        let proposals = Cut {
            total: open.count,
            items: open
                .items
                .into_iter()
                .map(|summary| RouteProposal {
                    url: self.url(&WebAddress::Proposal(
                        summary.destination,
                        summary.id.clone(),
                    )),
                    id: summary.id,
                    title: summary.title,
                })
                .collect(),
        };
        let (trial, trial_violations) = match arguments.answers.as_ref() {
            Some(answers) => split_trial(
                self.service
                    .route_trial(call, id, Some(number), answers, arguments.start)
                    .await?,
            ),
            None => (None, Vec::new()),
        };
        Ok(RouteOutput {
            url,
            versions: page(
                route.versions.iter().rev().copied().collect(),
                arguments.versions_cursor,
            ),
            header: route.header,
            revision: route.revision,
            graph,
            proposals,
            trial,
            trial_violations,
        })
    }

    async fn list_identities(
        &self,
        arguments: ListIdentities,
    ) -> Result<IdentitiesOutput, ToolError> {
        let deployment = self.service.deployment().await?;
        let users = self.service.users().await?;
        let wanted = arguments.text.as_deref().map(str::to_lowercase);
        let matches = |identity: &Identity| {
            wanted.as_deref().is_none_or(|text| {
                identity.display().to_lowercase().contains(text)
                    || identity
                        .emails
                        .iter()
                        .any(|email| email.as_str().to_lowercase().contains(text))
            })
        };
        let mut rows: Vec<IdentityRow> = deployment
            .identities
            .values()
            .filter(|identity| matches(identity))
            .filter(|identity| {
                arguments
                    .journey
                    .as_ref()
                    .is_none_or(|journey| identity.nameable_in(Some(journey)))
            })
            .map(|identity| IdentityRow {
                user: users.contains(&identity.key),
                merged: deployment
                    .aliases
                    .iter()
                    .filter(|(_, target)| **target == identity.key)
                    .map(|(alias, _)| alias.clone())
                    .collect(),
                identity: identity.clone(),
            })
            .collect();
        // Users, then other shared people, then kept people; each by name, then key.
        rows.sort_by(|a, b| {
            let rank = |row: &IdentityRow| match (row.user, &row.identity.journey) {
                (true, _) => 0,
                (false, None) => 1,
                (false, Some(_)) => 2,
            };
            rank(a)
                .cmp(&rank(b))
                .then_with(|| {
                    a.identity
                        .display()
                        .to_lowercase()
                        .cmp(&b.identity.display().to_lowercase())
                })
                .then_with(|| a.identity.key.cmp(&b.identity.key))
        });
        Ok(IdentitiesOutput {
            revision: deployment.revision,
            identities: page(rows, arguments.cursor),
        })
    }

    async fn list_journeys(
        &self,
        call: &Call,
        arguments: ListJourneys,
    ) -> Result<JourneysOutput, ToolError> {
        let mut referencing = arguments.referencing;
        if arguments.mine {
            referencing.extend(self.service.caller(call).await?.identities);
        }
        let referencing = (arguments.mine || !referencing.is_empty()).then_some(referencing);
        let query = JourneyQuery {
            statuses: arguments.statuses,
            route: arguments.route,
            version: None,
            referencing,
            owners: (!arguments.owners.is_empty()).then_some(arguments.owners),
            after: arguments.after,
            size: PageSize::MAX,
        };
        let page = self.service.journeys(&query).await?;
        let journeys = page.items.into_iter().map(|summary| JourneyRow {
            url: self.url(&WebAddress::Journey(summary.id.clone())),
            id: summary.id,
            name: summary.name,
            status: summary.status,
            owners: summary.owners,
            lineage: summary.lineage,
            revision: summary.revision,
        });
        Ok(JourneysOutput {
            journeys: journeys.collect(),
            next: page.next,
        })
    }

    async fn export_route(&self, arguments: ExportRoute) -> Result<ExportOutput, ToolError> {
        let route = arguments.route;
        let Some(file) = self.service.export_route(&route, arguments.version).await? else {
            let what = match arguments.version {
                Some(number) => format!("version {number} of route {route}"),
                None => format!("route {route}"),
            };
            return Err(ToolError::not_found(what));
        };
        let file = to_yaml(&file).map_err(|error| ToolError::Failed {
            message: format!("the route file did not serialize: {error}"),
        })?;
        Ok(ExportOutput { route, file })
    }

    async fn list_proposals(
        &self,
        call: &Call,
        arguments: ListProposals,
    ) -> Result<ProposalsOutput, ToolError> {
        let after = arguments.after.map(|after| ProposalCursor {
            created_at: after.created_at,
            id: after.id,
        });
        let size = PageSize::MAX;
        let listing = match (arguments.scope, arguments.destination) {
            (ProposalsScope::Destination, Some(destination)) => {
                ProposalListing::Destination(destination)
            }
            (ProposalsScope::Destination, None) => {
                return Err(ToolError::Arguments {
                    path: "destination".to_owned(),
                    message: "the destination scope needs a destination".to_owned(),
                });
            }
            (ProposalsScope::Waiting, _) => ProposalListing::Waiting,
            (ProposalsScope::NewJourneys, _) => ProposalListing::NewJourneys,
            (ProposalsScope::NewRoutes, _) => ProposalListing::NewRoutes,
        };
        let page = self.service.proposals(call, listing, after, size).await?;
        Ok(ProposalsOutput {
            count: page.count,
            proposals: page
                .items
                .into_iter()
                .map(|summary| ProposalListed {
                    url: self.url(&WebAddress::Proposal(
                        summary.destination.clone(),
                        summary.id.clone(),
                    )),
                    stale: summary.stale,
                    destination_exists: summary.now.exists,
                    id: summary.id,
                    destination: summary.destination,
                    title: summary.title,
                    revision: summary.revision,
                    created_by: summary.created_by,
                    proposing_agent: summary.proposing_agent,
                    created_at: summary.created_at,
                })
                .collect(),
            next: page.next.map(|next| ProposalAfter {
                created_at: next.created_at,
                id: next.id,
            }),
        })
    }

    async fn get_proposal(
        &self,
        call: &Call,
        arguments: GetProposal,
    ) -> Result<ProposalOutput, ToolError> {
        let id = &arguments.proposal;
        let proposal = self
            .service
            .proposal(id)
            .await?
            .ok_or_else(|| ToolError::not_found(format_args!("proposal {id}")))?;
        if arguments.answers.is_some() && !matches!(proposal.destination, Domain::Route(_)) {
            return Err(ToolError::Arguments {
                path: "answers".to_owned(),
                message: "a journey's proposal is tried by drafting the answers into it".to_owned(),
            });
        }
        let url = self.url(&WebAddress::Proposal(
            proposal.destination.clone(),
            proposal.id.clone(),
        ));
        let (proposal, outline, review, trial, trial_violations) =
            if arguments.review || arguments.answers.is_some() {
                let previewed = self
                    .service
                    .preview_proposal(call, &proposal.destination, id)
                    .await?;
                let (trial, trial_violations) = match arguments.answers.as_ref() {
                    Some(answers) => split_trial(
                        self.service
                            .proposal_trial(call, &previewed, answers, arguments.start)
                            .await?,
                    ),
                    None => (None, Vec::new()),
                };
                // What it does once the reviewer's choices are resolved.
                let outline = previewed.preview.outline.clone();
                let proposal = previewed.proposal.clone();
                let review = arguments.review.then(|| Review::from(previewed));
                (proposal, outline, review, trial, trial_violations)
            } else {
                let outline = ProposalOutline::of(proposal.draft.mutations.as_slice());
                (proposal, outline, None, None, Vec::new())
            };
        let Proposal { draft, .. } = &proposal;
        let mutations = arguments
            .mutations
            .then(|| page(draft.mutations.as_slice().to_vec(), arguments.cursor));
        let items = (!draft.items.as_slice().is_empty())
            .then(|| page(draft.items.as_slice().to_vec(), arguments.items_cursor));
        let header = ProposalHeader::of(proposal, outline, url);
        Ok(ProposalOutput {
            proposal: header,
            items,
            mutations,
            review,
            trial,
            trial_violations,
        })
    }

    async fn search(&self, arguments: Search) -> Result<SearchOutput, ToolError> {
        let query = SearchQuery {
            text: arguments.text,
            after: arguments.after,
            size: PageSize::MAX,
        };
        let page = self.service.search(&query).await?;
        let journeys = page.items.into_iter().map(|matches| Found {
            journey: matches.journey,
            name: matches.name,
            hits: Hits::of(matches.hits),
        });
        Ok(SearchOutput {
            journeys: journeys.collect(),
            next: page.next,
        })
    }

    async fn get_history(&self, arguments: GetHistory) -> Result<HistoryOutput, ToolError> {
        let node = arguments.node.as_ref();
        let history = self
            .service
            .history(&arguments.journey, node, arguments.after)
            .await?;
        Ok(HistoryOutput {
            patches: history
                .patches
                .into_iter()
                .map(|patch| PatchSummary::of(patch, arguments.deltas))
                .collect(),
            next: history.next,
        })
    }
}

/// `get_workflow`.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct GetWorkflow {
    /// The workflow.
    name: String,
}

// PRD: I4.
/// `get_workflow`'s arguments: `name` is one of the shipped workflows, each with what it is
/// for, from the workflows themselves.
fn workflow_schema() -> Map<String, Value> {
    let mut listed = schema::<GetWorkflow>();
    let workflows = instructions::workflows();
    let names: Vec<&str> = workflows.iter().map(|workflow| workflow.name).collect();
    let purposes: Vec<String> = workflows
        .iter()
        .map(|workflow| format!("{}: {}", workflow.name, workflow.description))
        .collect();
    let Some(Value::Object(properties)) = listed.get_mut("properties") else {
        unreachable!("an arguments type's schema has properties");
    };
    let name = json!({ "type": "string", "enum": names, "description": purposes.join("\n") });
    properties.insert("name".to_owned(), name);
    listed
}

// PRD: I4.
/// The workflow `name`, as its prompt serves it.
/// The workflow `name`, as its prompt serves it.
fn workflow(GetWorkflow { name }: GetWorkflow) -> Result<Workflow, ToolError> {
    let found = instructions::workflows()
        .into_iter()
        .find(|workflow| workflow.name == name);
    found.ok_or_else(|| ToolError::Arguments {
        path: "name".to_owned(),
        message: format!("no workflow is named {name}"),
    })
}

/// Splits a service trial outcome into the MCP output's `trial` and `trial_violations` fields.
fn split_trial(outcome: Option<RouteTrial>) -> (Option<Trial>, Vec<Violation>) {
    match outcome {
        Some(RouteTrial::Derived {
            start,
            nodes,
            total,
        }) => (
            Some(Trial {
                start,
                nodes: Cut {
                    items: nodes,
                    total,
                },
            }),
            Vec::new(),
        ),
        Some(RouteTrial::Violations(violations)) => (None, violations),
        None => (None, Vec::new()),
    }
}
