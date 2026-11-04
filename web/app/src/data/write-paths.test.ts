// H5, H6: a stale write that cannot be rebased is rejected once and sent no more, the edit keys
// name only the control and what it is about, and an authoring write to a route's proposal names
// the proposal revision its form captured. How a refusal is held, listed and dropped is the edit
// manager's (edit-manager.test.ts).
import { describe, expect, it } from "vitest";

import { authorCommand, authorEdit } from "../authoring/write.ts";
import type { Authored } from "../authoring/target.ts";
import { nodeEdit } from "../detail/write.ts";
import { proposalCommand } from "../proposals/write.ts";
import { aboutOf, problemsOf, submitWrite, type Sent } from "./edit-manager.ts";
import { idOf } from "./edit-command.ts";
import { startRoot } from "./edits.test-support.ts";
import { FakeHost } from "./fake.test-support.ts";

const authored = { target: { journey: "j_one" } } as Authored;

const sentOf = (id: string): Sent => {
  const command = proposalCommand({ op: "apply", destination: { journey: "j_one" }, proposal: "pr_one", request: { reviewed_revision: 4 } }, id);
  return { id: idOf(command), command, about: aboutOf("proposal:pr_one", "Draft the plan", "/at/proposal:pr_one") };
};

describe("a stale write that cannot be rebased", () => {
  it("is rejected once for a proposal, even where a patch would be rebased on the new revision, and is sent no more", async () => {
    const host = new FakeHost();
    const { edits, writes } = await startRoot({ host });
    host.proposed = [{ outcome: "rejected", rejection: { rejection: "stale", conflicts: [{ of: { proposal: "pr_one" }, expected: 4, current: 5 }], intervening: [] } }];
    await submitWrite(edits, sentOf("p_a"));
    expect(host.called).toEqual(["apply"]);
    expect(problemsOf(writes(), false).map((problem) => problem.kind)).toEqual(["conflict"]);
  });
});

describe("the edit keys", () => {
  it("name only the control and what it is about, so a control that is shown again finds its write", () => {
    expect(nodeEdit("j_one", "title:n_a")).not.toBe(nodeEdit("j_two", "title:n_a"));
    expect(nodeEdit("j_one", "title:n_a")).not.toBe(nodeEdit("j_one", "title:n_b"));
    expect(authorEdit(authored, "edges:n_a")).toBe(authorEdit({ target: { journey: "j_one" } } as Authored, "edges:n_a"));
    expect(authorEdit(authored, "edges:n_a")).not.toBe(authorEdit({ target: { route: "j_one" } } as Authored, "edges:n_a"));
  });
});

describe("an authoring write to a route's proposal", () => {
  const proposed = { target: { route: "r_one" }, revision: 3, proposal: { id: "pr_one", revision: 7 } } as Authored;
  const rename = [{ op: "set_node_field" as const, node: "n_a", value: { title: "Renamed" } }];

  it("names the proposal revision its form captured, not the one held when it is sent", () => {
    expect(authorCommand(proposed, rename, { revision: 3, proposal: 5 })).toMatchObject({ proposal: "pr_one", proposalRevision: 5 });
  });

  it("names the revision held when nothing was captured", () => {
    expect(authorCommand(proposed, rename, { revision: 3 })).toMatchObject({ proposalRevision: 7 });
  });
});
