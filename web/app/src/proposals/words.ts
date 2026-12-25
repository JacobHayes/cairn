// What a proposal's items and mutations say to a reviewer (C14): each in a line of plain
// words, naming nodes, roles, and kinds by title where the graph holds them.
import type { Schema } from "@cairn/client";

import { conditionNames, conditionWords, type Clause, type ConditionNames } from "../authoring/condition.ts";
import { ruleWords } from "../authoring/dates.ts";
import type { Graph, GraphNode, Mutation } from "../authoring/graph.ts";
import { answerWords, choiceNamed, choiceLabel } from "../status/answer.ts";
import { SNOOZE_NODE_TAIL } from "../status/snooze.ts";
import { dateWords, daysWords } from "../status/when.ts";
import { fieldWords, upperFirst } from "../status/words.ts";
import { ITEM_GONE, nodeTitle } from "../ui/gone.ts";
import type { ReviewItem } from "./model.ts";
import { plural } from "../ui/words.ts";
import { moveOf } from "../detail/model.ts";
import { identityNamed, kindNamed, roleNamed, type Slot } from "../detail/sections.tsx";
import type { Deployment } from "../data/host.ts";

/** Names by key over the graphs a review shows (before and after), falling back to words for what is gone. */
export interface Names {
  node: (key: string) => string;
  /** A checklist item of node `node` by its title. */
  item: (node: string, id: string) => string;
  role: (key: string) => string;
  /** The roles `key` included before the proposal, when known. */
  roleIncludes?: ((key: string) => readonly string[]) | undefined;
  kind: (key: string) => string;
  identity: (key: string) => string;
  /** What an answer to `decision` calls its choice `id`. */
  choice: (decision: string, id: string) => string;
  /** What a condition calls its decisions and the values it compares. */
  condition: ConditionNames;
  /** A date in words, in the year of today when it is known. */
  date: (date: string) => string;
}

/** Names from `graphs` (the earlier one wins, so `before` titles take precedence over renames in `after`) and the deployment's identities, through its merges. */
export function namesOf(graphs: (Graph | null | undefined)[], deployment: Deployment, today?: string): Names {
  const nodes = new Map<string, GraphNode>();
  const roles = new Map<string, Slot & { includes?: readonly string[] | undefined }>();
  const kinds = new Map<string, Slot>();
  for (const graph of graphs) {
    for (const node of graph?.nodes ?? []) {
      if (!nodes.has(node.key)) {
        nodes.set(node.key, node);
      }
    }
    for (const role of graph?.roles ?? []) {
      if (!roles.has(role.key)) {
        roles.set(role.key, role);
      }
    }
    for (const kind of graph?.participation_kinds ?? []) {
      if (!kinds.has(kind.key)) {
        kinds.set(kind.key, kind);
      }
    }
  }
  const identity = (key: string) => identityNamed(deployment, key);
  return {
    node: (key) => nodeTitle(nodes.get(key)?.title),
    item: (node, id) => {
      for (const graph of graphs) {
        const found = graph?.nodes?.find((each) => each.key === node)?.checklist?.find((item) => item.id === id)?.title;
        if (found !== undefined) {
          return found;
        }
      }
      return ITEM_GONE;
    },
    role: (key) => roleNamed([...roles.values()], key),
    roleIncludes: (key) => roles.get(key)?.includes ?? [],
    kind: (key) => kindNamed([...kinds.values()], key),
    identity,
    choice: (decision, id) => {
      for (const graph of graphs) {
        const choices = graph?.nodes?.find((each) => each.key === decision)?.choices;
        if (choices !== undefined) {
          const matched = choiceNamed(choices, id);
          if (matched !== id) {
            return matched;
          }
        }
      }
      return choiceNamed(nodes.get(decision)?.choices, id);
    },
    condition: conditionNames((decision) => nodes.get(decision), identity),
    date: (date) => dateWords(date, today),
  };
}

const quoted = (text: string) => `"${text}"`;

/** A reason's first line, cut to fit a sentence. */
const briefly = (text: string) => {
  const [line = ""] = text.split("\n");
  return line.length > 80 ? `${line.slice(0, 80)}...` : line;
};

/** A field's value as people read it: a condition, a date rule, a node, a role or the choices in words, anything else as written. */
export function fieldValueWords(field: string, value: unknown, names: Names): string {
  if (value === null || value === undefined) {
    return "nothing";
  }
  switch (field) {
    case "relevant_when":
      return conditionWords(value as Clause, names.condition);
    case "due_by":
    case "not_before":
      return ruleWords(value, (source) => names.node(source));
    case "parent":
    case "feeds_milestone":
    case "feeds_estimate":
      return typeof value === "string" ? quoted(names.node(value)) : JSON.stringify(value);
    case "fills_role":
      return typeof value === "string" ? quoted(names.role(value)) : JSON.stringify(value);
    case "choices":
      return Array.isArray(value) ? value.map((choice: Parameters<typeof choiceLabel>[0]) => quoted(choiceLabel(choice))).join(", ") : JSON.stringify(value);
    case "checklist":
      return Array.isArray(value) ? (value.length === 0 ? "no items" : value.map((item: { title: string; by_person?: boolean }) => `${quoted(item.title)}${item.by_person === true ? " (only a person ticks it)" : ""}`).join(", ")) : JSON.stringify(value);
    default:
      return typeof value === "boolean" ? (value ? "yes" : "no") : typeof value === "string" ? quoted(value) : typeof value === "number" ? String(value) : JSON.stringify(value);
  }
}

/** The one field a field value sets, and the value. */
function fieldOf(value: Record<string, unknown>): [string, unknown] {
  const [entry] = Object.entries(value);
  return entry ?? ["field", undefined];
}

/** A node's field set to a value, in words. */
function fieldSetWords(node: string, set: Record<string, unknown>, names: Names): string {
  const [field, value] = fieldOf(set);
  if (field === "estimate" && typeof value === "number") {
    return `Set the estimate of ${node} to ${daysWords(value)}`;
  }
  return `Set the ${fieldWords(field)} of ${node} to ${fieldValueWords(field, value, names)}`;
}

function editRoleWords(role: { key: string; id: string; title?: string | null | undefined; includes?: readonly string[] | undefined }, names: Names): string {
  const label = quoted(role.title ?? role.id);
  const before = new Set(names.roleIncludes?.(role.key) ?? []);
  const after = new Set(role.includes ?? []);
  const added = [...after].filter((key) => !before.has(key));
  const removed = [...before].filter((key) => !after.has(key));
  if (added.length > 0 && removed.length === 0) {
    return `${label} now includes ${added.map((key) => names.role(key)).join(", ")}`;
  }
  if (removed.length > 0 && added.length === 0) {
    return `${label} no longer includes ${removed.map((key) => names.role(key)).join(", ")}`;
  }
  if (added.length > 0 && removed.length > 0) {
    return `${label} now includes ${added.map((key) => names.role(key)).join(", ")} and no longer includes ${removed.map((key) => names.role(key)).join(", ")}`;
  }
  return `Change the role ${label}`;
}

/** C14: one mutation in words. */
export function mutationWords(mutation: Mutation, names: Names): string {
  const node = (key: string) => quoted(names.node(key));
  switch (mutation.op) {
    case "add_node": {
      const parent = mutation.node.parent;
      return `Add the ${mutation.node.kind} ${quoted(mutation.node.title)}${parent == null ? " at the top level" : ` under ${node(parent)}`}`;
    }
    case "set_node_field":
      return fieldSetWords(node(mutation.node), mutation.value, names);
    case "replace_node":
      return `Replace ${node(mutation.node.key)} whole`;
    case "remove_node": {
      const beneath = (mutation.removal.descendants ?? []).length;
      return `Remove ${node(mutation.removal.node)}${beneath === 0 ? "" : ` and the ${String(beneath)} beneath it`}`;
    }
    case "add_edge":
      return `${node(mutation.edge.node)} requires ${node(mutation.edge.requires)}`;
    case "remove_edge":
      return `Drop the requirement of ${node(mutation.edge.node)} on ${node(mutation.edge.requires)}`;
    case "answer": {
      const value = answerWords(mutation.value, { choice: (id) => names.choice(mutation.decision, id), identity: (key) => names.identity(key), date: names.date });
      return `Answer ${node(mutation.decision)}: ${value}${mutation.rationale == null ? "" : `, because ${quoted(briefly(mutation.rationale))}`}`;
    }
    case "set_pin":
      return `Pin ${node(mutation.node)} to ${names.date(mutation.date)}`;
    case "shift_pin": {
      const days = mutation.offset_days;
      return `Move the pin on ${node(mutation.node)} ${daysWords(Math.abs(days))} ${days < 0 ? "earlier" : "later"}`;
    }
    case "clear_pin":
      return `Unpin ${node(mutation.node)}`;
    case "transition": {
      const move = moveOf(mutation.transition);
      return move === "mark_done" ? `Mark ${node(mutation.node)} done` : `${upperFirst(move)} ${node(mutation.node)}`;
    }
    case "snooze":
      return `Snooze ${node(mutation.node)} until ${"date" in mutation.until ? names.date(mutation.until.date) : `${node(mutation.until.node)}${SNOOZE_NODE_TAIL}`}`;
    case "unsnooze":
      return `Wake ${node(mutation.node)}`;
    case "set_ticked":
      return `${mutation.ticked ? "Tick" : "Untick"} ${quoted(names.item(mutation.node, mutation.item))} on ${node(mutation.node)}`;
    case "set_atomic":
      return mutation.atomic ? `Mark ${node(mutation.node)} atomic` : `${node(mutation.node)} needs breaking down`;
    case "set_participation":
      return `Set the ${names.kind(mutation.kind)} of ${node(mutation.node)}`;
    case "clear_participation":
      return `Clear the ${names.kind(mutation.kind)} of ${node(mutation.node)}`;
    case "add_role": {
      const label = quoted(mutation.role.title ?? mutation.role.id);
      const included = mutation.role.includes ?? [];
      return included.length === 0
        ? `Add the role ${label}`
        : `Add the role ${label}, including ${included.map((key) => names.role(key)).join(", ")}`;
    }
    case "edit_role":
      return editRoleWords(mutation.role, names);
    case "remove_role":
      return `Remove the role ${quoted(names.role(mutation.role))}`;
    case "insert_route": {
      const parent = mutation.parent;
      const left = (mutation.omit ?? []).length;
      return `Insert the route ${mutation.route.route} version ${String(mutation.route.version)}${parent == null ? " at the top level" : ` under ${node(parent)}`}${left === 0 ? "" : `, leaving ${plural(left, "step")} out`}`;
    }
    case "edit_identity":
      return `Edit ${quoted(names.identity(mutation.identity.key))}, ${mutation.identity.journey == null ? "shared across journeys" : "only in one journey"}`;
    default:
      return `${mutation.op.replaceAll("_", " ")}${"node" in mutation && typeof mutation.node === "string" ? ` on ${node(mutation.node)}` : ""}`;
  }
}

/** C14: a review item's heading. */
export function itemHeading(item: ReviewItem, names: Names): string {
  switch (item.item) {
    case "participation":
      return `Who stands in for ${quoted(names.identity(item.identity))} in the route`;
    case "exclusion":
      return quoted(names.node(item.node));
    case "cascade":
      return `Removal of ${quoted(names.node(item.removal.node))}`;
    case "violation":
      return "Violation";
    case "saved_from":
      return "Saved from a journey";
  }
}


type Outline = Schema<"ProposalOutline">;
type OutlineFact = Schema<"OutlineFact">;

/** When an outline is told: what the proposal does (`now`), what it did once applied (`done`), or what it would have done had it not been discarded (`undone`). */
export type Tense = "now" | "done" | "undone";

/** The verbs an outline uses, each with its present and past form (a sentence of a discarded proposal says "would have" once, before them all). */
const VERBS = {
  add: ["adds", "added"],
  change: ["changes", "changed"],
  remove: ["removes", "removed"],
  create: ["creates", "created"],
  edit: ["edits", "edited"],
  set: ["sets", "set"],
  retire: ["retires", "retired"],
  restore: ["restores", "restored"],
  insert: ["inserts", "inserted"],
  merge: ["merges", "merged"],
  delete: ["deletes", "deleted"],
  adjust: ["adjusts", "adjusted"],
} as const;

type Verb = keyof typeof VERBS;
type Say = (verb: Verb) => string;

function sayIn(tense: Tense): Say {
  return (verb) => VERBS[verb][tense === "now" ? 0 : 1];
}

/** One header or lifecycle fact of a proposal's outline, as a phrase that follows "It". */
function factWords(fact: OutlineFact, say: Say): string {
  switch (fact.fact) {
    case "creates_journey":
      return `${say("create")} the journey`;
    case "edits_journey":
      return `${say("edit")} the journey`;
    case "sets_journey_status":
      return `${say("set")} the journey to ${fact.status}`;
    case "creates_route":
      return `${say("create")} the route`;
    case "edits_route":
      return `${say("edit")} the route`;
    case "retires_route":
      return `${say("retire")} the route`;
    case "restores_route":
      return `${say("restore")} the route`;
    case "inserts_route":
      return `${say("insert")} a route`;
  }
}

const counted = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`;

/**
 * C14: what a proposal changes, in one sentence, from the outline the engine worked out of its
 * mutations (the listing's and the preview's are the same value): its header and lifecycle facts
 * first, then the nodes, requirements and identities it names. "Creates the route and adds 1 node."
 * Once the proposal is over it says what was done ("Created the route and added 1 node.") or what
 * a discarded one would have done ("Would have created the route and added 1 node.").
 */
export function outlineWords(outline: Outline, tense: Tense = "now"): string {
  const say = sayIn(tense);
  const phrases = [
    ...(outline.facts ?? []).map((fact) => factWords(fact, say)),
    ...(outline.nodes_added ? [`${say("add")} ${counted(outline.nodes_added, "node", "nodes")}`] : []),
    ...(outline.nodes_changed ? [`${say("change")} ${counted(outline.nodes_changed, "node", "nodes")}`] : []),
    ...(outline.nodes_removed ? [`${say("remove")} ${counted(outline.nodes_removed, "node", "nodes")}`] : []),
    ...(outline.requirements_added ? [`${say("add")} ${counted(outline.requirements_added, "requirement", "requirements")}`] : []),
    ...(outline.requirements_removed ? [`${say("remove")} ${counted(outline.requirements_removed, "requirement", "requirements")}`] : []),
    ...(outline.identities_created ? [`${say("create")} ${counted(outline.identities_created, "identity", "identities")}`] : []),
    ...(outline.identities_edited ? [`${say("edit")} ${counted(outline.identities_edited, "identity", "identities")}`] : []),
    ...(outline.identities_merged ? [`${say("merge")} ${counted(outline.identities_merged, "identity", "identities")}`] : []),
    ...(outline.identities_deleted ? [`${say("delete")} ${counted(outline.identities_deleted, "identity", "identities")}`] : []),
    ...(outline.journeys_deleted ? [`${say("delete")} ${counted(outline.journeys_deleted, "journey", "journeys")}`] : []),
    ...(outline.routes_deleted ? [`${say("delete")} ${counted(outline.routes_deleted, "route", "routes")}`] : []),
    ...(outline.other ? [`${say("adjust")} roles, kinds or defaults`] : []),
  ];
  const would = tense === "undone" ? "would have " : "";
  const [last, ...rest] = [...(phrases.length === 0 ? [`${say("change")} nothing`] : phrases)].reverse();
  const joined = `${would}${rest.length === 0 ? (last ?? "") : `${rest.reverse().join(", ")} and ${last ?? ""}`}`;
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`;
}
