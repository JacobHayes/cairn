// C14: the band, the one line the proposal layer adds under a destination's header: what is
// being reviewed, Apply, and Close. It is the one place a phone shows that the page is not the
// destination as it is. Apply is one click when nothing holds it; while something does it is
// `aria-disabled`, its title says what, and pressing it brings the rail forward and focuses the
// rail's "Apply waits for" line (or the out-of-date panel), so the reason is one tap away where a title cannot be read.
import { Link } from "react-router";

import { useFrameActions } from "../shell/frame.tsx";
import { Button } from "../ui/kit.tsx";
import { useLayer, type Layer } from "./layer.ts";
import { useToday, useUserWords } from "../data/react.ts";
import { closedWords, landingOf, overWords, useLand } from "./landing.ts";
import { holdsWords } from "./Rail.tsx";
import "./proposals.css";
import { Tip } from "../ui/Tip.tsx";

/** Brings the rail's hold line (or, where the proposal being out of date is the only hold, the out-of-date panel that says the refresh) into view and focuses it, after the column has had a moment to appear. */
function showHolds(): void {
  window.requestAnimationFrame(() => {
    const line = document.querySelector<HTMLElement>('[data-testid="apply-waits"], [data-testid="stale"]');
    line?.scrollIntoView({ block: "nearest" });
    line?.focus();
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

export function Band() {
  const layer = useLayer();
  const frame = useFrameActions();
  const land = useLand(layer);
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
  const reviewing = layer.reviewing;
  const held = proposal.status !== "open" || reviewing.blockers.length > 0 || reviewing.write.disabled;
  const holds = holdsWords(reviewing.blockers, reviewing.invalid);
  const creates = layer.creates ? `, which creates this ${layer.kind === "route" ? "route" : "journey"}` : "";
  return (
    <div className="layer-band" data-testid="layer-band" data-mode="reviewing" data-revision={proposal.revision}>
      <Tip tip={`Reviewing "${title ?? ""}"${creates}`} kind="cut" tap>
        <span className="layer-band-text">
          Reviewing &quot;{title}&quot;{creates}
        </span>
      </Tip>
      <Button
        primary
        aria-disabled={held ? "true" : undefined}
        tip={holds}
        data-testid="apply-proposal"
        data-blockers={reviewing.blockers.join(" ")}
        onClick={() => {
          if (reviewing.blockers.length > 0) {
            frame?.show("inspector");
            showHolds();
            return;
          }
          if (!held) {
            reviewing.apply(land);
          }
        }}
      >
        Apply
      </Button>
      {close}
    </div>
  );
}
