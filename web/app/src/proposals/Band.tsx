// C14: the band, the one line the proposal layer adds under a destination's header: what is
// being reviewed, Apply, and Close. It is the one place a phone shows that the page is not the
// destination as it is. Apply is one click when nothing holds it; while something does it is
// `aria-disabled`, its title says what, and pressing it brings the rail forward and focuses the
// rail's "Apply waits for" line (or the out-of-date panel), so the reason is one tap away where a title cannot be read.
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { graphPath, graphViewFrom } from "../canvas/settings.ts";
import { editAddress, useRouteEdit } from "../routes/edit.ts";
import { focusForm, openMenu } from "../ui/reveal.ts";
import type { UnsavedForm } from "../authoring/unsaved.ts";

import { useFrameActions, useFrameState } from "../shell/frame.tsx";
import { Button } from "../ui/kit.tsx";
import { useLayer, type Layer } from "./layer.ts";
import { useToday, useUserWords } from "../data/react.ts";
import { closedWords, landingOf, overWords, useLand } from "./landing.ts";
import { layerHolds } from "./Rail.tsx";
import "./proposals.css";
import { Tip } from "../ui/Tip.tsx";

/** Brings the rail's hold line (or, where the proposal being out of date is the only hold, the out-of-date panel that says the refresh) into view and focuses it, after the column has had a moment to appear; `absent` is told when there is none (a node's form has the rail's place). */
function showHolds(absent: () => void): void {
  window.requestAnimationFrame(() => {
    const line = document.querySelector<HTMLElement>('[data-testid="apply-waits"], [data-testid="stale"]');
    if (line === null) {
      absent();
      return;
    }
    line.scrollIntoView({ block: "nearest" });
    line.focus();
  });
}

/** The page's heading when there is no destination to draw it from: the proposal's title, for a screen reader (the band says the rest). */
export function ProposalHeading() {
  const title = useLayer()?.review?.proposal.draft.title;
  return title === undefined ? null : <h1 className="visually-hidden">{title}</h1>;
}

/** The band of a proposal that is over: the page draws the destination as it now is, and the button leads to the result. */
function OverBand({ layer, title }: { layer: Layer; title: string }) {
  const who = useUserWords();
  const today = useToday();
  const outcome = layer.mode === "applied" ? "applied" : "discarded";
  const words = closedWords(outcome, title, layer.review?.proposal.closed, who, today);
  return (
    <div className="layer-band" role="status" data-testid="layer-band" data-mode={layer.mode}>
      <span className="layer-band-text layer-band-wrap">{words}</span>
      <Link className="button" to={landingOf(layer, outcome)} data-testid="close-layer">
        {overWords(layer)}
      </Link>
    </div>
  );
}

/** What Apply reads: a route's edit publishes a version, so it says which (none is named for the route it creates). */
function applyWords(layer: Layer): string {
  const after = layer.review?.after;
  if (layer.kind !== "route" || (after != null && after.destination !== "route")) {
    return "Apply";
  }
  if (layer.creates) {
    return "Publish";
  }
  const was = layer.beforeShown?.of;
  // A proposal held by a violation has no version after: it would publish the one that follows the version it sits on.
  const version = after?.destination === "route" ? after.latest?.version : undefined;
  if (version === undefined) {
    return was === undefined ? "Apply" : `Publish version ${String(was + 1)}`;
  }
  return version > (was ?? 0) ? `Publish version ${String(version)}` : "Apply";
}

/** Edit beside Apply while a route proposal is open, non-stale, and not being edited: Done in the edit band takes edit mode off. */
function EditRouteProposal({ route, node }: { route: string; node: string | undefined }) {
  const edit = useRouteEdit(route, false, node);
  return !edit.offered || edit.on ? null : (
    <Link className="button" to={edit.to} data-testid="edit-proposal">
      {edit.label}
    </Link>
  );
}

/** Edit beside Apply while a journey proposal is open, non-stale, and has a graph to edit: Done in the edit band takes edit mode off. */
function EditJourneyProposal({ journey, layer }: { journey: string; layer: Layer }) {
  const { search } = useLocation();
  const review = layer.review;
  const view = graphViewFrom(new URLSearchParams(search));
  const offered = layer.mode === "reviewing" && review?.proposal.status === "open" && review.stale == null && layer.drawnAs !== "nothing";
  if (!offered || view.edit) {
    return null;
  }
  return (
    <Link className="button" to={graphPath(journey, { ...view, edit: true }, { node: layer.selected, proposal: layer.id }, search)} data-testid="edit-proposal">
      Edit
    </Link>
  );
}

/** How a held Apply/Publish points at an unfinished form of the proposal editor: edit mode and the node's panel (on the inspector's tab) come up, or its popover opens, and its field takes the focus. */
function useShowUnsent(layer: Layer) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const frame = useFrameActions();
  const showing = useFrameState()?.inspectorShowing ?? true;
  return (form: UnsavedForm) => {
    const route = layer.destination !== "deployment" && "route" in layer.destination ? layer.destination.route : undefined;
    const journey = layer.destination !== "deployment" && "journey" in layer.destination ? layer.destination.journey : undefined;
    const node = form.node ?? layer.selected;
    const editing = new URLSearchParams(search).get("edit") === "on";
    // A sheet at its peek shows no pane: showing it brings it up before the field can take the focus.
    if (form.node !== undefined && !showing) {
      frame?.show("inspector");
    }
    if (route !== undefined && (!editing || (form.node !== undefined && form.node !== layer.selected))) {
      void navigate(editAddress(route, search, true, node, layer.id));
    } else if (journey !== undefined && (!editing || (form.node !== undefined && form.node !== layer.selected))) {
      const view = graphViewFrom(new URLSearchParams(search));
      void navigate(graphPath(journey, { ...view, edit: true }, { node, proposal: layer.id }, search));
    }
    if (form.menu !== undefined) {
      window.requestAnimationFrame(() => { openMenu(form.menu ?? ""); });
    }
    focusForm(form.field);
  };
}

/** Apply, or Publish for a route: one click when nothing holds it; while something does it is `aria-disabled`, says what, and brings the rail forward. Nothing where the proposal is not under review. */
export function ApplyButton({ layer }: { layer: Layer }) {
  const frame = useFrameActions();
  const land = useLand(layer);
  const show = useShowUnsent(layer);
  // Where the rail is not on screen to say what Publish waits for, the band says it beside the button.
  const [said, setSaid] = useState(false);
  const proposal = layer.review?.proposal;
  const reviewing = layer.reviewing;
  if (layer.mode !== "reviewing" || reviewing === undefined || proposal === undefined) {
    return null;
  }
  const held = proposal.status !== "open" || reviewing.blockers.length > 0 || reviewing.write.disabled;
  const holds = layerHolds(layer, reviewing);
  return (
    <>
      <Button
        primary
        aria-disabled={held ? "true" : undefined}
        tip={holds}
        data-testid="apply-proposal"
        data-blockers={reviewing.blockers.join(" ")}
        onClick={() => {
          const unsent = reviewing.unsent[0];
          // Input typed and not saved is found where it was typed: its form, with the focus in it.
          if (unsent !== undefined) {
            show(unsent);
            setSaid(true);
            return;
          }
          if (reviewing.blockers.length > 0) {
            frame?.show("inspector");
            showHolds(() => { setSaid(true); });
            return;
          }
          if (!held) {
            reviewing.apply(land);
          }
        }}
      >
        {applyWords(layer)}
      </Button>
      {said && holds !== undefined && reviewing.blockers.length > 0 ? (
        <span className="muted small" role="status" data-testid="apply-waits-here">
          {holds}
        </span>
      ) : null}
    </>
  );
}

export function Band() {
  const layer = useLayer();
  if (layer === undefined) {
    return null;
  }
  const proposal = layer.review?.proposal;
  const title = proposal?.draft.title;
  const close = (
    <Link className="button" to={landingOf(layer, "discarded")} data-testid="close-layer">
      Close
    </Link>
  );
  if (layer.mode === "missing" || proposal === undefined) {
    return (
      <div className="layer-band" role="status" data-testid="layer-band" data-mode="missing">
        <span className="layer-band-text layer-band-wrap">There is no such proposal here.</span>
        <Link to={layer.proposals} data-testid="open-proposals">
          Open proposals
        </Link>
        {close}
      </div>
    );
  }
  if (layer.mode !== "reviewing" || layer.reviewing === undefined) {
    return <OverBand layer={layer} title={title ?? ""} />;
  }
  const creates = layer.creates ? `, which creates this ${layer.kind === "route" ? "route" : "journey"}` : "";
  return (
    <div className="layer-band" data-testid="layer-band" data-mode="reviewing" data-revision={proposal.revision}>
      <Tip tip={`Reviewing "${title ?? ""}"${creates}`} kind="cut" tap>
        <span className="layer-band-text">
          Reviewing &quot;{title}&quot;{creates}
        </span>
      </Tip>
      <ApplyButton layer={layer} />
      {layer.kind === "route" && layer.destination !== "deployment" && "route" in layer.destination ? <EditRouteProposal route={layer.destination.route} node={layer.selected} /> : null}
      {layer.kind === "journey" && layer.destination !== "deployment" && "journey" in layer.destination ? <EditJourneyProposal journey={layer.destination.journey} layer={layer} /> : null}
      {close}
    </div>
  );
}
