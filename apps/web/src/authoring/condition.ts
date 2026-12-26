// A5: a `relevant_when` condition as a tree an editor builds clause by clause (ARCHITECTURE,
// Engine > Conditions: a structured predicate tree, a fixed operator set, no parser). Every
// operator is reachable: `all`, `any`, and `not` compose; the leaves compare a decision's
// answer. Which leaves a decision offers is the engine's table for its answer type, and a value
// is picked from what that type holds (a choice, yes or no, a date, an identity), so a type
// mismatch cannot be entered. A condition cannot name a decision in its own node's subtree
// (Invariants): the editor offers those last and marks them, and the engine refuses one at the
// field. Whether the whole condition is too big or has an empty combination is the engine's too
// (condition-problem.ts). Rendering to a sentence is for display and never parsed back.
import { CONDITION_LEAVES, type ConditionLeaf } from "@cairn/client";
import { choiceId, choiceLabel, choiceNamed } from "../status/answer.ts";
import { dateWords } from "../status/when.ts";

import type { AnswerType, GraphNode, Tree } from "./graph.ts";
import { isAncestor, nodesFor } from "./graph.ts";
import type { Condition } from "./fields.ts";
import { nodeTitle } from "../ui/gone.ts";

export type Clause = Condition;
export type Value = boolean | string;

/** A leaf operator: it compares one decision's answer. */
export type Leaf = ConditionLeaf;
/** A combinator: it composes clauses. */
export type Combinator = "all" | "any" | "not";
export type Operator = Leaf | Combinator;

export const COMBINATORS: readonly Combinator[] = ["all", "any", "not"];

/** A5: the leaf operators a decision of `answer` offers (the engine's table). */
export function leavesFor(answer: AnswerType): readonly Leaf[] {
  return CONDITION_LEAVES[answer];
}

/** The words for an operator, as an editor's select shows them. */
export const OPERATOR_WORDS: Record<Operator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  in: "is one of",
  contains: "contains",
  answered: "is answered",
  all: "all of",
  any: "any of",
  not: "not",
};

/** How a decision's values are picked: from its choices, yes or no, a date, an identity, or typed. */
export type ValueInput =
  | { input: "choice"; choices: { id: string; label: string }[] }
  | { input: "boolean" }
  | { input: "date" }
  | { input: "identity" }
  | { input: "text" };

/** A5: what a decision's clause compares against, by its answer type. */
export function valueInput(decision: GraphNode): ValueInput {
  switch (decision.answer_type ?? "boolean") {
    case "single_choice":
    case "multi_choice":
      return { input: "choice", choices: (decision.choices ?? []).map((choice) => ({ id: choiceId(choice), label: choiceLabel(choice) })) };
    case "boolean":
      return { input: "boolean" };
    case "date":
      return { input: "date" };
    case "identity":
    case "identity_list":
      return { input: "identity" };
    case "text":
    case "days": // A days decision takes no value clause: only "is answered".
      return { input: "text" };
  }
}

/** A value the input offers first, so a new clause is complete and well typed from the start. */
export function firstValue(input: ValueInput, today: string, identity: string | undefined): Value {
  switch (input.input) {
    case "choice":
      return input.choices[0]?.id ?? "";
    case "boolean":
      return true;
    case "date":
      return today;
    case "identity":
      return identity ?? "";
    case "text":
      return "";
  }
}

/** Whether `decision` is `node` or inside it: a condition on `node` cannot read it (Invariants). */
export function insideNode(tree: Tree, node: string | undefined, decision: string): boolean {
  return node !== undefined && (decision === node || isAncestor(tree, node, decision));
}

/** The decisions `node`'s condition may name (the engine's table), those outside its own subtree first. */
export function referableDecisions(tree: Tree, node: string | undefined): GraphNode[] {
  const decisions = nodesFor(tree, "relevant_when");
  return [...decisions.filter((each) => !insideNode(tree, node, each.key)), ...decisions.filter((each) => insideNode(tree, node, each.key))];
}

/** The operator a clause uses. */
export function operatorOf(clause: Clause): Operator {
  return Object.keys(clause)[0] as Operator;
}

/** A clause's children: a combinator's operands, none for a leaf. */
export function childrenOfClause(clause: Clause): Clause[] {
  if ("all" in clause) {
    return clause.all;
  }
  if ("any" in clause) {
    return clause.any;
  }
  if ("not" in clause) {
    return [clause.not];
  }
  return [];
}

/** The decision a leaf compares, undefined for a combinator. */
export function decisionOf(clause: Clause): string | undefined {
  if ("answered" in clause) {
    return clause.answered;
  }
  if ("equals" in clause) {
    return clause.equals.decision;
  }
  if ("not_equals" in clause) {
    return clause.not_equals.decision;
  }
  if ("contains" in clause) {
    return clause.contains.decision;
  }
  if ("in" in clause) {
    return clause.in.decision;
  }
  return undefined;
}

/** The values a leaf compares with (none for `answered` and combinators). */
export function valuesOf(clause: Clause): Value[] {
  if ("equals" in clause) {
    return [clause.equals.value];
  }
  if ("not_equals" in clause) {
    return [clause.not_equals.value];
  }
  if ("contains" in clause) {
    return [clause.contains.value];
  }
  if ("in" in clause) {
    return clause.in.values;
  }
  return [];
}

/** A leaf of `operator` on `decision` comparing `values` (the first for a single-value leaf). */
export function leaf(operator: Leaf, decision: string, values: readonly Value[]): Clause {
  const value = values[0] ?? "";
  switch (operator) {
    case "answered":
      return { answered: decision };
    case "equals":
      return { equals: { decision, value } };
    case "not_equals":
      return { not_equals: { decision, value } };
    case "contains":
      return { contains: { decision, value } };
    case "in":
      return { in: { decision, values: values.length === 0 ? [value] : [...values] } };
  }
}

/** A combinator over `children` (`not` takes the first). */
export function combinator(operator: Combinator, children: readonly Clause[]): Clause {
  switch (operator) {
    case "all":
      return { all: [...children] };
    case "any":
      return { any: [...children] };
    case "not":
      return { not: children[0] ?? { all: [] } };
  }
}

/** A path into a condition: the child index at each level. */
export type ClausePath = readonly number[];

/** The clause at `path`. */
export function clauseAt(root: Clause, path: ClausePath): Clause | undefined {
  let clause: Clause | undefined = root;
  for (const index of path) {
    clause = clause === undefined ? undefined : childrenOfClause(clause)[index];
  }
  return clause;
}

/** `root` with the clause at `path` replaced by `next`, or removed when `next` is undefined. */
export function replaceAt(root: Clause, path: ClausePath, next: Clause | undefined): Clause | undefined {
  const [head, ...rest] = path;
  if (head === undefined) {
    return next;
  }
  const children = childrenOfClause(root);
  const child = children[head];
  if (child === undefined) {
    return root;
  }
  const replaced = replaceAt(child, rest, next);
  const kept = children.flatMap((each, index) => (index === head ? (replaced === undefined ? [] : [replaced]) : [each]));
  if ("not" in root) {
    return kept[0] === undefined ? undefined : { not: kept[0] };
  }
  return combinator(operatorOf(root) as Combinator, kept);
}

/** `root` with `clause` added as the last operand of the combinator at `path`. */
export function appendAt(root: Clause, path: ClausePath, clause: Clause): Clause {
  const parent = clauseAt(root, path);
  if (parent === undefined || !("all" in parent || "any" in parent)) {
    return root;
  }
  return replaceAt(root, path, combinator(operatorOf(parent) as Combinator, [...childrenOfClause(parent), clause])) ?? root;
}

/** Every decision a condition names. */
export function decisionsIn(clause: Clause): string[] {
  const own = decisionOf(clause);
  return [...(own === undefined ? [] : [own]), ...childrenOfClause(clause).flatMap(decisionsIn)];
}

/** What a condition's decisions and compared values are called. */
export interface ConditionNames {
  title: (decision: string) => string;
  value: (decision: string, value: Value) => string;
  /** Whether the decision's answer is free text, which a condition reads with "contains the text". */
  text: (decision: string) => boolean;
}

/**
 * The names a condition is read with, over the decisions `lookup` finds: a decision by its
 * title, a compared value as its decision's type says (a choice by its label, yes or no, a date
 * in words, an identity by name), never an id.
 */
export function conditionNames(lookup: (decision: string) => GraphNode | undefined, identity: (key: string) => string): ConditionNames {
  const inputOf = (decision: string) => {
    const node = lookup(decision);
    return node === undefined ? undefined : valueInput(node);
  };
  return {
    title: (decision) => nodeTitle(lookup(decision)?.title),
    text: (decision) => inputOf(decision)?.input === "text",
    value: (decision, value) => {
      if (typeof value === "boolean") {
        return value ? "yes" : "no";
      }
      const input = inputOf(decision);
      switch (input?.input) {
        case "choice":
          return `"${choiceNamed(lookup(decision)?.choices, value)}"`;
        case "identity":
          return identity(value);
        case "date":
          return dateWords(value);
        default:
          return `"${value}"`;
      }
    },
  };
}

/** A list of words in a sentence: `A`, `A or B`, `A, B or C`. */
function orList(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1] ?? ""}`;
}

/** One part of a condition in words: plain text, or a decision mentioned by its title, which a screen may link. */
export type ClausePiece = string | { decision: string; title: string };

/** The text of `pieces`, a decision as its title. */
export function piecesText(pieces: readonly ClausePiece[]): string {
  return pieces.map((piece) => (typeof piece === "string" ? piece : piece.title)).join("");
}

/** What a leaf says after its decision's name (A5): how the answer is compared. */
function leafRest(clause: Clause, decision: string, names: ConditionNames): string {
  const values = valuesOf(clause);
  const said = values.map((value) => names.value(decision, value));
  switch (operatorOf(clause)) {
    case "answered":
      return " has an answer";
    case "equals":
      return ` is ${said.join("")}`;
    case "not_equals":
      return ` is not ${said.join("")}`;
    case "contains":
      return names.text(decision) ? ` contains the text ${said.join("")}` : ` includes ${said.join("")}`;
    default: {
      if (values.length === 1) {
        return ` is ${said.join("")}`;
      }
      if (values.length > 0 && values.every((value) => typeof value === "boolean") && values.includes(true) && values.includes(false)) {
        return " is answered yes or no";
      }
      return ` is one of ${orList(said)}`;
    }
  }
}

/** `parts` one after another, with `separator` between. */
function joined(parts: readonly (readonly ClausePiece[])[], separator: string): ClausePiece[] {
  return parts.flatMap((part, index) => (index === 0 ? [...part] : [separator, ...part]));
}

/** A condition in pieces; a combinator is wrapped in parentheses only where it sits inside another one. */
function clausePieces(clause: Clause, names: ConditionNames, nested: boolean): ClausePiece[] {
  const decision = decisionOf(clause);
  if (decision !== undefined) {
    return ['"', { decision, title: names.title(decision) }, `"${leafRest(clause, decision, names)}`];
  }
  const operator = operatorOf(clause);
  if (operator === "not") {
    return ["not (", ...joined(childrenOfClause(clause).map((child) => clausePieces(child, names, false)), ""), ")"];
  }
  const parts = childrenOfClause(clause).map((child) => clausePieces(child, names, true));
  if (parts.length === 0) {
    return ["(nothing)"];
  }
  const all = joined(parts, operator === "all" ? " and " : " or ");
  return nested && parts.length > 1 ? ["(", ...all, ")"] : all;
}

/** A condition as a sentence, for display only (ARCHITECTURE: rendered, never parsed back): the one place every surface says one. */
export function conditionWords(clause: Clause, names: ConditionNames): string {
  return piecesText(clausePieces(clause, names, false));
}

/**
 * The words after "applies" for a node's condition, in pieces that name each decision by its key:
 * `only if <words>`, or `unless <words>` when the whole condition is a `not`.
 */
export function conditionClausePieces(clause: Clause, names: ConditionNames): ClausePiece[] {
  return "not" in clause ? ["unless ", ...clausePieces(clause.not, names, false)] : ["only if ", ...clausePieces(clause, names, false)];
}

/**
 * The words after "applies" for a node's condition: `only if <words>`, or `unless <words>` when
 * the whole condition is a `not`. Every surface that says when a node applies uses it, so the
 * editor, the inspector, the cards and the lines read alike.
 */
export function conditionClause(clause: Clause, names: ConditionNames): string {
  return piecesText(conditionClausePieces(clause, names));
}
