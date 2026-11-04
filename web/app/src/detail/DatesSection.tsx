// C8, F7: a node's dates, each told apart as pin, actual, or derived, each with the chain that
// produced it (conditional links labeled) and the pins and rules to edit to change it; slack;
// a shortfall with its chain and the moves that resolve it (F5, F6). Everything comes from
// the local derive. What editing a pin looks like is the caller's (`pinEditor`), since it
// routes through a feeding decision when there is one (E3).
import type { ReactNode } from "react";

import { dateLinkId } from "../canvas/pointed.tsx";
import { dateLinkRowWords } from "../canvas/dates.ts";
import { dateWords, daysWords, originWord } from "../status/when.ts";
import { ChainView } from "./ChainView.tsx";
import { parseInstant, type Bound } from "./explain.ts";
import { estimateFeeder, nodeOf, titleOf, type Mutation, type NodeDetail, type Ready } from "./model.ts";
import { LinkedDateRow, NodeLink, Section } from "./parts.tsx";
import { ShortfallView } from "./ShortfallView.tsx";
import { Words } from "../ui/Words.tsx";

/** F7: where a bound comes from. */
export type BoundOrigin = "pin" | "actual" | "derived";

/**
 * F7: a bound is a pin or an actual when nothing lies between it and a date fixed on the
 * node itself; otherwise it is derived through its chain (from a pin, an actual, an answer,
 * or today elsewhere).
 */
export function boundOrigin(bound: Bound, node: string): BoundOrigin {
  const [fixed] = bound.chain.fixed ?? [];
  if (fixed === undefined || bound.chain.constraints.length > 0) {
    return "derived";
  }
  const instant = parseInstant(fixed.instant);
  if (!("node" in instant) || instant.node !== node) {
    return "derived";
  }
  return fixed.fixed_by === "actual" ? "actual" : fixed.fixed_by === "today" ? "derived" : "pin";
}

/** A bound's date and where it comes from. */
function BoundFact({ view, node, bound }: { view: Ready; node: string; bound: Bound }) {
  return (
    <>
      <strong><Words text={dateWords(bound.date, view.derived.today)} /></strong> <span className="muted small">{originWord(boundOrigin(bound, node))}</span>
    </>
  );
}

/** A bound's chain under its label, as the one disclosure holds it; the date is said with it unless the page says it above (`said`). */
function BoundWhy({ view, node, label, bound, said = false }: { view: Ready; node: string; label: string; bound: Bound | null | undefined; said?: boolean }) {
  if (bound == null) {
    return said ? null : (
      <div className="date-row" data-testid="date-why" data-label={label} data-origin="none">
        <span className="date-label">{label}</span> <span className="muted small">no date reaches it</span>
      </div>
    );
  }
  return (
    <div className="date-row" data-testid="date-why" data-label={label} data-origin={boundOrigin(bound, node)}>
      <span className="date-label">{label}</span> {said ? null : <BoundFact view={view} node={node} bound={bound} />}
      <ChainView view={view} chain={bound.chain} />
    </div>
  );
}

/**
 * A9, E3: how long the node's own work takes, and where that number comes from: a decision's answer
 * while it is in effect, the node's own estimate otherwise (said with the decision that will replace it).
 */
function Estimate({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const { estimate } = detail.derived.dates;
  const feeder = estimate?.fed_by ?? estimateFeeder(view, detail.node.key)?.key;
  if (estimate == null && feeder === undefined) {
    return null;
  }
  const link = feeder === undefined ? null : <NodeLink view={view} node={feeder} />;
  return (
    <div className="date-row" data-testid="estimate" data-fed={estimate?.fed_by ?? undefined}>
      {estimate == null ? <>No estimate unless {link} sets one</> : <>Takes <strong>{daysWords(estimate.days)}</strong>{estimate.fed_by == null ? (link === null ? null : <>{" "}unless {link} sets it</>) : <>, from {link}</>}</>}
    </div>
  );
}

function Actuals({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const { started_on: started, finished_on: finished } = detail.record;
  if (started == null && finished == null) {
    return null;
  }
  return (
    <div className="row" data-testid="actuals">
      {started == null ? null : <span>Started <strong><Words text={dateWords(started, view.derived.today)} /></strong></span>}
      {finished == null ? null : <span>Finished <strong><Words text={dateWords(finished, view.derived.today)} /></strong></span>}
    </div>
  );
}

/**
 * C1, C8: the node's date relationships in both directions (its due-by and not-before rules, and
 * a decision that sets a milestone's date), each
 * as the sentence the canvas says on hover, with the other node as a link. These are the date lines
 * the canvas draws for the node while this section is open, read and followed here with the keyboard
 * or by touch; pointing at a row draws its lines in ink.
 */
function LinkedDates({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const key = detail.node.key;
  const { links = [] } = detail.derived.dates;
  if (links.length === 0) {
    return null;
  }
  const words = (link: (typeof links)[number], other: string) => dateLinkRowWords(link, other, titleOf(view, link.node), titleOf(view, link.source), { decision: nodeOf(view, link.node)?.kind === "decision" });
  return (
    <div className="stack" data-testid="linked-dates">
      <span className="muted small">Linked dates</span>
      <ul className="stack linked-dates">
        {links.map((link) => {
          const other = link.node === key ? link.source : link.node;
          return <LinkedDateRow key={dateLinkId(link)} relationship={dateLinkId(link)} link={other} node={<NodeLink view={view} node={other} />} words={words(link, other)} />;
        })}
      </ul>
    </div>
  );
}

export function DatesSection({
  view,
  detail,
  pinEditor,
  onMove,
  open = true,
  fold,
}: {
  view: Ready;
  detail: NodeDetail;
  pinEditor?: ReactNode;
  onMove?: ((move: Mutation) => void) | undefined;
  /** Whether it starts open, and the key the viewer's choice is remembered under (folds.ts). */
  open?: boolean;
  fold?: string;
}) {
  const { dates } = detail.derived;
  const key = detail.node.key;
  return (
    <Section title="Dates" summary={dates.links === undefined || dates.links.length === 0 ? undefined : `${String(dates.links.length)} linked`} open={open} {...(fold === undefined ? {} : { fold })} testId="dates">
      {dates.due == null ? (
        <div className="date-row" data-testid="date" data-label="Due" data-origin="none">
          <span className="date-label">Due</span> <span className="muted small">no date reaches it</span>
        </div>
      ) : (
        <div className="date-row" data-testid="date" data-label="Due" data-origin={boundOrigin(dates.due, key)}>
          <span className="date-label">Due</span> <BoundFact view={view} node={key} bound={dates.due} />
        </div>
      )}
      <Estimate view={view} detail={detail} />
      <Actuals view={view} detail={detail} />
      <LinkedDates view={view} detail={detail} />
      <details className="date-more" data-testid="more-dates">
        <summary className="muted small">How these dates are worked out</summary>
        <div className="stack">
          <BoundWhy view={view} node={key} label="Due" bound={dates.due} said />
          <BoundWhy view={view} node={key} label="Earliest start" bound={dates.earliest_start} />
          <BoundWhy view={view} node={key} label="Latest start" bound={dates.latest_start} />
          {dates.effective_date == null ? null : (
            <span data-testid="effective-date">
              <span className="date-label">Effective date</span> <strong><Words text={dateWords(dates.effective_date.date, view.derived.today)} /></strong>{" "}
              <span className="muted small">{originWord(dates.effective_date.origin)}</span>
            </span>
          )}
          <span data-testid="slack">
            <span className="date-label">Slack</span> {dates.slack_days == null ? "no deadline" : `${String(dates.slack_days)} days`}
          </span>
        </div>
      </details>
      {dates.shortfall == null ? null : <ShortfallView view={view} short={dates.shortfall} onMove={onMove} />}
      {pinEditor}
    </Section>
  );
}
