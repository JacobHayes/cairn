// G5: Fold 5 (Checklist and completion) — a node's checklist items (with the by_person mark)
// and its completion requirements (artifact link, note, every checklist item ticked). When live,
// items are ticked and unticked in place, each tick one patch.
import { useId } from "react";
import { Tip } from "../ui/Tip.tsx";
import { foldKey } from "./folds.ts";
import { checklistOf, type GraphNode, type NodeDetail, type Ready } from "./model.ts";
import { Section } from "./parts.tsx";
import { Rejected } from "./Rejected.tsx";
import { useNodeWrite } from "./write.ts";

/** G5: the mark of an item only a person ticks, with its toggletip. */
function PersonMark({ title }: { title: string }) {
  return (
    <Tip tip="Only a person can tick this." tap>
      <button type="button" className="person-mark" aria-label={`Only a person can tick ${title}`} data-testid="by-person">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="5.5" r="2.5" />
          <path d="M3 13.5c.4-2.6 2.4-4 5-4s4.6 1.4 5 4" />
        </svg>
      </button>
    </Tip>
  );
}

/** Completion requirements authored on `node`, in plain words. */
function completionNeedsOf(node: GraphNode): string[] {
  const needs: string[] = [];
  if (node.requires_artifact === true) {
    needs.push("Needs an artifact link");
  }
  if (node.requires_note === true) {
    needs.push("Needs a note");
  }
  if (node.requires_checklist === true) {
    needs.push("Needs every checklist item ticked");
  }
  return needs;
}

function ChecklistRow({
  view,
  node,
  item,
  ticked: recorded,
  editable,
}: {
  view: Ready;
  node: string;
  item: { id: string; title: string; byPerson: boolean };
  ticked: boolean;
  editable: boolean;
}) {
  const write = useNodeWrite(view, `tick:${node}:${item.id}`, node);
  const sent = write.sending?.find((mutation) => mutation.op === "set_ticked" && mutation.item === item.id);
  const ticked = sent?.op === "set_ticked" ? sent.ticked : recorded;
  const ruleId = useId();
  const attrs = { "data-testid": "checklist-item", "data-item": item.id, "data-ticked": ticked || undefined };
  return (
    <li>
      <div className="checklist-line">
        {editable && write.writable ? (
          <label className="checklist-item" {...attrs}>
            <input
              type="checkbox"
              checked={ticked}
              disabled={write.disabled}
              aria-describedby={item.byPerson ? ruleId : undefined}
              onChange={() => void write.run([{ op: "set_ticked", node, item: item.id, ticked: !ticked }])}
            />
            <span className="checklist-title">{item.title}</span>
          </label>
        ) : (
          <div className="checklist-item checklist-read" {...attrs}>
            <span aria-hidden="true">{ticked ? "✓" : ""}</span>
            <span className="checklist-title">{item.title}</span>
            <span className="checklist-state">{ticked ? "ticked" : "not ticked"}</span>
          </div>
        )}
        {item.byPerson ? <PersonMark title={item.title} /> : null}
        {item.byPerson ? (
          <span id={ruleId} className="visually-hidden">
            Only a person can tick this.
          </span>
        ) : null}
      </div>
      <Rejected view={view} write={write} />
    </li>
  );
}

/** Body of Fold 5 (Checklist and completion), reused for current and proposal Was blocks. */
export function ChecklistBody({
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
  const { key } = detail.node;
  const items = checklistOf(view, key);
  const needs = completionNeedsOf(detail.node);
  const state = detail.derived.display_state;
  const editable = live && !readOnly && state !== "skipped" && state !== "not_relevant";
  if (items.length === 0 && needs.length === 0) {
    return <span className="muted small">None.</span>;
  }
  return (
    <>
      {items.length === 0 ? null : live ? (
        <ul className="checklist">
          {items.map((item) => (
            <ChecklistRow key={item.id} view={view} node={key} item={item} ticked={item.ticked} editable={editable} />
          ))}
        </ul>
      ) : (
        <ul className="checklist">
          {items.map((item) => (
            <li key={item.id}>
              <div className="checklist-line">
                <div className="checklist-item checklist-read" data-testid="checklist-item" data-item={item.id}>
                  <span aria-hidden="true">·</span>
                  <span className="checklist-title">{item.title}</span>
                </div>
                {item.byPerson ? <PersonMark title={item.title} /> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {needs.length === 0 ? null : (
        <ul className="completion-needs muted small" data-testid="completion-needs">
          {needs.map((need) => (
            <li key={need}>{need}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Fold 5: Checklist and completion. */
export function Checklist({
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
  const { key, kind } = detail.node;
  const items = checklistOf(view, key);
  const needs = completionNeedsOf(detail.node);
  if (items.length === 0 && needs.length === 0 && !changed) {
    return null;
  }
  const ticked = items.filter((item) => item.ticked).length;
  const summary =
    items.length > 0
      ? live
        ? `${String(ticked)} of ${String(items.length)} ticked`
        : String(items.length)
      : needs.length > 0
        ? String(needs.length)
        : undefined;
  return (
    <Section
      title="Checklist and completion"
      summary={summary}
      open
      changed={changed}
      was={changed && before !== undefined ? <ChecklistBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined}
      fold={foldKey(kind, "checklist")}
      testId="checklist"
    >
      <ChecklistBody view={view} detail={detail} live={live} />
    </Section>
  );
}
