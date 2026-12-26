// C14, I6: immediate proposal edits (review item choices, dropping a mutation) and authoring
// patches saved directly into any open proposal (journey or route).
import { describe, expect, it, vi } from "vitest";

import { treeOf } from "../authoring/graph.ts";
import { basisOf, domainOf, type Authored } from "../authoring/target.ts";
import { authorCommand } from "../authoring/write.ts";
import type { ProposalReview } from "../data/proposals.ts";
import { withExclusion, withMapping, withoutMutation, withoutNodeMutations, type ProposalDraft } from "./model.ts";
import { reviewing, type Edits } from "./review.ts";
import type { ProposalAsk, ProposalWrite } from "./write.ts";

const draft: ProposalDraft = {
  title: "Save hiring",
  destination_revision: 4,
  items: [
    { item: "participation", identity: "who_ann", uses: [{ node: "n_a", kind: "k_owner" }] },
    { item: "exclusion", node: "n_b", excluded: false },
  ],
  mutations: [
    { op: "set_node_field", node: "n_a", value: { title: "Updated" } },
    { op: "clear_pin", node: "n_b" },
  ],
};

const review: ProposalReview = {
  proposal: {
    id: "pr_test",
    destination: { route: "r_hiring" },
    status: "open",
    revision: 3,
    created_by: "u_ben",
    created_at: "2026-10-16T00:00:00Z",
    draft,
  },
  preview: { outline: {}, unresolved: [], violations: [] },
};

function makeEdits(run: ProposalWrite["run"]): Edits {
  return {
    write: {
      run,
      pending: false,
      disabled: false,
      rejection: undefined,
      status: undefined,
      dismiss: () => undefined,
      mounted: () => true,
      receipt: undefined,
    },
    invalid: new Set(),
    unsent: [],
    editing: false,
    reread: () => undefined,
  };
}

describe("reviewing immediate saves (C14, I6)", () => {
  it("immediately sends edit_proposal when resolving an identity choice, toggling an exclusion, or dropping a mutation", () => {
    const calls: ProposalAsk[] = [];
    const run = vi.fn((ask: ProposalAsk) => {
      calls.push(ask);
      return Promise.resolve(undefined);
    });
    const actions = reviewing(makeEdits(run), review, review.preview, 3);

    actions.edit(withMapping(draft, 0, "default_owner"));
    actions.edit(withExclusion(draft, 1, true));
    actions.edit(withoutMutation(draft, 0));

    expect(calls).toEqual([
      { op: "edit", destination: { route: "r_hiring" }, proposal: "pr_test", request: { base_revision: 3, draft: withMapping(draft, 0, "default_owner") } },
      { op: "edit", destination: { route: "r_hiring" }, proposal: "pr_test", request: { base_revision: 3, draft: withExclusion(draft, 1, true) } },
      { op: "edit", destination: { route: "r_hiring" }, proposal: "pr_test", request: { base_revision: 3, draft: withoutMutation(draft, 0) } },
    ]);
  });

  it("undoes an added node by dropping all of its mutations in one edit_proposal replace", () => {
    const addedDraft: ProposalDraft = {
      title: "Add offer step",
      destination_revision: 4,
      mutations: [
        { op: "add_node", node: { key: "n_offer", id: "offer", kind: "deliverable", title: "Offer packet" } },
        { op: "set_node_field", node: "n_offer", value: { estimate: 3 } },
        { op: "add_resource", node: "n_offer", resource: { key: "a_r1", title: "Template", template: "https://example.org/offer" } },
        { op: "add_edge", edge: { node: "n_offer", requires: "n_a" } },
        { op: "set_participation", node: "n_offer", kind: "k_owner", source: "r_lead" },
        { op: "set_node_field", node: "n_other", value: { title: "Keep this change" } },
      ],
    };
    const addedReview: ProposalReview = {
      ...review,
      proposal: { ...review.proposal, draft: addedDraft },
    };
    const calls: ProposalAsk[] = [];
    const run = vi.fn((ask: ProposalAsk) => {
      calls.push(ask);
      return Promise.resolve(undefined);
    });
    const actions = reviewing(makeEdits(run), addedReview, addedReview.preview, 3);

    actions.edit(withoutNodeMutations(addedDraft, "n_offer"));

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      op: "edit",
      destination: { route: "r_hiring" },
      proposal: "pr_test",
      request: {
        base_revision: 3,
        draft: {
          title: "Add offer step",
          destination_revision: 4,
          mutations: [{ op: "set_node_field", node: "n_other", value: { title: "Keep this change" } }],
        },
      },
    });
  });
});

describe("authorCommand for journey proposals (C14, I6)", () => {
  const graph = { nodes: [] };
  const journeyInProposal: Authored = {
    target: { journey: "j_hiring" },
    graph,
    tree: treeOf(graph),
    revision: 5,
    previewRevision: 6,
    slot: "j_hiring/proposals/pr_offer_draft#1",
    deploymentRevision: 2,
    deployment: { revision: 2 },
    today: "2026-10-16",
    route: undefined,
    versions: [],
    proposal: { id: "pr_offer_draft", title: "Draft the offer", revision: 2 },
  };

  it("targets the proposal at its revision and destination base without deployment_revision", () => {
    const mutations = [{ op: "set_node_field" as const, node: "n_offer", value: { estimate: 3 } }];
    const command = authorCommand(journeyInProposal, mutations, basisOf(journeyInProposal), "p_1");
    expect(command).toEqual({
      kind: "patch",
      patch: { id: "p_1", target: { journey: "j_hiring" }, base_revision: 5, mutations },
      proposal: "pr_offer_draft",
      proposalRevision: 2,
    });
    expect("deployment_revision" in command.patch).toBe(false);
    expect(domainOf(journeyInProposal)).toBe("proposal:pr_offer_draft");
  });
});
