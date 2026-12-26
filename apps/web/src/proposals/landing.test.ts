// C14, C16, I6: where each outcome of each kind of proposal leaves the person.
import { describe, expect, it } from "vitest";

import type { Graph } from "../authoring/graph.ts";
import { closedWords, landingNow, landingOf } from "./landing.ts";
import type { Layer } from "./layer.ts";

const node = (key: string) => ({ key, id: key, kind: "action" as const, title: key });
const before: Graph = { nodes: [node("n_a"), node("n_b")] };
const after: Graph = { nodes: [node("n_a"), node("n_c")] };

/** A layer under review with the graphs the landing reads. */
function layer(over: Partial<Layer>): Layer {
  const model = { before, after } as unknown as Layer["model"];
  return { id: "pr_x", destination: { journey: "j_x" }, kind: "journey", creates: false, search: "?view=list&depth=actions", selected: undefined, model, before: undefined, beforeShown: undefined, mode: "reviewing", ...over } as Layer;
}

describe("landingOf", () => {
  const journey = layer({});
  const route = layer({ destination: { route: "r_x" }, kind: "route", search: "?view=timeline" });

  it("takes an existing journey to its page in the view under the layer, either way", () => {
    expect(landingOf(journey, "applied")).toBe("/journeys/j_x?view=list&depth=actions");
    expect(landingOf(journey, "discarded")).toBe("/journeys/j_x?view=list&depth=actions");
  });

  it("keeps the Graph a layer opened without a view named, rather than falling back to the journey's front page", () => {
    expect(landingOf(layer({ search: "" }), "applied")).toBe("/journeys/j_x?view=graph");
    expect(landingOf(layer({ search: "" }), "discarded")).toBe("/journeys/j_x?view=graph");
  });

  it("takes a journey the proposal creates to its decision walkthrough when applied, and to the index when discarded", () => {
    const creating = layer({ creates: true });
    expect(landingOf(creating, "applied")).toBe("/journeys/j_x?view=walk&depth=decisions");
    expect(landingOf(creating, "discarded")).toBe("/journeys");
  });

  it("takes an existing route to its latest version in the view under the layer, either way", () => {
    expect(landingOf(route, "applied")).toBe("/routes/r_x?view=timeline");
    expect(landingOf(route, "discarded")).toBe("/routes/r_x?view=timeline");
  });

  it("takes a route the proposal creates to the new route in the view it was reviewed in when applied, and to the index when discarded", () => {
    const creating = layer({ destination: { route: "r_x" }, kind: "route", creates: true, search: "?view=list", selected: "n_c" });
    expect(landingOf(creating, "applied")).toBe("/routes/r_x/nodes/n_c?view=list");
    expect(landingOf({ ...creating, selected: "n_b" }, "applied")).toBe("/routes/r_x?view=list");
    expect(landingOf(creating, "discarded")).toBe("/routes");
  });

  it("takes the deployment's proposals to the identities", () => {
    const deployment = layer({ destination: "deployment", kind: "deployment" });
    expect(landingOf(deployment, "applied")).toBe("/identities");
    expect(landingOf(deployment, "discarded")).toBe("/identities");
  });

  it("keeps the selected node while the destination it lands on still has it", () => {
    expect(landingOf(layer({ selected: "n_c" }), "applied")).toBe("/journeys/j_x/nodes/n_c?view=list&depth=actions");
    expect(landingOf(layer({ selected: "n_b" }), "applied")).toBe("/journeys/j_x?view=list&depth=actions");
    expect(landingOf(layer({ selected: "n_b" }), "discarded")).toBe("/journeys/j_x/nodes/n_b?view=list&depth=actions");
    expect(landingOf(layer({ selected: "n_c" }), "discarded")).toBe("/journeys/j_x?view=list&depth=actions");
    expect(landingOf({ ...route, selected: "n_c" }, "applied")).toBe("/routes/r_x/nodes/n_c?view=timeline");
  });

  it("lands a proposal that is over on the destination as it now is", () => {
    const over = layer({ model: undefined, mode: "applied", selected: "n_a", before: { journey: { graph: before } } as unknown as Layer["before"] });
    expect(landingOf(over, "applied")).toBe("/journeys/j_x/nodes/n_a?view=list&depth=actions");
  });
});

describe("closedWords", () => {
  const who = (user: string) => (user === "who_ana" ? "Ana" : "someone");

  it("names who closed the proposal and on which day", () => {
    expect(closedWords("applied", "Add a step", { by: "who_ana", at: "2026-10-31T14:03:00Z" }, who, "2026-11-04")).toBe('"Add a step" was applied by Ana on Oct 31.');
    expect(closedWords("discarded", "Add a step", { by: "who_ana", at: "2025-10-31T14:03:00Z" }, who, "2026-11-04")).toBe('"Add a step" was discarded by Ana on Oct 31, 2025.');
    expect(closedWords("applied", "Add a step", { by: "who_ana", at: "2026-11-05T00:30:00Z" }, who, "2026-11-04", "America/Los_Angeles")).toBe('"Add a step" was applied by Ana on Nov 4.');
  });

  it("says only that it was closed where nothing records who or when", () => {
    expect(closedWords("applied", "Add a step", null, who, "2026-11-04")).toBe('"Add a step" was applied.');
  });
});

describe("landingNow", () => {
  const reviewing = layer({ search: "?view=list" });
  const withProposal = { ...reviewing, review: { proposal: { id: "pr_a" } } } as unknown as Layer;

  it("lands from the view and node the address names when the write commits, not those at the press", () => {
    const landed = landingNow(withProposal, { pathname: "/journeys/j_x/proposals/pr_a/nodes/n_c", search: "?view=timeline" }, "applied");
    expect(landed?.to).toBe("/journeys/j_x/nodes/n_c?view=timeline");
  });

  it("does not move someone who opened another proposal or another destination meanwhile", () => {
    expect(landingNow(withProposal, { pathname: "/journeys/j_x/proposals/pr_b", search: "?view=list" }, "applied")).toBeUndefined();
    expect(landingNow(withProposal, { pathname: "/journeys/j_y/proposals/pr_a", search: "?view=list" }, "applied")).toBeUndefined();
    expect(landingNow(withProposal, { pathname: "/journeys/j_x", search: "?view=list" }, "applied")).toBeUndefined();
    expect(landingNow(withProposal, undefined, "applied")).toBeUndefined();
  });
});
