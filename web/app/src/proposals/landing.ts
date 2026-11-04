// C14, C16, I6: where applying or discarding a proposal leaves the person: on what is now true.
// `landingOf` is the one place an outcome's address is worked out; `useLand` takes the person
// there and says what happened in the toast.
import { sameDomain } from "@cairn/client";
import { useNavigate } from "react-router";

import { pathTo, proposalAddress, proposalPageAt } from "../address.ts";
import { useSession } from "../data/react.ts";
import { currentLocation } from "../data/session.ts";
import { indexPath, journeyPath, layerEntry, screenOf } from "../journeys/address.ts";
import { dateWords, localWall } from "../status/when.ts";
import { walkthroughPath } from "../journeys/view.ts";
import { ROUTES_INDEX_PATH, routeLayerExit, routePath, routeScreenOf } from "../routes/address.ts";
import type { Layer } from "./layer.ts";

/** How a proposal ended. */
export type Outcome = "applied" | "discarded";

/** The deployment's page, where its proposals land. */
const IDENTITIES_PATH = pathTo("identities");

/** What `landingOf` reads of the layer: the destination, whether the proposal creates it, the view and node the page is at, and the graphs before and after. */
type Landing = Pick<Layer, "destination" | "kind" | "id" | "creates" | "search" | "selected" | "model" | "before" | "beforeShown">;

/** Whether the node the address names is in the destination the person lands on: after an apply the graph the proposal leaves, else the one that is there. */
function holdsNode(layer: Landing, outcome: Outcome, node: string): boolean {
  const { model } = layer;
  const graph = model === undefined ? (layer.before?.journey.graph ?? layer.beforeShown?.graph) : outcome === "applied" ? (model.after ?? model.before) : model.before;
  return (graph?.nodes ?? []).some((each) => each.key === node);
}

/**
 * C14, C16, I6: the address `outcome` leaves the person at. A destination that exists is shown as
 * it now is, in the view the proposal was reviewed in and with its node kept while it is still
 * there; one the proposal creates is shown once applied (a route in the view it was reviewed in,
 * a journey on its decision walkthrough, where a journey made by hand opens), and its index when
 * the proposal is discarded; the deployment's proposals land on the identities.
 */
export function landingOf(layer: Landing, outcome: Outcome): string {
  const { destination, selected, search } = layer;
  if (destination === "deployment") {
    return IDENTITIES_PATH;
  }
  const kept = selected !== undefined && holdsNode(layer, outcome, selected) ? selected : undefined;
  if ("journey" in destination) {
    const { journey } = destination;
    if (layer.creates) {
      return outcome === "applied" ? walkthroughPath(journey) : indexPath();
    }
    // The view the layer drew (the Graph when the address names none), written out, so leaving the layer does not fall back to the journey's own front page.
    return journeyPath({ journey, node: kept }, screenOf({ journey, proposal: layer.id }, new URLSearchParams(search)), search);
  }
  const { route } = destination;
  if (layer.creates && outcome === "discarded") {
    return ROUTES_INDEX_PATH;
  }
  return routeLayerExit(route, search, kept);
}

/** `search` without edit mode, which belongs to the proposal while it is open. */
function withoutEdit(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("edit");
  return params.toString();
}
/** The proposal's own address, which stays open for links, in the view the person was in. */
function closedAddress(layer: Layer, proposal: string): string {
  const { destination, search } = layer;
  if (destination === "deployment") {
    return proposalAddress(destination, proposal);
  }
  return "journey" in destination ? layerEntry({ journey: destination.journey }, search, proposal) : routePath(destination.route, { screen: routeScreenOf(new URLSearchParams(search)), proposal }, withoutEdit(search));
}

/** The words for who closed a proposal and when: `"Title" was applied by Ana on Oct 31.` (the day on the viewer's clock), or just `"Title" was applied.` where nothing records who and when (its events were deleted with their journey or route). */
export function closedWords(outcome: Outcome, title: string, closed: { by: string; at: string } | null | undefined, who: (user: string) => string, today: string, zone?: string): string {
  const said = `"${title}" was ${outcome}`;
  return closed == null ? `${said}.` : `${said} by ${who(closed.by)} on ${dateWords(localWall(closed.at, zone)?.day ?? closed.at.slice(0, 10), today)}.`;
}

/** The toast's words for `outcome` of the proposal called `title`. */
export function landedWords(outcome: Outcome, title: string): string {
  return `${outcome === "applied" ? "Applied" : "Discarded"} "${title}".`;
}

/**
 * C14: the layer as the address names it now, and where `outcome` leaves the person from there, or
 * nothing where they have gone to another page or proposal since pressing (a write that commits
 * later, after a Retry from the sync chip, must not move someone who has moved on).
 */
export function landingNow(layer: Layer, at: { pathname: string; search: string } | undefined, outcome: Outcome): { now: Layer; to: string } | undefined {
  const proposal = layer.review?.proposal;
  const page = at === undefined ? undefined : proposalPageAt(at.pathname);
  if (at === undefined || proposal === undefined || page?.proposal !== proposal.id || !sameDomain(page.destination, layer.destination)) {
    return undefined;
  }
  const now: Layer = { ...layer, search: at.search, selected: page.node };
  return { now, to: landingOf(now, outcome) };
}

/** How many animation frames the landing waits for the result's heading to be drawn: a page that is still loading after that is left to the person. */
const FOCUS_FRAMES_MAX = 120;

/** Moves the focus to the result's heading once the page draws it (the control the person pressed is gone), so the keyboard and a screen reader continue from the result. */
function focusResult(frames = FOCUS_FRAMES_MAX): void {
  window.requestAnimationFrame(() => {
    const heading = document.querySelector<HTMLElement>("main h1");
    if (heading === null) {
      if (frames > 0) {
        focusResult(frames - 1);
      }
      return;
    }
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
}

/**
 * C14: says what happened and takes the person to the result of `outcome`, replacing the
 * proposal's address in history (the page they leave is the review, which is over). The toast is
 * said wherever the person is, since the write did commit; only the move is guarded. An apply's
 * toast links to the proposal at its own address, which stays open for links.
 */
export function useLand(layer: Layer | undefined): (outcome: Outcome) => void {
  const navigate = useNavigate();
  const { toasts } = useSession();
  return (outcome) => {
    const proposal = layer?.review?.proposal;
    if (layer === undefined || proposal === undefined) {
      return;
    }
    const landed = landingNow(layer, currentLocation(), outcome);
    if (landed !== undefined) {
      void navigate(landed.to, { replace: true });
      focusResult();
    }
    const link = outcome === "applied" ? { link: { label: "Open the proposal", to: closedAddress(landed?.now ?? layer, proposal.id) } } : {};
    toasts.send({ type: "show", text: landedWords(outcome, proposal.draft.title), tone: "confirm", ...link });
  };
}

/** The label of the band's button on a proposal that is over: where it leads is `landingOf`'s. */
export function overWords(layer: Pick<Layer, "kind" | "creates" | "mode">): string {
  if (layer.kind === "deployment") {
    return "Close";
  }
  const noun = layer.kind === "route" ? "route" : "journey";
  return layer.creates && layer.mode === "discarded" ? `All ${noun}s` : `Open the ${noun}`;
}
