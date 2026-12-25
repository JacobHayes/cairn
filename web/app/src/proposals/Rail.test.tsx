// C14: the rail's Changes fold lists a requirement the proposal adds or removes as a way to the
// line the view draws for it; where the view draws none, the row says why instead of opening a view
// that says "no line". Ends drawn inside one card are walked in the browser.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Graph } from "../authoring/graph.ts";
import type { Violation } from "../data/writes.ts";
import type { LineOf } from "./lineSlot.tsx";
import type { Layer, LayerModel } from "./layer.ts";
import { ChangesFold, Violations } from "./Rail.tsx";
import { graphDiff } from "./model.ts";
import { namesOf } from "./words.ts";

const [group, access, plan, signoff] = [
  { key: "n_group", id: "group", kind: "group", title: "Setup" },
  { key: "n_a", id: "a", kind: "action", title: "Check access", parent: "n_group" },
  { key: "n_b", id: "b", kind: "action", title: "Run plan", parent: "n_group" },
  { key: "n_c", id: "c", kind: "action", title: "Sign off" },
] as const;
const before: Graph = { nodes: [group, access, plan, signoff] };
const after: Graph = { nodes: [group, access, { ...plan, requires: ["n_a"] }, { ...signoff, requires: ["n_b"] }] };
const model = { marks: {}, entries: [], draft: { destination_revision: 1, title: "Order the steps" }, diff: graphDiff(before, after), names: namesOf([before, after], { revision: 1 }) };

const fold = (lineOf: LineOf) => renderToStaticMarkup(<ChangesFold model={model} lineOf={lineOf} onPick={() => undefined} onLine={() => undefined} />);
const row = (markup: string, words: string) => markup.split("<li ").find((each) => each.includes(words)) ?? "";

describe("the Changes fold's requirement rows", () => {
  it("holds a row the view draws no line for, saying why in the names of the cards involved", () => {
    const why = (drawn: ReturnType<LineOf>) => row(fold(() => drawn), "Run plan now requires Check access");
    expect(why({ kind: "inside", card: "n_group" })).not.toContain("<button");
    expect(why({ kind: "inside", card: "n_group" })).toContain("Both are inside Setup, so no line is drawn.");
    expect(why({ kind: "none" })).toContain("No line is drawn for it in this view.");
  });
});

describe("Violations in the proposal rail", () => {
  const layer = { kind: "route", before: undefined, reviewing: undefined } as unknown as Layer;
  const makeModel = (violations: Violation[], afterGraph?: Graph): LayerModel =>
    ({
      draft: { destination_revision: 1, title: "Test proposal" },
      known: afterGraph !== undefined,
      preview: { violations },
      before,
      after: afterGraph,
      names: namesOf([before], { revision: 1 }),
      editable: false,
    }) as unknown as LayerModel;

  it("omits violations on rendered nodes in favour of a tree-order jump button, while keeping unrendered add_node and graph-level violations in the rail", () => {
    const violations: Violation[] = [
      { code: "unresolved_reference", message: "Sign off requires a missing node.", at: { subject: { node: "n_c" } } },
      { code: "unresolved_reference", message: "Check access requires a missing node.", at: { subject: { node: "n_a" } } },
      { code: "duplicate_key", message: "New node title cannot be empty.", at: { subject: { node: "n_new_unrendered" } } },
      { code: "unresolved_reference", message: "The route has a graph-level problem.", at: { subject: { route: "vendor-evaluation" } } },
    ];
    // Preview returned after: undefined, so displayed graph is `before` (which has n_a and n_c, NOT n_new_unrendered).
    const html = renderToStaticMarkup(<Violations layer={layer} model={makeModel(violations, undefined)} onPick={() => undefined} />);

    // Lead jump button counts the 2 rendered-node violations and targets the first in tree order (n_a before n_c).
    expect(html).toContain('data-testid="violations-on-nodes"');
    expect(html).toContain('data-node="n_a"');
    expect(html).toContain("2 problems on its nodes");

    // Rendered-node violations are not repeated as bullets in the rail.
    expect(html).not.toContain("Sign off requires a missing node.");
    expect(html).not.toContain("Check access requires a missing node.");

    // Unrendered add_node and graph-level violations MUST remain listed in the rail.
    expect(html).toContain("New node title cannot be empty.");
    expect(html).toContain("The route has a graph-level problem.");
  });
});
