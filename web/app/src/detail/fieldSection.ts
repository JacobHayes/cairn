// C8, C14: the one mapping from every authored node field and journey state key to the
// unified NodePanel section that displays it. Under a proposal layer, any fold whose mapped
// fields or state differ between `before` and `after` shows a Changed badge, starts open,
// and renders a muted Was block using the same section body over `before`.
import type { NODE_FIELDS, Schema } from "@cairn/client";

type AnswerType = Schema<"AnswerType">;
type NodeField = (typeof NODE_FIELDS)[number];

import { stateOf } from "../proposals/model.ts";
import { nodeDetail, nodeOf, type Ready } from "./model.ts";

/** Every section of the unified `NodePanel`. */
export type SectionId =
  | "header"
  | "lead"
  | "question"
  | "applies"
  | "contents"
  | "connections"
  | "checklist"
  | "guidance"
  | "dates"
  | "effort"
  | "people"
  | "notes"
  | "details";

/** Every authored node field mapped to the section that renders it. */
export type MappedNodeField = NodeField | "answer_type" | "kind" | "requires" | "resources" | "participations";

export const fieldSection: Record<MappedNodeField, SectionId> = {
  id: "header",
  kind: "header",
  parent: "header",
  title: "header",
  description: "lead",
  prompt: "question",
  help: "question",
  answer_type: "question",
  choices: "question",
  fills_role: "question",
  feeds_milestone: "question",
  feeds_estimate: "question",
  relevant_when: "applies",
  placeholder: "contents",
  includes: "contents",
  requires: "connections",
  checklist: "checklist",
  requires_checklist: "checklist",
  requires_artifact: "checklist",
  requires_note: "checklist",
  resources: "guidance",
  due_by: "dates",
  not_before: "dates",
  final: "dates",
  auto_done: "dates",
  estimate: "effort",
  weight: "effort",
  participations: "people",
};

/** Journey state keys (`stateOf`) mapped to the section that renders them. */
export const stateSection: Record<string, SectionId> = {
  nodes: "header",
  answers: "question",
  rationales: "question",
  overrides: "applies",
  pins: "dates",
  snoozes: "header",
  ticks: "checklist",
};

/** Plain words for each decision answer type (Question fold). */
export const ANSWER_TYPE_WORDS: Record<AnswerType, string> = {
  boolean: "Yes or no",
  single_choice: "One of",
  multi_choice: "Any of",
  text: "Text",
  date: "A date",
  days: "Days",
  identity: "A person",
  identity_list: "People",
};

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Direct dependents of `nodeKey` in `view` (nodes whose `requires` lists `nodeKey`). */
export function directDependents(view: Ready, nodeKey: string): string[] {
  return (view.journey.graph.nodes ?? [])
    .filter((other) => (other.requires ?? []).includes(nodeKey))
    .map((other) => other.key);
}

/** Which sections of `nodeKey` differ between `before` and `after`. Empty for added or removed nodes. */
export function changedSections(before: Ready | undefined, after: Ready, nodeKey: string): ReadonlySet<SectionId> {
  const changed = new Set<SectionId>();
  if (before === undefined) {
    return changed;
  }
  const wasNode = nodeOf(before, nodeKey);
  const nowNode = nodeOf(after, nodeKey);
  if (wasNode === undefined || nowNode === undefined) {
    return changed;
  }
  for (const field of new Set([...Object.keys(wasNode), ...Object.keys(nowNode)])) {
    if (field === "key") {
      continue;
    }
    if (!sameValue((wasNode as Record<string, unknown>)[field], (nowNode as Record<string, unknown>)[field])) {
      const section = (fieldSection as Partial<Record<string, SectionId>>)[field];
      if (section !== undefined) {
        changed.add(section);
      }
    }
  }
  const stateWas = stateOf(before.journey.graph, nodeKey);
  const stateNow = stateOf(after.journey.graph, nodeKey);
  for (const key of new Set([...Object.keys(stateWas), ...Object.keys(stateNow)])) {
    if (!sameValue(stateWas[key], stateNow[key])) {
      const section = stateSection[key];
      if (section !== undefined) {
        changed.add(section);
      }
      if (key === "nodes") {
        const wasRec = stateWas[key] as { started_on?: string; finished_on?: string } | undefined;
        const nowRec = stateNow[key] as { started_on?: string; finished_on?: string } | undefined;
        if (!sameValue(wasRec?.started_on, nowRec?.started_on) || !sameValue(wasRec?.finished_on, nowRec?.finished_on)) {
          changed.add("dates");
        }
      }
    }
  }
  // Also catch structural changes on related nodes that surface in this node's folds.
  const wasDetail = nodeDetail(before, nodeKey);
  const nowDetail = nodeDetail(after, nodeKey);
  if (wasDetail !== undefined && nowDetail !== undefined) {
    if (!sameValue(wasDetail.children.map((c) => c.key), nowDetail.children.map((c) => c.key))) {
      changed.add("contents");
    }
    if (!sameValue(directDependents(before, nodeKey), directDependents(after, nodeKey))) {
      changed.add("connections");
    }
    if (!sameValue(wasDetail.derived.dates.links, nowDetail.derived.dates.links)) {
      changed.add("dates");
    }
    if (!sameValue(wasDetail.derived.dates.estimate, nowDetail.derived.dates.estimate)) {
      changed.add("effort");
    }
  }
  return changed;
}
