// C14: the proposal layer's pure parts: which nodes are marked how, how removed things are put
// back in place on a canvas and in a list, the identities' diff, which revision Apply sends, and
// the one gate every live write reads.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Graph } from "../authoring/graph.ts";
import { lineOf, type Card, type Line } from "../canvas/model.ts";
import type { Deployment } from "../data/host.ts";
import { applyRevision, globalIdentityRows, identityDiff, LayerContext, layerMarks, useReviewing, withRemoved, withRemovedRows, type Layer } from "./layer.ts";

const node = (key: string, parent?: string, requires: string[] = []) => ({ key, id: key, kind: "action" as const, title: key, ...(parent === undefined ? {} : { parent }), ...(requires.length === 0 ? {} : { requires }) });

const before: Graph = { nodes: [node("n_a"), node("n_b", "n_a"), node("n_c", undefined, ["n_b"])], retired_keys: {} };
const after: Graph = { nodes: [node("n_a"), node("n_c"), node("n_d", "n_a", ["n_a"])], retired_keys: { nodes: ["n_b"] } };

describe("layerMarks (C14)", () => {
  it("marks added, changed and removed nodes, and says which insertion an added one belongs to", () => {
    const { marks, entries } = layerMarks({ before, after, items: [], known: true, members: { n_d: "Security review" } });
    expect(Object.fromEntries(Object.entries(marks).map(([key, mark]) => [key, [mark.kind, mark.note]]))).toEqual({
      n_b: ["removed", undefined],
      n_c: ["changed", undefined],
      n_d: ["added", "Security review"],
    });
    expect(entries.map((entry) => entry.key)).toEqual(["n_d", "n_c", "n_b"]);
  });

  it("marks nothing while the destination after is not known", () => {
    expect(layerMarks({ before, after: undefined, items: [], known: false, members: {} }).marks).toEqual({});
  });
});

const card = (key: string, parent?: string, rolledUp: string[] = []): Card => ({ key, kind: "action", title: key, parent, stage: false, collapsed: rolledUp.length > 0, rolledUp, hiddenPrerequisites: [], matched: false, journey: undefined });
const line = (from: string, to: string): Line => lineOf(`${from}->${to}`, from, to, [{ requirement: from, dependent: to, kind: "requires", holds: false, sentence: "" }]);

describe("withRemoved (C14)", () => {
  const was = { cards: [card("n_a"), card("n_b", "n_a"), card("n_c")], lines: [line("n_b", "n_c")] };
  const now = { cards: [card("n_a"), card("n_c")], lines: [] };

  it("puts a removed card back under its parent with the lines that touch it", () => {
    const composed = withRemoved(now, was, new Set(["n_b"]), []);
    expect(composed.model.cards.map((each) => [each.key, each.parent])).toEqual([["n_a", undefined], ["n_c", undefined], ["n_b", "n_a"]]);
    expect([...composed.removedLines]).toEqual(["n_b->n_c"]);
  });

  it("keeps a requirement that survives as it was when the group that stood for its end is removed", () => {
    const group = lineOf("n_g->n_c", "n_g", "n_c", [{ requirement: "n_x", dependent: "n_c", kind: "requires", holds: false, sentence: "" }]);
    const composed = withRemoved({ cards: [card("n_c")], lines: [] }, { cards: [card("n_g", undefined, ["n_x"]), card("n_c")], lines: [group] }, new Set(["n_g"]), []);
    const [restored] = composed.model.lines;
    expect(restored?.edges.map((edge) => edge.removed)).toEqual([undefined]);
  });

  it("keeps a condition as it was when only the requirement between the same nodes is removed", () => {
    const group = lineOf("n_g->n_c", "n_g", "n_c", [
      { requirement: "n_x", dependent: "n_c", kind: "requires", holds: false, sentence: "" },
      { requirement: "n_x", dependent: "n_c", kind: "condition", holds: false, sentence: "" },
    ]);
    const composed = withRemoved({ cards: [card("n_c")], lines: [] }, { cards: [card("n_g", undefined, ["n_x"]), card("n_c")], lines: [group] }, new Set(["n_g"]), [{ node: "n_c", requires: "n_x" }]);
    const restored = composed.model.lines.find((each) => each.id === "n_g->n_c");
    expect(restored?.edges.map((edge) => [edge.kind, edge.removed])).toEqual([["requires", true], ["condition", undefined]]);
  });

  it("draws a removed requirement between two kept cards as a removed line", () => {
    const composed = withRemoved({ cards: [card("n_a"), card("n_c")], lines: [] }, { cards: [card("n_a"), card("n_c")], lines: [] }, new Set(), [{ node: "n_c", requires: "n_a" }]);
    expect(composed.model.lines.map((each) => each.id)).toEqual(["n_a->n_c"]);
    expect([...composed.removedLines]).toEqual(["n_a->n_c"]);
  });

  it("adds a removed requirement to the line already drawn between the same two cards, so its card lists it", () => {
    const rolled = { cards: [card("n_a", undefined, ["n_a2"]), card("n_c")], lines: [lineOf("n_a->n_c", "n_a", "n_c", [{ requirement: "n_a2", dependent: "n_c", kind: "requires", holds: false, sentence: "" }])] };
    const composed = withRemoved(rolled, rolled, new Set(), [{ node: "n_c", requires: "n_a" }]);
    const [only] = composed.model.lines;
    expect(composed.model.lines).toHaveLength(1);
    expect(only?.edges.map((each) => each.requirement)).toEqual(["n_a2", "n_a"]);
    expect(only?.count).toBe(2);
  });

  it("draws a removed requirement beside a surviving condition as a requirement, with both counted", () => {
    const gated = { cards: [card("n_a"), card("n_c")], lines: [lineOf("n_a->n_c", "n_a", "n_c", [{ requirement: "n_a", dependent: "n_c", kind: "condition", holds: false, sentence: "" }])] };
    const [only] = withRemoved(gated, gated, new Set(), [{ node: "n_c", requires: "n_a" }]).model.lines;
    expect([only?.kind, only?.count]).toEqual(["requires", 2]);
  });

  it("marks a kept card that lost nodes rolled up into it instead of drawing them", () => {
    const rolled = { cards: [card("n_a", undefined, ["n_b"])], lines: [] };
    const composed = withRemoved({ cards: [card("n_a", undefined, [])], lines: [] }, rolled, new Set(["n_b"]), []);
    expect(composed.model.cards.map((each) => each.key)).toEqual(["n_a"]);
    expect(composed.shrunk.get("n_a")).toEqual(["n_b"]);
  });

  it("changes nothing when nothing is removed", () => {
    expect(withRemoved(now, was, new Set(), []).model).toBe(now);
  });
});

describe("withRemovedRows (C14)", () => {
  const row = (key: string) => ({ key });
  const entry = (key: string, parent?: string) => ({ key, ...(parent === undefined ? {} : { parent }) });

  it("puts a removed row back after the row that came before it, under its own parent", () => {
    const merged = withRemovedRows({
      entries: [entry("n_a"), entry("n_c")],
      rows: [row("n_a"), row("n_c")],
      was: { entries: [entry("n_a"), entry("n_b", "n_a"), entry("n_c")], rows: [row("n_a"), row("n_b"), row("n_c")] },
      removed: new Set(["n_b"]),
      order: ["n_a", "n_c"],
      wasOrder: ["n_a", "n_b", "n_c"],
    });
    expect(merged.order).toEqual(["n_a", "n_b", "n_c"]);
    expect(merged.entries.find((each) => each.key === "n_b")?.parent).toBe("n_a");
    expect([...merged.fromBefore]).toEqual(["n_b"]);
    expect(merged.rows.map((each) => each.key)).toEqual(["n_a", "n_c", "n_b"]);
  });

  it("leaves a row the level after still draws alone, even if it is marked removed", () => {
    const merged = withRemovedRows({ entries: [entry("n_a")], rows: [row("n_a")], was: { entries: [entry("n_a")], rows: [row("n_a")] }, removed: new Set(["n_a"]), order: ["n_a"], wasOrder: ["n_a"] });
    expect([merged.rows.length, merged.fromBefore.size]).toEqual([1, 0]);
  });
});

describe("identityDiff (C14)", () => {
  const identity = (key: string, name: string, emails: string[] = []) => ({ key, name, emails });
  const deployment = (identities: ReturnType<typeof identity>[], aliases: Record<string, string> = {}) => ({ revision: 1, identities, aliases }) as unknown as Deployment;

  it("marks a new identity added, an edited one changed, and a merged one removed saying whom it went into", () => {
    const rows = identityDiff(
      deployment([identity("who_a", "Ana"), identity("who_b", "Bo"), identity("who_c", "Cy")]),
      deployment([identity("who_a", "Ana R."), identity("who_c", "Cy", ["cy@example.test"]), identity("who_d", "Di")], { who_b: "who_c" }),
    );
    expect(rows.map((each) => [each.identity.key, each.mark?.kind, each.mark?.into])).toEqual([
      ["who_a", "changed", undefined],
      ["who_b", "removed", "who_c"],
      ["who_c", "changed", undefined],
      ["who_d", "added", undefined],
    ]);
  });

  it("marks an identity changed when only the journey it is kept to differs", () => {
    const kept = { ...identity("who_a", "Ana"), journey: "j_one" };
    const rows = identityDiff(deployment([identity("who_a", "Ana")]), deployment([kept]));
    expect(rows.map((each) => each.mark?.kind)).toEqual(["changed"]);
    expect(identityDiff(deployment([kept]), deployment([kept])).map((each) => each.mark)).toEqual([undefined]);
  });

  it("marks a deleted identity removed with no one to go into, and a group merge's every key into the survivor", () => {
    const rows = identityDiff(
      deployment([identity("who_a", "Ana"), identity("who_b", "Bo"), identity("who_c", "Cy"), identity("who_d", "Di")]),
      deployment([identity("who_a", "Ana")], { who_b: "who_a", who_c: "who_a" }),
    );
    expect(rows.map((each) => [each.identity.key, each.mark?.kind, each.mark?.into])).toEqual([
      ["who_a", undefined, undefined],
      ["who_b", "removed", "who_a"],
      ["who_c", "removed", "who_a"],
      ["who_d", "removed", undefined],
    ]);
  });

  it("lists the rows by name, a created identity among them rather than last", () => {
    const rows = identityDiff(deployment([identity("who_b", "Bea"), identity("who_d", "Dev")]), deployment([identity("who_b", "Bea"), identity("who_d", "Dev"), identity("who_a", "Ada")]));
    expect(rows.map((each) => [each.identity.key, each.mark?.kind])).toEqual([["who_a", "added"], ["who_b", undefined], ["who_d", undefined]]);
  });

  it("marks nothing while there is no deployment after", () => {
    expect(identityDiff(deployment([identity("who_a", "Ana")]), undefined).map((each) => each.mark)).toEqual([undefined]);
  });

  it("keeps the page's order by name while there is no deployment after", () => {
    const rows = identityDiff(deployment([identity("who_c", "Cy"), identity("who_a", "Ana"), identity("who_b", "Bo")]), undefined);
    expect(rows.map((each) => each.identity.key)).toEqual(["who_a", "who_b", "who_c"]);
  });

  it("filters globalIdentityRows to omit unchanged local identities and retain touched local identities", () => {
    const unchangedLocal = { ...identity("who_loc_same", "Pat"), journey: "j_vendor" };
    const editedLocal = { ...identity("who_loc_edit", "Quinn"), journey: "j_vendor" };
    const addedLocal = { ...identity("who_loc_new", "Rory"), journey: "j_vendor" };
    const removedLocal = { ...identity("who_loc_del", "Sam"), journey: "j_vendor" };
    const rows = identityDiff(
      deployment([identity("who_a", "Ana"), unchangedLocal, editedLocal, removedLocal]),
      deployment([identity("who_a", "Ana"), unchangedLocal, { ...editedLocal, name: "Quinn R." }, addedLocal]),
    );
    const filtered = globalIdentityRows(rows);
    expect(filtered.map((each) => [each.identity.key, each.mark?.kind])).toEqual([
      ["who_a", undefined],
      ["who_loc_edit", "changed"],
      ["who_loc_new", "added"],
      ["who_loc_del", "removed"],
    ]);
  });
});

describe("applyRevision (I6)", () => {
  it("sends the revision on screen only when it is the latest the page has read", () => {
    expect([applyRevision(4, 4), applyRevision(5, 4), applyRevision(4, undefined)]).toEqual([4, undefined, undefined]);
  });
});

describe("useReviewing (C14)", () => {
  const Probe = () => <span>{useReviewing() === undefined ? "free" : "held"}</span>;
  const layer = (mode: Layer["mode"]) => ({ mode }) as Layer;
  const seen = (value: Layer | undefined) => renderToStaticMarkup(<LayerContext value={value}><Probe /></LayerContext>);

  it("holds live writes only while a proposal is under review", () => {
    expect([seen(undefined), seen(layer("reviewing")), seen(layer("applied")), seen(layer("discarded")), seen(layer("missing"))]).toEqual([
      "<span>free</span>",
      "<span>held</span>",
      "<span>free</span>",
      "<span>free</span>",
      "<span>free</span>",
    ]);
  });
});
