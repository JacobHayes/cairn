// C8, A21: Fold 3 (Contents) — a node's children, whether a placeholder notes "Each journey
// breaks this down.", and on a route group that includes another route, the Includes fact.
// When live, work (actions and deliverables) is checked off and unchecked in place; when !live
// (route / route proposal), children are plain links without live state.
import { Link } from "react-router";

import type { Schema } from "@cairn/client";

import { valueOf } from "../data/keyed-read.ts";
import { routeIndex } from "../data/reads.ts";
import { useCaller, useLive } from "../data/react.ts";
import { routePath } from "../routes/address.ts";
import { startsJourneys } from "../routes/model.ts";
import { statusTone, statusWord } from "../status/words.ts";
import { Badge } from "../ui/kit.tsx";
import { Words } from "../ui/Words.tsx";
import { foldKey } from "./folds.ts";
import { accepts, type Child, dueWordsOf, isWork, type NodeDetail, type Ready, transition } from "./model.ts";
import { NodeLink, Section } from "./parts.tsx";
import { Rejected } from "./Rejected.tsx";
import { ownerName } from "./sentence.ts";
import { useNodeWrite, type NodeWrite } from "./write.ts";

export function ContentsRow({
  view,
  child,
  write,
  viewer,
  readOnly = false,
}: {
  view: Ready;
  child: Child;
  write: NodeWrite;
  viewer: readonly string[] | undefined;
  readOnly?: boolean;
}) {
  const done = child.state === "done";
  // The one fact on the right: the date while it is open, else who owns it.
  const due = dueWordsOf(view, child);
  const fact = due ?? ownerName(view, child.key, viewer);
  return (
    <li data-testid="child" data-node={child.key} data-state={child.displayState}>
      {/* The mark's cell is its label, so a finger has the cell's whole height and width to tap. */}
      <label className="contents-mark">
        {!readOnly && write.writable && isWork(child) && accepts(view.derived.nodes[child.key], done ? "reopen" : "complete") ? (
          <input
            type="checkbox"
            aria-label={`${done ? "Reopen" : "Complete"} ${child.title}`}
            checked={done}
            disabled={write.disabled}
            onChange={() => void write.run([transition(child.key, done ? "reopen" : "complete")])}
          />
        ) : null}
      </label>
      <NodeLink view={view} node={child.key} /> <Badge tone={statusTone(child.displayState)}>{statusWord(child.displayState, child.kind)}</Badge>
      {fact === undefined ? null : <span className="muted small contents-fact">{due === undefined ? fact : <Words text={due} />}</span>}
    </li>
  );
}

/** A21: what a route group's include names, its version sentence, or a warning when retired or deleted. */
export function IncludesFactView({ routeId, routes }: { routeId: string; routes: readonly Schema<"RouteSummary">[] | undefined }) {
  if (routes === undefined) {
    return (
      <span className="muted small" data-testid="includes-route">
        Includes <Link to={routePath(routeId)}>{routeId}</Link>
      </span>
    );
  }
  const entry = routes.find((route) => route.header.id === routeId);
  if (entry === undefined) {
    return (
      <div className="stack" data-testid="includes-fact">
        <p className="callout callout-warn" data-testid="includes-warning">
          The included route was deleted, so no journey can start from this route until the include changes.
        </p>
      </div>
    );
  }
  return (
    <div className="stack" data-testid="includes-fact">
      <span data-testid="includes-route">
        Includes <Link to={routePath(routeId)}>{entry.header.name}</Link>
      </span>
      {startsJourneys(entry.header) ? (
        <span className="muted small" data-testid="includes-note">
          A journey started from this route copies its latest version, version {entry.latest_version}.
        </span>
      ) : (
        <p className="callout callout-warn" data-testid="includes-warning">
          {entry.header.name} is retired, so no journey can start from this route until the include changes.
        </p>
      )}
    </div>
  );
}

function IncludesFact({ routeId }: { routeId: string }) {
  const indexed = valueOf(useLive("routes", routeIndex).view);
  return <IncludesFactView routeId={routeId} routes={indexed} />;
}

/** Body of Fold 3 (Contents), reused for current and proposal Was blocks. */
export function ContentsBody({
  view,
  detail,
  live,
  readOnly = false,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  readOnly?: boolean;
}) {
  const write = useNodeWrite(view, `contents:${detail.node.key}`, detail.node.key);
  const { caller } = useCaller();
  const { children, node } = detail;
  if (!live && node.kind === "group" && node.includes != null) {
    return <IncludesFact routeId={node.includes} />;
  }
  const placeholder = node.placeholder === true;
  if (children.length === 0 && !placeholder) {
    return <span className="muted small">None.</span>;
  }
  return (
    <>
      {placeholder ? (
        <span className="muted small" data-testid="placeholder-note">
          Each journey breaks this down.
        </span>
      ) : null}
      {children.length === 0 ? null : live ? (
        <>
          <ul className="plain-list contents">
            {children.map((child) => (
              <ContentsRow key={child.key} view={view} child={child} write={write} viewer={caller?.identities} readOnly={readOnly} />
            ))}
          </ul>
          {readOnly ? null : <Rejected view={view} write={write} />}
        </>
      ) : (
        <ul className="detail-list">
          {children.map((child) => (
            <li key={child.key} data-testid="child" data-node={child.key}>
              <NodeLink view={view} node={child.key} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Fold 3: Contents. */
export function Contents({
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
  const { children, node } = detail;
  const placeholder = node.placeholder === true;
  const hasIncludes = !live && node.kind === "group" && node.includes != null;
  if (children.length === 0 && !placeholder && !hasIncludes && !changed) {
    return null;
  }
  return (
    <Section
      title="Contents"
      summary={children.length === 0 ? undefined : String(children.length)}
      open
      changed={changed}
      was={changed && before !== undefined ? <ContentsBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined}
      fold={foldKey(node.kind, "contents")}
      testId="contents"
    >
      <ContentsBody view={view} detail={detail} live={live} />
    </Section>
  );
}
