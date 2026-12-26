import { describe, expect, it } from "vitest";

import { ADDRESSES, pathTo, proposalAddress, proposalPageAt, routePageAt, sectionOf, type AddressName } from "./address.ts";

const SAMPLE = { journey: "j_a", route: "r_a", proposal: "pr_a", key: "n_x", edge: "n_x~n_y" };

/** Each pattern's parameters, filled from the sample. */
function paramsFor(path: string): Record<string, string> {
  return Object.fromEntries([...path.matchAll(/:(\w+)/g)].map(([, name = ""]) => [name, SAMPLE[name as keyof typeof SAMPLE]]));
}

describe("the address table", () => {
  it.each(ADDRESSES.map((each): [AddressName] => [each.name]))("%s is in its own section of the rail, slash-ended or not", (name) => {
    const entry = ADDRESSES.find((each) => each.name === name);
    const path = pathTo(name, paramsFor(entry?.path ?? "") as never);
    expect(sectionOf(path)).toBe(entry?.section);
    expect(sectionOf(path === "/" ? path : `${path}/`)).toBe(entry?.section);
  });

  it("knows no page for an address that is not one, including the proposal addresses of earlier builds", () => {
    expect(sectionOf("/proposals/pr_a")).toBeUndefined();
    expect(sectionOf("/journeys/j_a/other")).toBeUndefined();
  });

  it("puts a proposal under its destination, in that destination's section of the rail", () => {
    expect(proposalAddress({ journey: "j_a" }, "pr_a")).toBe("/journeys/j_a/proposals/pr_a");
    expect(proposalAddress({ route: "r_a" }, "pr_a", "n_x")).toBe("/routes/r_a/proposals/pr_a/nodes/n_x");
    expect(proposalAddress("deployment", "pr_a")).toBe("/identities/proposals/pr_a");
    expect(sectionOf("/routes/r_a/proposals/pr_a")).toBe("routes");
    expect(sectionOf("/identities/proposals/pr_a")).toBe("identities");
  });

  it("names the proposal a page shows by its whole id, under its destination, with the node picked", () => {
    expect(proposalPageAt("/journeys/j_a/proposals/pr_a")).toEqual({ destination: { journey: "j_a" }, proposal: "pr_a" });
    expect(proposalPageAt("/routes/r_a/proposals/pr_a/nodes/n_x")).toEqual({ destination: { route: "r_a" }, proposal: "pr_a", node: "n_x" });
    expect(proposalPageAt("/identities/proposals/pr_a")).toEqual({ destination: "deployment", proposal: "pr_a" });
    expect(proposalPageAt("/journeys/j_a/proposals/pr_a/edges/n_x~n_y")?.proposal).toBe("pr_a");
  });

  it("names no proposal for a page that only has one's id as a destination's, or lists proposals", () => {
    expect(proposalPageAt("/routes/pr_a")).toBeUndefined();
    expect(proposalPageAt("/journeys/pr_a/nodes/n_x")).toBeUndefined();
    expect(proposalPageAt("/journeys/j_a/proposals")).toBeUndefined();
    expect(proposalPageAt("/journeys/j_a")).toBeUndefined();
  });

  it("names the route a route page shows across bare, node, and edge addresses", () => {
    expect(routePageAt("/routes/r_a")).toEqual({ route: "r_a" });
    expect(routePageAt("/routes/r_a/nodes/n_x")).toEqual({ route: "r_a", node: "n_x" });
    expect(routePageAt("/routes/r_a/edges/n_x~n_y")).toEqual({ route: "r_a" });
    expect(routePageAt("/routes/r_a/proposals/pr_a")).toBeUndefined();
    expect(routePageAt("/journeys/j_a")).toBeUndefined();
  });
});
