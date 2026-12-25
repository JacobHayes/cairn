// C8, C14: unified NodePanel coverage across route versions (!live), proposals (added/changed/removed),
// typed links, raw message drafts, and exhaustive field mapping for every kind and answer type.
import { ANSWER_TYPE_FIELDS, ANSWER_TYPES, INITIAL_STATE, KIND_FIELDS, NODE_FIELDS, type Schema } from "@cairn/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { SimulatedClock } from "xstate";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { builtJourney, loadedEngine } from "../authoring/engine.test-support.ts";
import type { Mutation } from "../authoring/graph.ts";
import { journeyAuthored, routeAuthored, type Authored } from "../authoring/target.ts";
import { FakeDeriver, FakeHost } from "../data/fake.test-support.ts";
import { SessionContext } from "../data/react.ts";
import { Session } from "../data/session.ts";
import { ANSWER_TYPE_WORDS, changedSections, fieldSection, type MappedNodeField } from "./fieldSection.ts";
import type { Ready } from "./model.ts";
import { NodePanel, type NodeLayer } from "./NodeDetail.tsx";

await loadedEngine();

type NodeKind = Schema<"NodeKind">;

let session: Session;
let deriver: FakeDeriver;

beforeAll(async () => {
  vi.stubGlobal("location", { origin: "http://localhost" });
  const host = new FakeHost();
  deriver = new FakeDeriver();
  const clock = new SimulatedClock();
  session = await Session.start({ host, deriver, clock, monotonic: () => clock.now() });
});

function renderPanel(view: Ready, nodeKey: string, props: { live?: boolean; layer?: NodeLayer; authored?: Authored } = {}): string {
  return renderToStaticMarkup(
    <SessionContext value={session}>
      <MemoryRouter>
        <NodePanel view={view} nodeKey={nodeKey} live={props.live ?? true} layer={props.layer} authored={props.authored} />
      </MemoryRouter>
    </SessionContext>,
  );
}

function allFieldsView(): Ready {
  return builtJourney("j_all_fields", "All fields", [
    { op: "add_role", role: { key: "r_owner", id: "lead", title: "Lead", multi: false } },
    { op: "add_node", node: { key: "n_stage", id: "stage", kind: "group", title: "Stage One" } },
    { op: "add_node", node: { key: "n_gate", id: "gate", kind: "decision", title: "Gate", answer_type: "boolean", prompt: "Is gate open?", help: "Boolean help" } },
    { op: "add_node", node: { key: "n_mile", id: "mile", kind: "milestone", title: "Launch", final: true, auto_done: true } },
    { op: "add_node", node: { key: "n_when", id: "when", kind: "decision", title: "Target date", answer_type: "date", prompt: "When?", help: "Date help", feeds_milestone: "n_mile" } },
    { op: "add_node", node: { key: "n_start", id: "start-date", kind: "decision", title: "Start date", answer_type: "date", prompt: "When can work start?" } },
    { op: "add_node", node: { key: "n_who", id: "who", kind: "decision", title: "Who leads", answer_type: "identity", prompt: "Pick lead", help: "Identity help", fills_role: "r_owner" } },
    {
      op: "add_node",
      node: {
        key: "n_work",
        id: "work",
        kind: "deliverable",
        parent: "n_stage",
        title: "Deliverable Work",
        description: "Unique description text",
        weight: 7,
        estimate: 5,
        placeholder: true,
        requires_artifact: true,
        requires_note: true,
        requires_checklist: true,
        checklist: [{ id: "c1", title: "Checklist item one" }],
        relevant_when: { answered: "n_gate" },
        due_by: { before: "n_mile", offset: 2 },
        not_before: { after: "n_start", offset: 1 },
        requires: ["n_who"],
      },
    },
    { op: "add_node", node: { key: "n_days", id: "days", kind: "decision", title: "How long", answer_type: "days", prompt: "How many days?", help: "Days help", feeds_estimate: "n_work" } },
    { op: "add_resource", node: "n_work", resource: { key: "a_r", title: "Guide link", reference: "https://example.org/guide" } },
    { op: "set_participation", node: "n_work", kind: "k_owner", source: "r_owner" },
  ] as Mutation[]);
}

function routeVersionView(): Ready {
  return builtJourney("j_route_v1", "Route v1", [
    { op: "add_role", role: { key: "r_reviewer", id: "reviewer", title: "Reviewer", multi: false } },
    { op: "add_participation_kind", kind: { key: "k_reviewer", id: "reviewer", title: "Reviewer", multi: false } },
    {
      op: "add_node",
      node: {
        key: "n_scope",
        id: "scope",
        kind: "decision",
        title: "Evaluation scope",
        prompt: "Which scope applies?",
        help: "Pick full for enterprise deals.",
        answer_type: "single_choice",
        choices: [{ id: "full", title: "Full" }, { id: "light", title: "Light" }],
      },
    },
    {
      op: "add_node",
      node: {
        key: "n_final_report",
        id: "final-report",
        kind: "deliverable",
        title: "Final report",
        description: "Write the final evaluation report.",
        weight: 5,
        estimate: 4,
        requires_artifact: true,
      },
    },
    { op: "add_resource", node: "n_final_report", resource: { key: "a_tpl", title: "Report template", template: "https://example.org/template" } },
    { op: "add_resource", node: "n_final_report", resource: { key: "a_ex1", title: "Q1 example", example: "https://example.org/q1" } },
    { op: "add_resource", node: "n_final_report", resource: { key: "a_ex2", title: "Q2 example", example: "https://example.org/q2" } },
    { op: "set_participation", node: "n_final_report", kind: "k_reviewer", source: "r_reviewer" },
  ] as Mutation[]);
}

describe("NodePanel on a route version (!live)", () => {
  it("renders links, weight, estimate, completion requirement, role, and decision help + answer type", () => {
    const view = routeVersionView();

    const reportMarkup = renderPanel(view, "n_final_report", { live: false });
    expect(reportMarkup).toContain('href="https://example.org/template"');
    expect(reportMarkup).toContain("Report template");
    expect(reportMarkup).toContain('href="https://example.org/q1"');
    expect(reportMarkup).toContain('href="https://example.org/q2"');
    expect(reportMarkup).toContain("Weight");
    expect(reportMarkup).toContain(">5<");
    expect(reportMarkup).toContain("4 days");
    expect(reportMarkup).toContain("Needs an artifact link");
    expect(reportMarkup).toContain("Reviewer");
    expect(reportMarkup).not.toContain('data-testid="detail-actions"');
    expect(reportMarkup).not.toContain('data-testid="detail-status"');

    const decisionMarkup = renderPanel(view, "n_scope", { live: false });
    expect(decisionMarkup).toContain("Which scope applies?");
    expect(decisionMarkup).toContain("Pick full for enterprise deals.");
    expect(decisionMarkup).toContain(ANSWER_TYPE_WORDS.single_choice);
    expect(decisionMarkup).toContain("Full");
  });

  it("renders raw message drafts with placeholders as written without calling deriver.renderDraft", () => {
    const spy = vi.spyOn(deriver, "renderDraft");
    const view = builtJourney("j_draft_route", "Draft route", [
      { op: "add_role", role: { key: "r_owner", id: "owner", title: "Owner", multi: false } },
      { op: "add_node", node: { key: "n_email", id: "email", kind: "action", title: "Send kickoff" } },
      {
        op: "add_resource",
        node: "n_email",
        resource: { key: "a_msg", title: "Kickoff email", message_draft: "Hello {{journey.name}}, owner is {{roles.r_owner.name}}." },
      },
    ] as Mutation[]);

    const markup = renderPanel(view, "n_email", { live: false });
    expect(markup).toContain("Kickoff email");
    expect(markup).toContain("Hello {{journey.name}}, owner is {{roles.r_owner.name}}.");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("NodePanel under a proposal layer", () => {
  it("renders an added node immediately with its fields and no empty placeholder", () => {
    const before = builtJourney("j_prop", "Proposal", [
      { op: "add_role", role: { key: "r_lead", id: "lead", title: "Lead", multi: false } },
      { op: "add_node", node: { key: "n_gate", id: "gate", kind: "decision", title: "Proceed?", prompt: "Proceed with offer?", answer_type: "boolean" } },
    ] as Mutation[]);
    const after = builtJourney("j_prop", "Proposal", [
      { op: "add_role", role: { key: "r_lead", id: "lead", title: "Lead", multi: false } },
      { op: "add_node", node: { key: "n_gate", id: "gate", kind: "decision", title: "Proceed?", prompt: "Proceed with offer?", answer_type: "boolean" } },
      { op: "add_node", node: { key: "n_offer", id: "offer", kind: "deliverable", title: "Offer packet", description: "Assemble the signed offer.", relevant_when: { answered: "n_gate" } } },
      { op: "set_participation", node: "n_offer", kind: "k_owner", source: "r_lead" },
    ] as Mutation[]);

    const markup = renderPanel(after, "n_offer", { live: false, layer: { mark: { kind: "added" }, before } });
    expect(markup).toContain("layer-word-added");
    expect(markup).toContain("Assemble the signed offer.");
    expect(markup).toContain("Applies only if");
    expect(markup).toContain("Lead");
    expect(markup).not.toContain("nothing of it exists yet");
  });

  it("shows Changed badge and muted Was block on changed folds and Was title on title changes", () => {
    const before = builtJourney("j_chg", "Changed", [
      { op: "add_node", node: { key: "n_review", id: "review", kind: "action", title: "Plan review", checklist: [{ id: "a", title: "Check scope" }] } },
    ] as Mutation[]);
    const after = builtJourney("j_chg", "Changed", [
      { op: "add_node", node: { key: "n_review", id: "review", kind: "action", title: "Executive plan review", checklist: [{ id: "a", title: "Check scope" }, { id: "b", title: "Check budget" }] } },
    ] as Mutation[]);

    const changed = changedSections(before, after, "n_review");
    expect(changed.has("header")).toBe(true);
    expect(changed.has("checklist")).toBe(true);
    expect(changed.has("dates")).toBe(false);

    const markup = renderPanel(after, "n_review", { live: false, layer: { mark: { kind: "changed" }, before } });
    expect(markup).toContain("layer-word-changed");
    expect(markup).toContain("Was Plan review");
    expect(markup).toContain('data-testid="fold-changed"');
    expect(markup).toContain('data-testid="fold-was"');
    expect(markup).toContain("Check budget");
    expect(markup).toContain("Check scope");
  });

  it("renders a removed node over its before state with muted styling", () => {
    const before = builtJourney("j_rem", "Removed", [
      { op: "add_node", node: { key: "n_keep", id: "keep", kind: "action", title: "Keep" } },
      { op: "add_node", node: { key: "n_draft", id: "draft", kind: "action", title: "Plan draft", description: "Draft the plan." } },
    ] as Mutation[]);
    const after = builtJourney("j_rem", "Removed", [
      { op: "add_node", node: { key: "n_keep", id: "keep", kind: "action", title: "Keep" } },
    ] as Mutation[]);

    const markup = renderPanel(after, "n_draft", { live: false, layer: { mark: { kind: "removed" }, before } });
    expect(markup).toContain("layer-word-removed");
    expect(markup).toContain("detail-removed");
    expect(markup).toContain("Plan draft");
    expect(markup).toContain("Draft the plan.");
  });
});

describe("fieldSection exhaustive coverage", () => {
  it("maps every NODE_FIELDS, KIND_FIELDS, and ANSWER_TYPE_FIELDS entry", () => {
    const allFields = new Set<string>(NODE_FIELDS);
    for (const kind of Object.keys(INITIAL_STATE) as NodeKind[]) {
      for (const field of KIND_FIELDS[kind]) {
        allFields.add(field);
      }
    }
    for (const answerType of ANSWER_TYPES) {
      for (const field of ANSWER_TYPE_FIELDS[answerType]) {
        allFields.add(field);
      }
    }
    for (const field of allFields) {
      expect(fieldSection[field as MappedNodeField], `fieldSection covers ${field}`).toBeDefined();
    }
  });

  it("renders every authored field visibly in NodePanel", () => {
    const view = allFieldsView();
    const workMarkup = renderPanel(view, "n_work", { live: false });
    expect(workMarkup).toContain("Deliverable Work");
    expect(workMarkup).toContain("Stage One");
    expect(workMarkup).toContain("Unique description text");
    expect(workMarkup).toContain("Applies only if");
    expect(workMarkup).toContain("Each journey breaks this down.");
    expect(workMarkup).toContain("Who leads");
    expect(workMarkup).toContain("Checklist item one");
    expect(workMarkup).toContain("Needs an artifact link");
    expect(workMarkup).toContain("Needs a note");
    expect(workMarkup).toContain("Needs every checklist item ticked");
    expect(workMarkup).toContain("Guide link");
    expect(workMarkup).toContain("Due 2 days before");
    expect(workMarkup).toContain("Starts 1 day after");
    expect(workMarkup).toContain("5 days");
    expect(workMarkup).toContain(">7<");
    expect(workMarkup).toContain("Lead");

    const mileMarkup = renderPanel(view, "n_mile", { live: false });
    expect(mileMarkup).toContain("Final milestone");
    expect(mileMarkup).toContain("Marks itself done on its date");

    const dateDecisionMarkup = renderPanel(view, "n_when", { live: false });
    expect(dateDecisionMarkup).toContain("When?");
    expect(dateDecisionMarkup).toContain("Date help");
    expect(dateDecisionMarkup).toContain(ANSWER_TYPE_WORDS.date);
    expect(dateDecisionMarkup).toContain("Launch");

    const daysDecisionMarkup = renderPanel(view, "n_days", { live: false });
    expect(daysDecisionMarkup).toContain("How many days?");
    expect(daysDecisionMarkup).toContain(ANSWER_TYPE_WORDS.days);
    expect(daysDecisionMarkup).toContain("Deliverable Work");

    const whoDecisionMarkup = renderPanel(view, "n_who", { live: false });
    expect(whoDecisionMarkup).toContain("Pick lead");
    expect(whoDecisionMarkup).toContain(ANSWER_TYPE_WORDS.identity);
    expect(whoDecisionMarkup).toContain("Lead");
  });
});

describe("NodePanel in edit mode (in-place editors)", () => {
  it("renders each structural fold's editor in place on a deliverable with no duplicate sections", () => {
    const view = allFieldsView();
    const authored = journeyAuthored(view);
    const markup = renderPanel(view, "n_work", { live: true, authored });

    expect(markup).toContain('data-testid="node-form"');
    expect(markup).not.toContain('data-testid="authoring"');
    // Each structural fold renders its editor in place.
    expect(markup).toContain('data-testid="edges-editor"');
    expect(markup).toContain('data-testid="place-editor"');
    expect(markup).toContain("Where it sits");
    expect(markup).toContain('data-testid="resource-editor"');
    expect(markup).toContain('data-testid="participation-wiring"');
    expect(markup).toContain('data-testid="breakdown"');
    expect(markup).toContain('data-testid="remove-node"');
    // No duplicate Connections or Guidance folds, and no read-only Connections copy.
    expect(markup.match(/data-testid="connections"/g)).toHaveLength(1);
    expect(markup.match(/data-testid="resources"/g)).toHaveLength(1);
    expect(markup).not.toContain('data-testid="blocked-by"');
    expect(markup).not.toContain('data-testid="unlocks-when-done"');
    // Live-only folds stay read-only and start folded.
    expect(markup).toContain('data-testid="annotations"');
    expect(markup).not.toContain("Add a note or link");
    expect(markup).toContain('data-testid="details"');
  });

  it("shows Undo its changes in the panel foot when editing a proposal node with changes", () => {
    const view = allFieldsView();
    const authored = journeyAuthored(view, { id: "pr_edit", title: "Edit deliverable", revision: 1, baseRevision: 1 });
    const withUndo = renderPanel(view, "n_work", {
      live: false,
      authored,
      layer: { mark: { kind: "changed" }, undo: () => undefined },
    });
    expect(withUndo).toContain('data-testid="undo-node-changes"');
    expect(withUndo).toContain("Undo its changes");

    const withoutUndo = renderPanel(view, "n_work", { live: false, authored });
    expect(withoutUndo).not.toContain('data-testid="undo-node-changes"');
  });
});

describe("NodePanel route includes (A21)", () => {
  it("renders Includes in Contents, diffs it under a proposal, and offers Includes a route only on route groups", () => {
    const base = allFieldsView();
    const stageDerived = base.derived.nodes.n_stage;
    if (stageDerived === undefined) {
      throw new Error("missing derived n_stage");
    }
    const withInclude: Ready = {
      ...base,
      journey: {
        ...base.journey,
        graph: {
          ...base.journey.graph,
          nodes: [
            ...(base.journey.graph.nodes ?? []),
            { key: "n_dp", id: "data-protection", kind: "group", title: "Data protection", includes: "security-review" },
          ],
        },
      },
      derived: { ...base.derived, nodes: { ...base.derived.nodes, n_dp: stageDerived } },
    };
    const readMarkup = renderPanel(withInclude, "n_dp", { live: false });
    expect(readMarkup).toContain('data-testid="contents"');
    expect(readMarkup).toContain('data-testid="includes-route"');
    expect(readMarkup).toContain('href="/routes/security-review"');

    const beforeNoInclude: Ready = {
      ...withInclude,
      journey: {
        ...withInclude.journey,
        graph: {
          ...withInclude.journey.graph,
          nodes: (withInclude.journey.graph.nodes ?? []).map((each) => (each.key === "n_dp" ? { key: "n_dp", id: "data-protection", kind: "group" as const, title: "Data protection" } : each)),
        },
      },
    };
    expect(changedSections(beforeNoInclude, withInclude, "n_dp").has("contents")).toBe(true);
    const diffMarkup = renderPanel(withInclude, "n_dp", { live: false, layer: { mark: { kind: "changed" }, before: beforeNoInclude } });
    expect(diffMarkup).toContain('data-testid="fold-changed"');
    expect(diffMarkup).toContain('data-testid="fold-was"');
    expect(diffMarkup).toContain("None.");

    const routeTarget = routeAuthored(
      { header: { id: "product-launch", name: "Product launch" }, revision: 1, versions: [1] },
      withInclude.journey.graph,
      1,
      withInclude.inputs.deployment,
      withInclude.key.today,
      undefined,
    );
    const editEmptyGroup = renderPanel(withInclude, "n_dp", { live: false, authored: routeTarget });
    expect(editEmptyGroup).toContain("Includes a route");
    expect(editEmptyGroup).not.toContain("Only an empty group can include a route");

    const editNonEmptyGroup = renderPanel(withInclude, "n_stage", { live: false, authored: routeTarget });
    expect(editNonEmptyGroup).toContain("Includes a route");
    expect(editNonEmptyGroup).toContain("Only an empty group can include a route");

    const journeyEditGroup = renderPanel(withInclude, "n_stage", { live: true, authored: journeyAuthored(withInclude) });
    expect(journeyEditGroup).not.toContain("Includes a route");
  });
});
