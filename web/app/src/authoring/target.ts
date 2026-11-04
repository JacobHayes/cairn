// What every structure editor works on: one graph and where its patches go, a route's latest
// version (or the version a proposal leaves) or a journey alike (PRD, Core concepts; A12: the
// canvas and node detail author both).
import type { Deployment, Route, RouteVersion } from "../data/host.ts";
import type { Ready } from "../detail/model.ts";
import { treeOf, type Graph, type Tree } from "./graph.ts";

/** The proposal a route's edits collect in. */
export interface EditProposal {
  id: string;
  /** What it is called, which the edit band names. */
  title: string;
  /** Its editing revision: what adding to it names (H5). */
  revision: number;
}

/** What an author saw when they started a change (H5): the revision of the graph's domain and, when the change is added to a route's proposal, the proposal's. A form keeps it from the start, so a change another editor made meanwhile is a conflict, never silently written over. */
export interface Basis {
  revision: number;
  proposal?: number;
}

/** The basis a change started now is drafted against. */
export function basisOf(authored: Pick<Authored, "revision" | "proposal">): Basis {
  return authored.proposal === undefined ? { revision: authored.revision } : { revision: authored.revision, proposal: authored.proposal.revision };
}

/** Whether two bases are the same moment. */
export function sameBasis(left: Basis, right: Basis): boolean {
  return left.revision === right.revision && left.proposal === right.proposal;
}

/** A graph being authored and where its patches go. */
export interface Authored {
  /** The patch target: the journey, or the route whose latest version this graph is (or leaves). */
  target: { journey: string } | { route: string };
  graph: Graph;
  tree: Tree;
  /** The target's revision this graph is at: what an edit is drafted against (H5). */
  revision: number;
  /** The deployment revision a patch writing an identity reference names (E6). */
  deploymentRevision: number;
  deployment: Deployment;
  /** The deployment's today. */
  today: string;
  /** A route as read, which its local applies start from. */
  route: Route | undefined;
  /** The route's latest version as a local apply reads it: the graph shown, as the proposal leaves it when there is one. */
  versions: RouteVersion[];
  /** The proposal a route's edits are added to; none before the first edit, which starts one. */
  proposal: EditProposal | undefined;
}

/** A journey's graph being authored: the only graph a route is inserted into. */
export type JourneyAuthored = Authored & { target: { journey: string } };

/** A journey as authoring sees it. */
export function journeyAuthored(ready: Ready): JourneyAuthored {
  const graph = ready.journey.graph;
  return {
    target: { journey: ready.journey.header.id },
    graph,
    tree: treeOf(graph),
    revision: ready.journey.revision,
    deploymentRevision: ready.key.deployment_revision,
    deployment: ready.inputs.deployment,
    today: ready.key.today,
    route: undefined,
    versions: [],
    proposal: undefined,
  };
}

/** A route's latest version, or the version a proposal of it leaves, as authoring sees it. */
export function routeAuthored(route: Route, graph: Graph, version: number, deployment: Deployment, today: string, proposal: EditProposal | undefined): Authored {
  return {
    target: { route: route.header.id },
    graph,
    tree: treeOf(graph),
    revision: route.revision,
    deploymentRevision: deployment.revision,
    deployment,
    today,
    route,
    versions: [{ route: route.header.id, version, published_at: `${today}T00:00:00Z`, graph }],
    proposal,
  };
}

/** A name for what a form's input belongs to, for draft keys, write keys and test ids: the journey, the proposal a route's edits are added to (one proposal's unsent input never reaches another's), or the route before its first edit starts a proposal. */
export function domainOf(authored: Pick<Authored, "target" | "proposal">): string {
  if ("journey" in authored.target) {
    return `journey:${authored.target.journey}`;
  }
  return authored.proposal === undefined ? `route:${authored.target.route}` : `proposal:${authored.proposal.id}`;
}

/** Whether the graph is a journey's. */
export function isJourney(authored: Pick<Authored, "target">): boolean {
  return "journey" in authored.target;
}

/** A role or kind as people read it: its title, or its id. */
export function named(item: { id: string; title?: string | null }): string {
  return item.title ?? item.id;
}
