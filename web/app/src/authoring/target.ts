// What every structure editor works on: one graph and where its patches go, a route's latest
// version (or the version a proposal leaves) or a journey alike (PRD, Core concepts; A12: the
// canvas and node detail author both).
import type { Deployment, Route, RouteVersion } from "../data/host.ts";
import type { Ready } from "../detail/model.ts";
import { treeOf, type Graph, type Tree } from "./graph.ts";

/** The proposal edits are saved into. */
export interface EditProposal {
  id: string;
  /** What it is called, which the edit band names. */
  title: string;
  /** Its editing revision: what adding to it names (H5). */
  revision: number;
}

/** What an author saw when they started a change (H5): the revision of the graph's domain and, when the change is added to a proposal, the proposal's. A form keeps it from the start, so a change another editor made meanwhile is a conflict, never silently written over. */
export interface Basis {
  revision: number;
  proposal?: number;
  deployment?: number;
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
  /** The revision of the derived journey held for local previews (the after-journey's revision under a proposal, else `revision`). */
  previewRevision?: number;
  /** The derive worker slot holding the journey document for local previews (a proposal's slot, or the journey id). */
  slot?: string;
  /** The deployment revision a patch writing an identity reference names (E6). */
  deploymentRevision: number;
  deployment: Deployment;
  /** The deployment's today. */
  today: string;
  /** A route as read, which its local applies start from. */
  route: Route | undefined;
  /** The route's latest version as a local apply reads it: the graph shown, as the proposal leaves it when there is one. */
  versions: RouteVersion[];
  /** The proposal edits are added to; none for a live journey, or for a route before its first edit starts one. */
  proposal: EditProposal | undefined;
}

/** A journey's graph being authored: the only graph a route is inserted into. */
export type JourneyAuthored = Authored & { target: { journey: string } };

/** A journey, or the journey a proposal of it leaves, as authoring sees it. */
export function journeyAuthored(ready: Ready, proposal?: EditProposal & { baseRevision?: number }): JourneyAuthored {
  const graph = ready.journey.graph;
  return {
    target: { journey: ready.journey.header.id },
    graph,
    tree: treeOf(graph),
    revision: proposal?.baseRevision ?? ready.journey.revision,
    previewRevision: ready.journey.revision,
    slot: ready.key.journey,
    deploymentRevision: ready.key.deployment_revision,
    deployment: ready.inputs.deployment,
    today: ready.key.today,
    route: undefined,
    versions: [],
    proposal: proposal === undefined ? undefined : { id: proposal.id, title: proposal.title, revision: proposal.revision },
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

/** A name for what a form's input belongs to, for draft keys, write keys and test ids: the proposal edits are added to (one proposal's unsent input never reaches another's or its destination), the journey, or the route before its first edit starts a proposal. */
export function domainOf(authored: Pick<Authored, "target" | "proposal">): string {
  if (authored.proposal !== undefined) {
    return `proposal:${authored.proposal.id}`;
  }
  return "journey" in authored.target ? `journey:${authored.target.journey}` : `route:${authored.target.route}`;
}

/** Whether the graph is a journey's. */
export function isJourney(authored: Pick<Authored, "target">): boolean {
  return "journey" in authored.target;
}

/** A role or kind as people read it: its title, or its id. */
export function named(item: { id: string; title?: string | null }): string {
  return item.title ?? item.id;
}
