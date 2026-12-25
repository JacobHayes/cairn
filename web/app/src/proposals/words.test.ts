// A proposal's changes in words (C14): a person reads titles, labels, yes or no and dates,
// never an id, a key or a field's internal name.
import { describe, expect, it } from "vitest";

import { conditionWords } from "../authoring/condition.ts";
import type { Graph, Mutation } from "../authoring/graph.ts";
import { mutationWords, namesOf, outlineWords } from "./words.ts";

const graph: Graph = {
  nodes: [
    { key: "n_who", id: "who", kind: "decision", title: "Who runs testing?", answer_type: "single_choice", choices: [{ id: "partner_team", title: "Partner" }, "ours"] },
    { key: "n_ok", id: "ok", kind: "decision", title: "Approved?", answer_type: "boolean" },
    { key: "n_test", id: "test", kind: "task", title: "Run the tests", checklist: [{ id: "load", title: "Load test" }] },
  ],
} as Graph;

const names = namesOf([graph], { revision: 1, identities: [{ key: "who_ann", name: "Ann" }] });

describe("mutationWords", () => {
  const cases: [string, Mutation, string[], string[]][] = [
    ["a choice by its label", { op: "answer", decision: "n_who", value: { single_choice: "partner_team" } }, ["Who runs testing?", "Partner"], ["partner_team"]],
    ["a boolean as yes or no", { op: "answer", decision: "n_ok", value: { boolean: true } }, ["Approved?", "yes"], ["true"]],
    ["a pin as a date in words", { op: "set_pin", node: "n_test", date: "2026-11-25" }, ["Run the tests", "Nov 25"], ["2026-11-25"]],
    ["a rule by what it is", { op: "set_node_field", node: "n_test", value: { due_by: { offset: 3 } } }, ["Run the tests", "due"], ["due_by"]],
    ["one day of estimate as a day", { op: "set_node_field", node: "n_test", value: { estimate: 1 } }, ["Run the tests", "to 1 day"], ["1 days"]],
    ["a tick by its item's title", { op: "set_ticked", node: "n_test", item: "load", ticked: true }, ["Run the tests", "Load test"], ["load\""]],
    ["an identity only in one journey", { op: "edit_identity", identity: { key: "who_ann", name: "Ann", journey: "j_one" } }, ["Ann", "only in one journey"], ["j_one", "shared"]],
    ["an identity shared", { op: "edit_identity", identity: { key: "who_ann", name: "Ann" } }, ["Ann", "shared across journeys"], ["kept"]],
    ["a transition as a verb", { op: "transition", node: "n_test", transition: "complete" }, ["Complete", "Run the tests"], []],
  ];
  it.each(cases)("says %s", (_, mutation, shown, hidden) => {
    const words = mutationWords(mutation, names);
    for (const part of shown) {
      expect(words).toContain(part);
    }
    for (const part of hidden) {
      expect(words).not.toContain(part);
    }
  });

  it("says which checklist items only a person ticks, so a change of the mark is visible", () => {
    const words = mutationWords({ op: "set_node_field", node: "n_test", value: { checklist: [{ id: "load", title: "Load test", by_person: true }, { id: "docs", title: "Runbook" }] } }, names);
    expect(words).toContain('"Load test" (only a person ticks it), "Runbook"');
  });

  it("names the journey's start as a rule's source, never as a removed item", () => {
    const words = mutationWords({ op: "set_node_field", node: "n_test", value: { due_by: { after: "journey.created_at", offset: 3 } } }, names);
    expect(words).toContain("journey's start");
    expect(words).not.toContain("removed");
  });

  it("says a condition with the decision's title and the choice's label", () => {
    const words = mutationWords({ op: "set_node_field", node: "n_test", value: { relevant_when: { equals: { decision: "n_who", value: "partner_team" } } } }, names);
    expect(words).toContain("Who runs testing?");
    expect(words).toContain("Partner");
    expect(words).not.toContain("partner_team");
  });

  it("names a renamed node by its before title rather than its after title, while still naming added nodes", () => {
    const before: Graph = { nodes: [{ key: "n_plan_review", id: "plan-review", kind: "action", title: "Review the plan" }] };
    const after: Graph = {
      nodes: [
        { key: "n_plan_review", id: "plan-review", kind: "action", title: "Review the plan with the team" },
        { key: "n_extra", id: "extra", kind: "action", title: "Follow up" },
      ],
    };
    const both = namesOf([before, after], { revision: 1 });
    expect(mutationWords({ op: "set_node_field", node: "n_plan_review", value: { title: "Review the plan with the team" } }, both)).toBe(
      'Set the title of "Review the plan" to "Review the plan with the team"',
    );
    expect(mutationWords({ op: "set_node_field", node: "n_extra", value: { estimate: 2 } }, both)).toBe('Set the estimate of "Follow up" to 2 days');
  });
});

describe("mutationWords (role includes)", () => {
  it("describes role includes added and removed on edit_role", () => {
    const before: Graph = {
      nodes: [],
      roles: [
        { key: "r_hm", id: "hiring_manager", title: "Hiring manager" },
        { key: "r_panel", id: "panel", title: "Interview panel", multi: true },
        { key: "r_team", id: "hiring_team", title: "Hiring team", multi: true, includes: ["r_hm"] },
      ],
    };
    const roleNames = namesOf([before], { revision: 1 });
    expect(
      mutationWords(
        { op: "edit_role", role: { key: "r_team", id: "hiring_team", title: "Hiring team", multi: true, includes: ["r_hm", "r_panel"] } },
        roleNames,
      ),
    ).toBe('"Hiring team" now includes Interview panel');
    expect(
      mutationWords(
        { op: "edit_role", role: { key: "r_team", id: "hiring_team", title: "Hiring team", multi: true } },
        roleNames,
      ),
    ).toBe('"Hiring team" no longer includes Hiring manager');
    expect(
      mutationWords(
        { op: "edit_role", role: { key: "r_team", id: "hiring_team", title: "Hiring team", multi: true, includes: ["r_panel"] } },
        roleNames,
      ),
    ).toBe('"Hiring team" now includes Interview panel and no longer includes Hiring manager');
  });
});

describe("conditionWords", () => {
  it("names each compared value of a combined condition by its decision's choices", () => {
    const words = conditionWords({ any: [{ equals: { decision: "n_who", value: "partner_team" } }, { not_equals: { decision: "n_ok", value: false } }] }, names.condition);
    expect(words).toContain("Partner");
    expect(words).toContain("is not no");
    expect(words).not.toContain("partner_team");
    expect(words).not.toContain("false");
  });
});

describe("outlineWords (C14)", () => {
  it("names each count the outline holds and none it does not", () => {
    const words = outlineWords({ nodes_added: 3, requirements_removed: 1 });
    expect(words).toContain("3");
    expect(words).toContain("1");
    expect(words).not.toContain("changes");
  });

  it("says a proposal with nothing in it changes nothing, whatever it is asked for twice", () => {
    expect(outlineWords({})).toBe(outlineWords({ nodes_added: 0 }));
    expect(outlineWords({})).not.toBe(outlineWords({ nodes_added: 1 }));
  });

  it("says what an applied proposal did, and what a discarded one would have done", () => {
    const outline = { facts: [{ fact: "creates_route" as const }], nodes_added: 2, requirements_removed: 1 };
    expect(outlineWords(outline)).toBe("Creates the route, adds 2 nodes and removes 1 requirement.");
    expect(outlineWords(outline, "done")).toBe("Created the route, added 2 nodes and removed 1 requirement.");
    expect(outlineWords(outline, "undone")).toBe("Would have created the route, added 2 nodes and removed 1 requirement.");
    expect(outlineWords({}, "undone")).toBe("Would have changed nothing.");
  });

  it("says a restore in each tense", () => {
    const outline = { facts: [{ fact: "restores_route" as const }] };
    expect(outlineWords(outline)).toBe("Restores the route.");
    expect(outlineWords(outline, "done")).toBe("Restored the route.");
  });

  it("puts a lifecycle fact first, before the nodes", () => {
    const words = outlineWords({ facts: [{ fact: "retires_route" }], nodes_added: 1 });
    expect(words.indexOf("retires")).toBeLessThan(words.indexOf("1"));
  });
});
