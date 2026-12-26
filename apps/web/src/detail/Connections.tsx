// C8, Gating, D4: Fold 2 (When it applies) and Fold 4 (Connections).
// When it applies shows the node's own condition and each inherited condition with the
// container linked, plus live relevance explanation and ForceInclude when live.
// Connections shows what the node requires / waits on and what finishing it unblocks.
import { conditionClause, conditionNames } from "../authoring/condition.ts";
import { useCaller } from "../data/react.ts";
import { dateWords } from "../status/when.ts";
import { Words } from "../ui/Words.tsx";
import { useContributions } from "./contributions.ts";
import { ForceInclude } from "./editors.tsx";
import { namer, viaText } from "./explain.ts";
import { directDependents } from "./fieldSection.ts";
import { foldKey } from "./folds.ts";
import { nodeOf, waitsMore, waitsOn, type NodeDetail, type Ready } from "./model.ts";
import { NodeLink, Section } from "./parts.tsx";
import { identityName } from "./sections.tsx";
import { ownerName } from "./sentence.ts";

/** Own and inherited conditions of `detail`, ancestors first. */
function conditionsOf(view: Ready, detail: NodeDetail): { holder: NodeDetail["node"]; words: string }[] {
  const names = conditionNames((decision) => nodeOf(view, decision), (key) => identityName(view, key));
  return [...detail.ancestors, detail.node].flatMap((holder) =>
    holder.relevant_when == null ? [] : [{ holder, words: conditionClause(holder.relevant_when, names) }],
  );
}

/** Live relevance summary line, when live. */
function liveRelevanceLine(detail: NodeDetail): string | undefined {
  const { relevance } = detail.derived;
  if (relevance.forced === true) {
    return "Included anyway.";
  }
  if (relevance.value === "undecided") {
    return "Undecided right now: waiting on an answer.";
  }
  if (relevance.value === "not_relevant") {
    return "Ruled out by its condition.";
  }
  return undefined;
}

/** Body of Fold 2 (When it applies), reused for current and proposal Was blocks. */
export function AppliesBody({ view, detail, live, readOnly = false }: { view: Ready; detail: NodeDetail; live: boolean; readOnly?: boolean }) {
  const conditions = conditionsOf(view, detail);
  const liveLine = live ? liveRelevanceLine(detail) : undefined;
  if (conditions.length === 0 && liveLine === undefined) {
    return <span className="muted small">Always applies.</span>;
  }
  return (
    <>
      {conditions.length === 0 ? null : (
        <ul className="detail-list" data-testid="applies-conditions">
          {conditions.map(({ holder, words }) => (
            <li key={holder.key} data-node={holder.key}>
              {`Applies ${words}`}
              {holder.key === detail.node.key ? "." : <> (from <NodeLink view={view} node={holder.key} />).</>}
            </li>
          ))}
        </ul>
      )}
      {liveLine === undefined ? null : (
        <span className="muted small" data-testid="relevance-why" data-status={detail.derived.relevance.value}>
          {liveLine}
        </span>
      )}
      {live && !readOnly ? <ForceInclude view={view} detail={detail} /> : null}
    </>
  );
}

/** Fold 2: When it applies. */
export function Applies({
  view,
  detail,
  live,
  changed = false,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  changed?: boolean;
  before?: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const conditions = conditionsOf(view, detail);
  const liveLine = live ? liveRelevanceLine(detail) : undefined;
  const hasContent = conditions.length > 0 || liveLine !== undefined;
  if (!hasContent && !changed) {
    return null;
  }
  const open = !live || detail.derived.display_state === "conditional" || detail.derived.relevance.value === "not_relevant";
  return (
    <Section
      title="When it applies"
      summary={conditions.length === 0 ? undefined : String(conditions.length)}
      open={open}
      changed={changed}
      was={changed && before !== undefined ? <AppliesBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined}
      fold={foldKey(detail.node.kind, "applies")}
      testId="applies"
    >
      <AppliesBody view={view} detail={detail} live={live} />
    </Section>
  );
}

function LiveConnections({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const viewer = useCaller().caller?.identities;
  const { node, derived } = detail;
  const name = namer(view);
  const waits = waitsOn(view, node.key);
  const more = waitsMore(view, node.key);
  const frees = useContributions(view, node.key, "unlocks", derived.unlocks_from);
  if (waits.length === 0 && frees.entries.length === 0) {
    return <span className="muted small">None.</span>;
  }
  return (
    <>
      {waits.length === 0 ? null : (
        <div className="stack">
          <span className="muted small">Waits on</span>
          <ul className="detail-list" data-testid="blocked-by">
            {waits.map((held) => (
              <li key={`${held.node}:${JSON.stringify(held.via)}`} data-node={held.node}>
                <NodeLink view={view} node={held.node} />{" "}
                <span className="muted small">
                  {ownerName(view, held.node, viewer) ?? ""} {held.via === "explicit" ? "" : viaText(held.via, name)}
                  {held.date === undefined ? null : (
                    <span data-testid="waits-date">
                      {ownerName(view, held.node, viewer) === undefined ? "" : " · "}scheduled for <Words text={dateWords(held.date, view.derived.today)} />
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {more === 0 ? null : <span className="muted small">and {more} more</span>}
        </div>
      )}
      {frees.entries.length === 0 ? null : (
        <div className="stack">
          <span className="muted small">Unlocks when done</span>
          <ul className="detail-list" data-testid="unlocks-when-done">
            {frees.entries.map((entry) => (
              <li key={entry.node} data-node={entry.node}>
                <NodeLink view={view} node={entry.node} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Body of Fold 4 (Connections), reused for current and proposal Was blocks. */
export function ConnectionsBody({ view, detail, live }: { view: Ready; detail: NodeDetail; live: boolean }) {
  if (live) {
    return <LiveConnections view={view} detail={detail} />;
  }
  const requires = detail.node.requires ?? [];
  const dependents = directDependents(view, detail.node.key);
  if (requires.length === 0 && dependents.length === 0) {
    return <span className="muted small">None.</span>;
  }
  return (
    <>
      {requires.length === 0 ? null : (
        <div className="stack">
          <span className="muted small">Requires</span>
          <ul className="detail-list" data-testid="requires">
            {requires.map((key) => (
              <li key={key} data-testid="requirement" data-node={key}>
                <NodeLink view={view} node={key} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {dependents.length === 0 ? null : (
        <div className="stack">
          <span className="muted small">Unblocks</span>
          <ul className="detail-list" data-testid="unblocks">
            {dependents.map((key) => (
              <li key={key} data-node={key}>
                <NodeLink view={view} node={key} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** Fold 4: Connections. */
export function Connections({
  view,
  detail,
  live = true,
  changed = false,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live?: boolean;
  changed?: boolean;
  before?: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const { node, derived } = detail;
  const count = live
    ? waitsOn(view, node.key).length + waitsMore(view, node.key) + derived.unlocks_from.total
    : (node.requires ?? []).length + directDependents(view, node.key).length;
  if (count === 0 && !changed) {
    return null;
  }
  const open = live
    ? derived.display_state === "blocked" || (derived.stale ?? []).length > 0
    : true;
  return (
    <Section
      title="Connections"
      summary={count === 0 ? undefined : String(count)}
      open={open}
      changed={changed}
      was={changed && before !== undefined ? <ConnectionsBody view={before.view} detail={before.detail} live={live} /> : undefined}
      fold={foldKey(node.kind, "connections")}
      testId="connections"
    >
      <ConnectionsBody view={view} detail={detail} live={live} />
    </Section>
  );
}
