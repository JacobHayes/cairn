// A5: every operator is reachable, each decision offers exactly the comparisons the engine
// accepts for its answer type (so a type mismatch cannot be entered), and the tree is edited
// clause by clause within its limits.
import type { Schema } from "@cairn/client";
import { beforeAll, describe, expect, it } from "vitest";

import {
  COMBINATORS,
  appendAt,
  combinator,
  conditionClause,
  conditionNames,
  conditionWords,
  decisionsIn,
  firstValue,
  leaf,
  leavesFor,
  referableDecisions,
  replaceAt,
  valueInput,
  type Clause,
  type Leaf,
} from "./condition.ts";
import { ANSWER_TYPES } from "@cairn/client";

import { applyToDraft, seeded } from "./engine.test-support.ts";
import { treeOf, type AnswerType, type GraphNode } from "./graph.ts";

const LEAVES: Leaf[] = ["equals", "not_equals", "in", "contains", "answered"];

const decision = (answer: AnswerType): GraphNode => ({
  key: `n_${answer}`,
  id: answer.replace("_", "-"),
  kind: "decision",
  title: answer,
  prompt: "?",
  answer_type: answer,
  ...(answer === "single_choice" || answer === "multi_choice" ? { choices: ["first", { id: "second", title: "Second" }] } : {}),
});

const subject: GraphNode = { key: "n_subject", id: "subject", kind: "deliverable", title: "Subject" };

describe("leavesFor (A5)", () => {
  let engine: Awaited<ReturnType<typeof seeded>>["engine"];
  let deployment: Schema<"Deployment">;
  beforeAll(async () => {
    const host = await seeded();
    engine = host.engine;
    deployment = host.deployment();
  });

  it("reaches every operator across the answer types", () => {
    const reached = new Set([...ANSWER_TYPES.flatMap((answer) => leavesFor(answer)), ...COMBINATORS]);
    expect([...reached].sort()).toEqual(["all", "answered", "any", "contains", "equals", "in", "not", "not_equals"]);
  });

  it.each(ANSWER_TYPES)("a %s decision offers exactly the comparisons the engine accepts", (answer) => {
    const asked = decision(answer);
    const value = firstValue(valueInput(asked), "2026-10-06", "who_lead");
    for (const operator of LEAVES) {
      const condition = leaf(operator, asked.key, [value]);
      const outcome = applyToDraft(engine, deployment, { nodes: [asked, subject] }, [{ op: "set_node_field", node: subject.key, value: { relevant_when: condition } }]);
      expect([operator, outcome.accepted]).toEqual([operator, leavesFor(answer).includes(operator)]);
    }
  });

  it("picks a value of the decision's type to start", () => {
    expect(firstValue(valueInput(decision("single_choice")), "2026-10-06", undefined)).toBe("first");
    expect(firstValue(valueInput(decision("boolean")), "2026-10-06", undefined)).toBe(true);
    expect(firstValue(valueInput(decision("date")), "2026-10-06", undefined)).toBe("2026-10-06");
  });
});

describe("editing the tree", () => {
  const yes = leaf("equals", "n_boolean", [true]);
  const answered = leaf("answered", "n_text", []);

  it("appends to a combinator and replaces or removes a clause by its path", () => {
    const root = appendAt(combinator("all", [yes]), [], answered);
    expect(root).toEqual({ all: [yes, answered] });
    expect(replaceAt(root, [1], leaf("answered", "n_date", []))).toEqual({ all: [yes, { answered: "n_date" }] });
    expect(replaceAt(root, [0], undefined)).toEqual({ all: [answered] });
    expect(replaceAt({ not: yes }, [0], undefined)).toBeUndefined();
  });

  it("names every decision it reads", () => {
    expect(decisionsIn({ any: [yes, { not: answered }] })).toEqual(["n_boolean", "n_text"]);
  });

  it("is counted by the engine in comparisons, so sixteen comparisons under combinators are sent and a seventeenth is not", async () => {
    const host = await seeded();
    const problem = (clause: Clause): unknown => JSON.parse(host.engine.conditionProblemText(clause));
    const sixteen: Clause = { all: [...Array.from({ length: 8 }, () => yes), { not: { any: Array.from({ length: 8 }, () => yes) } }] };
    expect(problem(sixteen)).toBeNull();
    expect(problem({ all: [sixteen, yes] })).toEqual({ too_large: { limit: "condition_clause_count_max", count: 17 } });
    expect(problem({ any: [] })).toBe("empty_combination");
    // A list of values past its limit does not read as a clause: it is a problem to show, not a failed check.
    expect(problem(leaf("in", "n_text", Array.from({ length: 101 }, (_, at) => `v${String(at)}`)))).toHaveProperty("unreadable");
  });

  it("offers a decision inside the node's own subtree last and marked, for the engine to refuse (Invariants)", () => {
    const group: GraphNode = { key: "n_group", id: "group", kind: "group", title: "Group" };
    const inside = { ...decision("boolean"), parent: "n_group" };
    const outside = decision("text");
    const tree = treeOf({ nodes: [group, inside, outside] });
    expect(referableDecisions(tree, "n_group").map((node) => node.key)).toEqual([outside.key, inside.key]);
    expect(referableDecisions(tree, undefined).map((node) => node.key).sort()).toEqual([inside.key, outside.key].sort());
  });
});

describe("conditionWords and conditionClause (A5)", () => {
  const decisions: GraphNode[] = ANSWER_TYPES.map((answer) => ({ ...decision(answer), title: "D" }));
  const nodes = new Map(decisions.map((node) => [node.answer_type ?? "boolean", node]));
  const nameOf = (answer: AnswerType) => conditionNames((key) => (key === `n_${answer}` ? nodes.get(answer) : undefined), (key) => (key === "who_lead" ? "Lead Person" : key));
  const said = (answer: AnswerType, clause: Clause) => conditionWords(clause, nameOf(answer));
  /** Each leaf the engine accepts for an answer type, said with the first value the editor offers: a new operator or answer type fails here until it has words. */
  const WORDS: Record<string, string> = {
    "boolean:equals": '"D" is yes',
    "boolean:not_equals": '"D" is not yes',
    "boolean:in": '"D" is yes',
    "boolean:answered": '"D" has an answer',
    "single_choice:equals": '"D" is "first"',
    "single_choice:not_equals": '"D" is not "first"',
    "single_choice:in": '"D" is "first"',
    "single_choice:answered": '"D" has an answer',
    "multi_choice:contains": '"D" includes "first"',
    "multi_choice:answered": '"D" has an answer',
    "text:equals": '"D" is "abc"',
    "text:not_equals": '"D" is not "abc"',
    "text:in": '"D" is "abc"',
    "text:contains": '"D" contains the text "abc"',
    "text:answered": '"D" has an answer',
    "date:equals": '"D" is Oct 6, 2026',
    "date:not_equals": '"D" is not Oct 6, 2026',
    "date:in": '"D" is Oct 6, 2026',
    "date:answered": '"D" has an answer',
    "identity:equals": '"D" is Lead Person',
    "identity:not_equals": '"D" is not Lead Person',
    "identity:in": '"D" is Lead Person',
    "identity:answered": '"D" has an answer',
    "identity_list:contains": '"D" includes Lead Person',
    "identity_list:answered": '"D" has an answer',
    "days:answered": '"D" has an answer',
  };
  const cases = ANSWER_TYPES.flatMap((answer) => leavesFor(answer).map((operator) => ({ answer, operator, id: `${answer}:${operator}` })));

  it.each(cases)("says $id with a decision's name in quotes and the value as its type is written", ({ answer, operator, id }) => {
    const asked = decisions.find((node) => node.answer_type === answer) ?? subject;
    const clause = leaf(operator, asked.key, [answer === "text" ? "abc" : firstValue(valueInput(asked), "2026-10-06", "who_lead")]);
    expect(said(answer, clause)).toBe(WORDS[id]);
  });

  it("lists several values, and says a yes-or-no list as what it is", () => {
    expect(said("single_choice", leaf("in", "n_single_choice", ["first", "second", "third"]))).toBe('"D" is one of "first", "Second" or "third"');
    expect(said("single_choice", leaf("in", "n_single_choice", ["first", "second"]))).toBe('"D" is one of "first" or "Second"');
    expect(said("boolean", leaf("in", "n_boolean", [true, false]))).toBe('"D" is answered yes or no');
  });

  it("parenthesises a combinator only inside another one, and reads a top-level not as unless", () => {
    const [yes, no] = [leaf("equals", "n_boolean", [true]), leaf("equals", "n_boolean", [false])];
    const names = nameOf("boolean");
    expect(conditionWords(combinator("all", [yes, no]), names)).toBe('"D" is yes and "D" is no');
    expect(conditionWords(combinator("any", [yes, combinator("all", [yes, no])]), names)).toBe('"D" is yes or ("D" is yes and "D" is no)');
    expect(conditionWords(combinator("all", [yes, combinator("not", [no])]), names)).toBe('"D" is yes and not ("D" is no)');
    expect(conditionClause(yes, names)).toBe('only if "D" is yes');
    expect(conditionClause(combinator("any", [yes, no]), names)).toBe('only if "D" is yes or "D" is no');
    expect(conditionClause(combinator("not", [yes]), names)).toBe('unless "D" is yes');
    expect(conditionClause(combinator("all", [combinator("not", [yes]), no]), names)).toBe('only if not ("D" is yes) and "D" is no');
  });
});
