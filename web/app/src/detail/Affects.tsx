// C12, C8: what each answer of a decision would do, node by node: for each choice,
// the nodes it brings in, drops, and leaves to be decided later, each a link with its state. It
// replaces the decision view's table, one click from the form that shows the same effects as
// counts. The role it fills, the milestone it pins and the work whose estimate it sets are said
// above the actions (`Destinations`), once, whatever form is open, so they stay above its errors.
import type { Schema } from "@cairn/client";

import { useProjected } from "../canvas/hooks.ts";
import { valueOf } from "../data/keyed-read.ts";
import { statusTone, statusWord } from "../status/words.ts";
import { Badge } from "../ui/kit.tsx";
import { foldKey } from "./folds.ts";
import { nodeOf, type GraphNode, type NodeDetail, type Ready } from "./model.ts";
import { NodeLink, Section } from "./parts.tsx";
import { roleTitle } from "./sections.tsx";

type ChoiceEffect = Schema<"ChoiceEffect">;

/** The title of the answer a choice is, for "If Partner". */
function choiceName(effect: ChoiceEffect, detail: NodeDetail): string {
  if ("boolean" in effect.answer) {
    return effect.answer.boolean ? "yes" : "no";
  }
  const found = (detail.node.choices ?? []).find((choice) => (typeof choice === "string" ? choice : choice.id) === effect.choice);
  return found === undefined ? (effect.choice ?? "this answer") : typeof found === "string" ? found : found.title;
}

function Group({ view, label, keys, total }: { view: Ready; label: string; keys: string[]; total: number }) {
  if (total === 0) {
    return null;
  }
  return (
    <div className="stack">
      <span className="muted small">
        {label} ({total})
      </span>
      <ul className="detail-list">
        {keys.map((key) => {
          const derived = view.derived.nodes[key];
          return (
            <li key={key} data-testid="affected" data-node={key} data-relevance={derived?.relevance.value}>
              <NodeLink view={view} node={key} />{" "}
              {derived === undefined ? null : (
                <Badge tone={statusTone(derived.display_state)}>{statusWord(derived.display_state, nodeOf(view, key)?.kind ?? "action")}</Badge>
              )}
            </li>
          );
        })}
      </ul>
      {total > keys.length ? <span className="muted small">and {total - keys.length} more</span> : null}
    </div>
  );
}

/** What the decision's answer fills, pins and sets, said once above the actions. */
export function Destinations({ view, node }: { view: Ready; node: GraphNode }) {
  return (
    <>
      {node.fills_role === undefined ? null : <span className="muted small" data-testid="fills">Its answer fills the role {roleTitle(view, node.fills_role)}.</span>}
      {node.feeds_milestone === undefined ? null : (
        <span className="muted small" data-testid="pins" data-node={node.feeds_milestone}>
          Its answer pins <NodeLink view={view} node={node.feeds_milestone} />.
        </span>
      )}
      {node.feeds_estimate === undefined ? null : (
        <span className="muted small" data-testid="sets-estimate" data-node={node.feeds_estimate}>
          Its answer sets the estimate of <NodeLink view={view} node={node.feeds_estimate} />.
        </span>
      )}
    </>
  );
}

export function Affects({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const { node } = detail;
  const effects = valueOf(useProjected(view, { projection: "answer_effects", key: node.key }));
  if (effects == null) {
    return null;
  }
  const choices = (effects.choices ?? []).filter((effect) => effect.current !== true);
  const touched = new Set(choices.flatMap((effect) => [...(effect.brings_in.nodes ?? []), ...(effect.drops.nodes ?? []), ...(effect.decided_later.nodes ?? [])]));
  if (touched.size === 0) {
    return null;
  }
  return (
    <Section title="Affects" summary={String(touched.size)} fold={foldKey(node.kind, "affects")} testId="decision-affects">
      {choices.map((effect) => (
        <div key={JSON.stringify(effect.answer)} className="stack" data-testid="effect-group">
          <strong>If {choiceName(effect, detail)}</strong>
          <Group view={view} label="Brings in" keys={effect.brings_in.nodes ?? []} total={effect.brings_in.total} />
          <Group view={view} label="Drops" keys={effect.drops.nodes ?? []} total={effect.drops.total} />
          <Group view={view} label="Decided later" keys={effect.decided_later.nodes ?? []} total={effect.decided_later.total} />
        </div>
      ))}
    </Section>
  );
}
