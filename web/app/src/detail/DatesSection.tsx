// C8, F7: Fold 7 (Dates) — date rules (`due_by`, `not_before`) in words, milestone date flags
// (`auto_done`, `final`), and linked dates (`LinkedDates`). When live, adds derived due date,
// actuals, how dates are worked out (earliest/latest start, effective date, slack), shortfalls,
// and the pin editor. Estimate lives in the Effort fold (`WhyRank.tsx`).
import type { ReactNode } from "react";

import { ruleWords } from "../authoring/dates.ts";
import { dateLinkRowWords } from "../canvas/dates.ts";
import { dateLinkId } from "../canvas/pointed.tsx";
import { dateWords, originWord } from "../status/when.ts";
import { Words } from "../ui/Words.tsx";
import { ChainView } from "./ChainView.tsx";
import { parseInstant, type Bound } from "./explain.ts";
import { nodeOf, titleOf, type GraphNode, type Mutation, type NodeDetail, type Ready } from "./model.ts";
import { LinkedDateRow, NodeLink, Section } from "./parts.tsx";
import { ShortfallView } from "./ShortfallView.tsx";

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
      <strong>
        <Words text={dateWords(bound.date, view.derived.today)} />
      </strong>{" "}
      <span className="muted small">{originWord(boundOrigin(bound, node))}</span>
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

function Actuals({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const { started_on: started, finished_on: finished } = detail.record;
  if (started == null && finished == null) {
    return null;
  }
  return (
    <div className="row" data-testid="actuals">
      {started == null ? null : (
        <span>
          Started{" "}
          <strong>
            <Words text={dateWords(started, view.derived.today)} />
          </strong>
        </span>
      )}
      {finished == null ? null : (
        <span>
          Finished{" "}
          <strong>
            <Words text={dateWords(finished, view.derived.today)} />
          </strong>
        </span>
      )}
    </div>
  );
}

/** Authored date rules (`due_by`, `not_before`) and milestone date flags (`auto_done`, `final`) in words. */
function dateRuleLines(view: Ready, node: GraphNode): string[] {
  const lines: string[] = [];
  if (node.due_by != null) {
    lines.push(`Due ${ruleWords(node.due_by, (source) => titleOf(view, source))}`);
  }
  if (node.not_before != null) {
    lines.push(`Starts ${ruleWords(node.not_before, (source) => titleOf(view, source))}`);
  }
  if (node.auto_done === true) {
    lines.push("Marks itself done on its date");
  }
  if (node.final === true) {
    lines.push("Final milestone");
  }
  return lines;
}

/**
 * C1, C8: the node's date relationships in both directions (its due-by and not-before rules, and
 * a decision that sets a milestone's date), each as the sentence the canvas says on hover, with
 * the other node as a link.
 */
function LinkedDates({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const key = detail.node.key;
  const { links = [] } = detail.derived.dates;
  if (links.length === 0) {
    return null;
  }
  const words = (link: (typeof links)[number], other: string) =>
    dateLinkRowWords(link, other, titleOf(view, link.node), titleOf(view, link.source), { decision: nodeOf(view, link.node)?.kind === "decision" });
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

function LiveDatesBody({
  view,
  detail,
  rules,
  pinEditor,
  onMove,
  readOnly,
}: {
  view: Ready;
  detail: NodeDetail;
  rules: string[];
  pinEditor?: ReactNode;
  onMove?: ((move: Mutation) => void) | undefined;
  readOnly: boolean;
}) {
  const { dates } = detail.derived;
  const key = detail.node.key;
  return (
    <>
      {dates.due == null ? (
        <div className="date-row" data-testid="date" data-label="Due" data-origin="none">
          <span className="date-label">Due</span> <span className="muted small">no date reaches it</span>
        </div>
      ) : (
        <div className="date-row" data-testid="date" data-label="Due" data-origin={boundOrigin(dates.due, key)}>
          <span className="date-label">Due</span> <BoundFact view={view} node={key} bound={dates.due} />
        </div>
      )}
      {rules.length === 0 ? null : (
        <div className="stack" data-testid="date-rules">
          {rules.map((line) => (
            <span key={line} className="muted small">
              {line}
            </span>
          ))}
        </div>
      )}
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
              <span className="date-label">Effective date</span>{" "}
              <strong>
                <Words text={dateWords(dates.effective_date.date, view.derived.today)} />
              </strong>{" "}
              <span className="muted small">{originWord(dates.effective_date.origin)}</span>
            </span>
          )}
          <span data-testid="slack">
            <span className="date-label">Slack</span> {dates.slack_days == null ? "no deadline" : `${String(dates.slack_days)} days`}
          </span>
        </div>
      </details>
      {dates.shortfall == null ? null : <ShortfallView view={view} short={dates.shortfall} onMove={readOnly ? undefined : onMove} />}
      {readOnly ? null : pinEditor}
    </>
  );
}

/** Body of Fold 7 (Dates), reused for current and proposal Was blocks. */
export function DatesBody({
  view,
  detail,
  live,
  pinEditor,
  onMove,
  readOnly = false,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  pinEditor?: ReactNode;
  onMove?: ((move: Mutation) => void) | undefined;
  readOnly?: boolean;
}) {
  const rules = dateRuleLines(view, detail.node);
  const links = detail.derived.dates.links ?? [];

  if (!live) {
    if (rules.length === 0 && links.length === 0) {
      return <span className="muted small">None.</span>;
    }
    return (
      <>
        {rules.length === 0 ? null : (
          <div className="stack" data-testid="date-rules">
            {rules.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        )}
        <LinkedDates view={view} detail={detail} />
      </>
    );
  }
  return <LiveDatesBody view={view} detail={detail} rules={rules} pinEditor={pinEditor} onMove={onMove} readOnly={readOnly} />;
}

export function DatesSection({
  view,
  detail,
  live = true,
  pinEditor,
  onMove,
  open = true,
  fold,
  changed = false,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live?: boolean;
  pinEditor?: ReactNode;
  onMove?: ((move: Mutation) => void) | undefined;
  /** Whether it starts open, and the key the viewer's choice is remembered under (folds.ts). */
  open?: boolean;
  fold?: string;
  changed?: boolean;
  before?: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const { dates } = detail.derived;
  const rules = dateRuleLines(view, detail.node);
  const links = dates.links ?? [];
  if (!live && rules.length === 0 && links.length === 0 && !changed) {
    return null;
  }
  return (
    <Section
      title="Dates"
      summary={links.length === 0 ? undefined : `${String(links.length)} linked`}
      open={open}
      changed={changed}
      was={changed && before !== undefined ? <DatesBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined}
      {...(fold === undefined ? {} : { fold })}
      testId="dates"
    >
      <DatesBody view={view} detail={detail} live={live} pinEditor={pinEditor} onMove={onMove} />
    </Section>
  );
}
