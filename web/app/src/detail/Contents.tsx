// C8: Fold 3 (Contents) — a node's children, and whether a placeholder notes "Each journey
// breaks this down." When live, work (actions and deliverables) is checked off and unchecked in
// place; when !live (route / route proposal), children are plain links without live state.
import { useCaller } from "../data/react.ts";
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
  if (children.length === 0 && !placeholder && !changed) {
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
