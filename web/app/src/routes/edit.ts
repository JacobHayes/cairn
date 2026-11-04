// Whether a route's page offers edit mode, and where Edit goes: the one place that says, read by the header's primary and `⋯`,
// the proposal's band, the page's frames and its `e` key. A route's version is edited only at its latest, over which the
// first change starts the viewer's own proposal; a proposal is edited while it is open and current (a stale one is refreshed first).
import { useLocation, useParams } from "react-router";

import { valueOf } from "../data/keyed-read.ts";
import { useCaller, useLive } from "../data/react.ts";
import type { Screen } from "../journeys/address.ts";
import { useLayer } from "../proposals/layer.ts";
import { listKey, proposalsUnder } from "../proposals/read.ts";
import { useWritable } from "../screens/writable.ts";
import { routePath, routeScreenOf } from "./address.ts";

/** The view the address names: the Graph for a line, whatever `view=` says. */
export function useRouteScreen(): Screen {
  const { search } = useLocation();
  const edge = useParams()["edge"];
  return edge === undefined ? routeScreenOf(new URLSearchParams(search)) : "graph";
}

/** The address with edit mode on or off, on the Graph, which is where the structure is edited. */
export function editAddress(route: string, search: string, on: boolean, node: string | undefined, proposal?: string): string {
  const params = new URLSearchParams(search);
  if (on) {
    params.set("edit", "on");
  } else {
    params.delete("edit");
  }
  return routePath(route, { screen: "graph", node, proposal }, params.toString());
}

/** The viewer's own open proposal on the route that no agent drafted, to continue editing; the newest when there are several. */
function useOwnProposal(route: string): string | undefined {
  const { caller } = useCaller();
  const found = valueOf(useLive(listKey({ route }), proposalsUnder({ route })).view);
  return found?.items.find((item) => item.created_by === caller?.user && item.proposing_agent == null)?.id;
}

/** What edit mode is on a route's page. */
export interface RouteEdit {
  /** Edit (or Done) is offered here. */
  offered: boolean;
  /** Edit mode is on: the address asks for it on the Graph and it is offered. */
  on: boolean;
  /** Where the control goes: into edit mode, or out of it. */
  to: string;
  label: "Edit" | "Continue editing" | "Done editing";
}

/**
 * What edit mode is on route `route`'s page, with `node` open. `atLatest` is whether the version shown is the route's latest;
 * under a proposal's layer the layer decides instead (a version is never edited under one).
 */
export function useRouteEdit(route: string, atLatest: boolean, node: string | undefined): RouteEdit {
  const { search } = useLocation();
  const layer = useLayer();
  const writable = useWritable();
  const own = useOwnProposal(route);
  const screen = useRouteScreen();
  const editing = new URLSearchParams(search).get("edit") === "on";
  const proposal = layer?.review;
  const offered = layer === undefined ? writable && atLatest : layer.mode === "reviewing" && proposal?.proposal.status === "open" && proposal.stale == null;
  const on = offered && editing && screen === "graph";
  if (on) {
    return { offered, on, to: editAddress(route, search, false, node, layer?.id), label: "Done editing" };
  }
  if (layer !== undefined) {
    return { offered, on, to: editAddress(route, search, true, node, layer.id), label: "Edit" };
  }
  return own === undefined ? { offered, on, to: editAddress(route, search, true, node), label: "Edit" } : { offered, on, to: editAddress(route, search, true, undefined, own), label: "Continue editing" };
}
