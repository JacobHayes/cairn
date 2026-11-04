// C14: the rail's Changes fold lists a requirement the proposal adds or removes as a way to the
// line the view draws for it; where the view draws none, the row says why instead of opening a view
// that says "no line". Ends drawn inside one card are walked in the browser.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Graph } from "../authoring/graph.ts";
import type { LineOf } from "./lineSlot.tsx";
import { ChangesFold } from "./Rail.tsx";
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
