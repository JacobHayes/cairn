// C12, C8: a decision's Question fold — prompt, help, answer type in plain words, choices with
// what each affects (brings in, drops, leaves decided later), what the answer fills/pins/sets,
// and when live, the recorded answer and rationale.
import type { Schema } from "@cairn/client";

import { useProjected } from "../canvas/hooks.ts";
import { valueOf } from "../data/keyed-read.ts";
import { choiceId, choiceLabel } from "../status/answer.ts";
import { statusTone, statusWord } from "../status/words.ts";
import { Badge } from "../ui/kit.tsx";
import { Markdown } from "../ui/markdown.tsx";
import { ANSWER_TYPE_WORDS } from "./fieldSection.ts";
import { foldKey } from "./folds.ts";
import { nodeOf, type GraphNode, type NodeDetail, type Ready } from "./model.ts";
import { NodeLink, Rationale, Section } from "./parts.tsx";
import { answerText, roleTitle } from "./sections.tsx";

type ChoiceEffect = Schema<"ChoiceEffect">;

/** The title of the answer a choice is, for "If Partner". */
function choiceName(effect: ChoiceEffect, detail: NodeDetail): string {
  if ("boolean" in effect.answer) {
    return effect.answer.boolean ? "yes" : "no";
  }
  const found = (detail.node.choices ?? []).find((choice) => choiceId(choice) === effect.choice);
  return found === undefined ? (effect.choice ?? "this answer") : choiceLabel(found);
}

function Group({ view, label, keys, total, live }: { view: Ready; label: string; keys: string[]; total: number; live: boolean }) {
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
              <NodeLink view={view} node={key} />
              {live && derived !== undefined ? (
                <>
                  {" "}
                  <Badge tone={statusTone(derived.display_state)}>{statusWord(derived.display_state, nodeOf(view, key)?.kind ?? "action")}</Badge>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      {total > keys.length ? <span className="muted small">and {total - keys.length} more</span> : null}
    </div>
  );
}

/** What the decision's answer fills, pins and sets. */
export function Destinations({ view, node }: { view: Ready; node: GraphNode }) {
  return (
    <>
      {node.fills_role === undefined ? null : (
        <span className="muted small" data-testid="fills">
          Its answer fills the role {roleTitle(view, node.fills_role)}.
        </span>
      )}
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

function effectTouched(effect: ChoiceEffect): boolean {
  return effect.brings_in.total > 0 || effect.drops.total > 0 || effect.decided_later.total > 0;
}

/** The content of a decision's Question fold, reused for both current and proposal Was blocks. */
export function QuestionBody({ view, detail, live }: { view: Ready; detail: NodeDetail; live: boolean }) {
  const { node } = detail;
  const effects = valueOf(useProjected(view, { projection: "answer_effects", key: node.key }));
  const effectList = (effects?.choices ?? []).filter((effect) => !live || effect.current !== true);
  const byChoice = new Map(effectList.filter((effect) => effect.choice != null).map((effect) => [effect.choice as string, effect]));
  const choices = node.choices ?? [];
  const answerType = node.answer_type ?? "boolean";
  const booleanEffects = choices.length === 0 ? effectList.filter(effectTouched) : [];
  return (
    <>
      {node.prompt === undefined || node.prompt === "" ? null : <Markdown className="question" text={node.prompt} data-testid="question-prompt" />}
      {node.help === undefined || node.help === "" ? null : <Markdown className="muted small" text={node.help} data-testid="question-help" />}
      <span className="muted small" data-testid="answer-type">
        Answer type: {ANSWER_TYPE_WORDS[answerType]}
      </span>
      {choices.length === 0 ? null : (
        <ul className="detail-list" data-testid="question-choices">
          {choices.map((choice) => {
            const id = choiceId(choice);
            const label = choiceLabel(choice);
            const effect = byChoice.get(id);
            return (
              <li key={id} className="stack" data-testid={effect !== undefined && effectTouched(effect) ? "effect-group" : "choice-item"}>
                <strong>{label}</strong>
                {effect !== undefined && effectTouched(effect) ? (
                  <>
                    <Group view={view} label="Brings in" keys={effect.brings_in.nodes ?? []} total={effect.brings_in.total} live={live} />
                    <Group view={view} label="Drops" keys={effect.drops.nodes ?? []} total={effect.drops.total} live={live} />
                    <Group view={view} label="Decided later" keys={effect.decided_later.nodes ?? []} total={effect.decided_later.total} live={live} />
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {booleanEffects.length === 0 ? null : (
        <div className="stack" data-testid="decision-affects">
          {booleanEffects.map((effect) => (
            <div key={JSON.stringify(effect.answer)} className="stack" data-testid="effect-group">
              <strong>If {choiceName(effect, detail)}</strong>
              <Group view={view} label="Brings in" keys={effect.brings_in.nodes ?? []} total={effect.brings_in.total} live={live} />
              <Group view={view} label="Drops" keys={effect.drops.nodes ?? []} total={effect.drops.total} live={live} />
              <Group view={view} label="Decided later" keys={effect.decided_later.nodes ?? []} total={effect.decided_later.total} live={live} />
            </div>
          ))}
        </div>
      )}
      <Destinations view={view} node={node} />
      {live && detail.answer !== undefined ? (
        <div className="stack" data-testid="recorded-answer">
          <span>
            <span className="muted small">Answer: </span>
            <strong>{answerText(view, detail.answer, node)}</strong>
          </span>
          <Rationale text={detail.rationale} />
        </div>
      ) : null}
    </>
  );
}

/** Fold 1: Question (decisions only). */
export function Question({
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
  const { node } = detail;
  if (node.kind !== "decision") {
    return null;
  }
  const choices = node.choices ?? [];
  const summary = choices.length === 0 ? ANSWER_TYPE_WORDS[node.answer_type ?? "boolean"] : `${String(choices.length)} choices`;
  return (
    <Section
      title="Question"
      summary={summary}
      open={!live}
      changed={changed}
      was={changed && before !== undefined ? <QuestionBody view={before.view} detail={before.detail} live={live} /> : undefined}
      fold={foldKey(node.kind, "question")}
      testId="question"
    >
      <QuestionBody view={view} detail={detail} live={live} />
    </Section>
  );
}
