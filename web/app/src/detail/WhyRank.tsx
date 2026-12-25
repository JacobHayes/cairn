// Priority, A9, E3, C8: Fold 8 (Effort) — estimate ("Takes 3 days", or with a feeding days
// decision "Takes 3 days unless <Decision> sets it", or live "Takes 12 days, from <Decision>"),
// weight, and when live, why the node ranks where it does (gravity, unlocks, and the four-term
// blend). Estimate moved here from DatesSection so it is shown once.
import { RANK } from "@cairn/client";

import { rankParts, type NodeRow, type RankPart } from "../acting/why.ts";
import { useCaller } from "../data/react.ts";
import { daysWords, relativeDays } from "../status/when.ts";
import { plural } from "../ui/words.ts";
import { useContributions } from "./contributions.ts";
import { foldKey, useFold } from "./folds.ts";
import { estimateFeeder, type NodeDetail, type Ready } from "./model.ts";
import { Contributions, NodeLink, Section } from "./parts.tsx";
import { Pieces } from "./Pieces.tsx";
import { gravityParts } from "./rank.ts";
import { useStillWaiting } from "./reads.ts";
import { holdingPhrase, rankClause } from "./sentence.ts";

const TERM_NAMES: Record<RankPart["signal"], string> = { urgency: "Urgency", late: "Running late", gravity: "Gravity", unlocks: "Unlocks" };

const percent = (term: number) => `${String(Math.round(term * 100))}%`;

/** One term of the blend in words, with what it adds to the rank. */
function termWords(part: RankPart, detail: NodeDetail): string {
  const { derived } = detail;
  const adds = `+${part.adds.toFixed(2)}`;
  const slack = derived.dates.slack_days;
  switch (part.signal) {
    case "urgency":
      return `${slack == null ? "no deadline" : `latest start ${relativeDays(slack)}`} (${adds})`;
    case "late":
      return `${slack == null ? "past its latest start" : `${plural(-slack, "day")} past its latest start`} (${adds})`;
    case "gravity":
      return `${derived.gravity.toFixed(1)} rides on it, ${percent(part.term)} of the most (${adds})`;
    case "unlocks":
      return `unlocks ${plural(derived.unlocks_from.total, "node")}, ${percent(part.term)} of the most (${adds})`;
  }
}

function Bar({ parts }: { parts: RankPart[] }) {
  return (
    <div className="rank-bar" role="img" aria-label="How much each term adds to the rank">
      {parts.map((part, at) => (
        <span key={part.signal} className={`rank-seg rank-seg-${String((at % 4) + 1)}`} style={{ flexGrow: part.adds }} />
      ))}
    </div>
  );
}

/**
 * A9, E3: how long the node's own work takes, and where that number comes from: a decision's answer
 * while it is in effect (when live), the node's own estimate otherwise (said with the decision that
 * will replace it).
 */
export function Estimate({ view, detail, live }: { view: Ready; detail: NodeDetail; live: boolean }) {
  const { estimate } = detail.derived.dates;
  const feeder = (live ? estimate?.fed_by : undefined) ?? estimateFeeder(view, detail.node.key)?.key;
  const days = live ? estimate?.days : detail.node.estimate;
  const fedBy = live ? estimate?.fed_by : undefined;
  if (days == null && feeder === undefined) {
    return null;
  }
  const link = feeder === undefined ? null : <NodeLink view={view} node={feeder} />;
  return (
    <div className="date-row" data-testid="estimate" data-fed={fedBy ?? undefined}>
      {days == null ? (
        <>No estimate unless {link} sets one</>
      ) : (
        <>
          Takes <strong>{daysWords(days)}</strong>
          {fedBy == null ? (link === null ? null : <>{" "}unless {link} sets it</>) : <>, from {link}</>}
        </>
      )}
    </div>
  );
}

/** The gravity broken down: the node's own weight, what applies downstream, and what waits on each decision at the discount. */
function Gravity({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const { node, derived } = detail;
  const all = useContributions(view, node.key, "gravity", derived.gravity_from);
  const container = detail.children.length > 0;
  const parts = gravityParts(view, derived.gravity, all.entries);
  return (
    <div className="stack" data-testid="gravity-breakdown">
      <span>
        <strong>Gravity</strong> <strong data-testid="gravity">{(derived.subtree_gravity ?? derived.gravity).toFixed(1)}</strong>{" "}
        <span className="muted small">{container ? "how much rides on this whole area" : "how much rides on this"}</span>
      </span>
      {container ? null : (
        <dl className="kv small">
          <dt>Its own weight</dt>
          <dd>{parts.own.toFixed(1)}</dd>
          {parts.applies.nodes === 0 ? null : (
            <>
              <dt>Downstream that applies ({plural(parts.applies.nodes, "node")})</dt>
              <dd>{parts.applies.adds.toFixed(1)}</dd>
            </>
          )}
          {parts.conditional.map((share) => (
            <div key={share.decision} className="kv-row">
              <dt>
                Downstream if {share.decision === "" ? "a decision" : <NodeLink view={view} node={share.decision} />} is answered ({plural(share.nodes, "node")} × {RANK.undecidedDiscount})
              </dt>
              <dd>{share.adds.toFixed(1)}</dd>
            </div>
          ))}
        </dl>
      )}
      {parts.conditional.length === 0 || container ? null : <span className="muted small">× {RANK.undecidedDiscount} is the undecided discount.</span>}
      {derived.gravity_from.total === 0 ? null : (
        <details>
          <summary className="small">Contributors ({derived.gravity_from.total})</summary>
          <Contributions view={view} entries={all.entries} testId="gravity-from" />
        </details>
      )}
    </div>
  );
}

/** What finishing the node would unblock now, and the dependents it would not yet free. */
function Unlocks({ view, detail, open }: { view: Ready; detail: NodeDetail; open: boolean }) {
  const { node, derived } = detail;
  const frees = useContributions(view, node.key, "unlocks", derived.unlocks_from);
  const waiting = useStillWaiting(view, node.key, open);
  const viewer = useCaller().caller?.identities;
  if (derived.unlocks_from.total === 0 && (waiting === undefined || waiting.held.length === 0)) {
    return (
      <span className="muted small" data-testid="unlocks">
        Finishing it unlocks nothing.
      </span>
    );
  }
  return (
    <div className="stack" data-testid="unlocks">
      <span>
        <strong>Unlocks</strong> {derived.unlocks_from.total} <span className="muted small">weighted {derived.unlocks.toFixed(1)}</span>
      </span>
      <Contributions view={view} entries={frees.entries.filter((entry) => entry.other_owner !== true)} testId="unlocks-now" />
      {frees.entries.some((entry) => entry.other_owner === true) ? (
        <div className="stack">
          <span className="muted small">For someone else's work</span>
          <Contributions view={view} entries={frees.entries.filter((entry) => entry.other_owner === true)} testId="unlocks-other" />
        </div>
      ) : null}
      {waiting === undefined || waiting.held.length === 0 ? null : (
        <div className="stack" data-testid="still-waiting">
          <span className="muted small">Still waiting elsewhere</span>
          <ul className="detail-list">
            {waiting.held.map((held) => (
              <li key={held.node} data-node={held.node}>
                <NodeLink view={view} node={held.node} /> <span className="muted small">also waits on </span>
                <Pieces
                  view={view}
                  pieces={held.also_waits_on.flatMap((blocker, at) => [
                    ...(at === 0 ? [] : [", "]),
                    ...holdingPhrase(view, { node: blocker.node, via: blocker.via, holder: undefined, date: blocker.date ?? undefined }, viewer),
                  ])}
                />
              </li>
            ))}
          </ul>
          {waiting.total > waiting.held.length ? <span className="muted small">and {waiting.total - waiting.held.length} more</span> : null}
        </div>
      )}
    </div>
  );
}

/** Body of Fold 8 (Effort), reused for current and proposal Was blocks. */
export function EffortBody({
  view,
  detail,
  live,
  position,
  row,
  open,
  includeRank = true,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  position: number | undefined;
  row: NodeRow | undefined;
  open: boolean;
  includeRank?: boolean;
}) {
  const { node, derived } = detail;
  const hasEstimate = (live ? detail.derived.dates.estimate != null : node.estimate != null) || estimateFeeder(view, node.key) !== undefined;
  const hasWeight = node.weight !== undefined;
  const showRank = live && includeRank && derived.open === true;
  if (!hasEstimate && !hasWeight && !showRank) {
    return <span className="muted small">None.</span>;
  }
  const parts = row?.rank == null ? [] : rankParts(row.rank);
  const sentence = position === undefined ? "Not ranked: only what is ready now is ranked." : rankClause(view, derived, { position, row }).trim();
  return (
    <>
      <Estimate view={view} detail={detail} live={live} />
      {hasWeight ? (
        <div className="date-row" data-testid="node-weight">
          <span className="date-label">Weight</span> <strong>{String(node.weight)}</strong>
        </div>
      ) : null}
      {showRank ? (
        node.kind === "group" ? (
          <div className="stack" data-testid="rank">
            <Gravity view={view} detail={detail} />
          </div>
        ) : (
          <div className="stack" data-testid="rank">
            <span data-testid="rank-sentence">{sentence}</span>
            {parts.length === 0 ? null : (
              <>
                <Bar parts={parts} />
                <ul className="detail-list" data-testid="rank-terms">
                  {parts.map((part) => (
                    <li key={part.signal}>
                      <strong>{TERM_NAMES[part.signal]}</strong> {termWords(part, detail)}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <Gravity view={view} detail={detail} />
            <Unlocks view={view} detail={detail} open={open} />
            <details data-testid="rank-how">
              <summary className="small">How</summary>
              <span className="small">
                Rank is urgency × {RANK.urgency}, plus running late × {RANK.late}, plus gravity's share × {RANK.gravity}, plus unlocks' share × {RANK.unlocks}. Urgency looks {RANK.horizonDays} days ahead; a
                dependent owned by someone else counts × {RANK.otherOwnerFactor}.
              </span>
            </details>
          </div>
        )
      ) : null}
    </>
  );
}

/** Fold 8: Effort (estimate, feeding decision, weight, and when live, rank explanation). */
export function Effort({
  view,
  detail,
  live = true,
  position,
  row,
  changed = false,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live?: boolean;
  position: number | undefined;
  row: NodeRow | undefined;
  changed?: boolean;
  before?: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const { node, derived } = detail;
  const fold = foldKey(node.kind, "effort");
  const open = useFold(fold, false);
  const estimate = live ? derived.dates.estimate?.days : node.estimate;
  const hasEstimate = estimate != null || estimateFeeder(view, node.key) !== undefined;
  const hasWeight = node.weight !== undefined;
  const showRank = live && derived.open === true;
  if (!hasEstimate && !hasWeight && !showRank && !changed) {
    return null;
  }
  const summary = estimate != null ? daysWords(estimate) : hasWeight ? `weight ${String(node.weight)}` : undefined;
  return (
    <Section
      title="Effort"
      summary={summary}
      open={false}
      changed={changed}
      was={changed && before !== undefined ? <EffortBody view={before.view} detail={before.detail} live={live} position={undefined} row={undefined} open={false} includeRank={false} /> : undefined}
      fold={fold}
      testId="effort"
    >
      <EffortBody view={view} detail={detail} live={live} position={position} row={row} open={open || changed} />
    </Section>
  );
}
