import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import type { Graph } from "../authoring/graph.ts";
import { graphDiff } from "../proposals/model.ts";
import { namesOf } from "../proposals/words.ts";
import { LayerLine, LineCard, LINKS_FIRST } from "./LineCard.tsx";
import { lineOf, type Line, type LineLink } from "./model.ts";

const link = (index: number, extra: Partial<LineLink> = {}): LineLink => ({ requirement: `a${String(index)}`, dependent: `b${String(index)}`, kind: "requires", holds: false, sentence: "", ...extra });
const lineWith = (links: LineLink[]): Line => lineOf("s1->s2", "s1", "s2", links);
const html = (line: Line | null | undefined) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(LineCard, { line, ends: { from: "s1", to: "s2" }, title: (key: string) => key, has: (key: string) => key === "s1" })));
const count = (markup: string, attribute: string) => markup.split(attribute).length - 1;

describe("a line's card", () => {
  it("lists the first links of a line that stands for many and offers the rest, and lists a short line whole", () => {
    const many = html(lineWith(Array.from({ length: LINKS_FIRST + 7 }, (_, index) => link(index))));
    expect(count(many, "data-requirement=")).toBe(LINKS_FIRST);
    expect(many).toContain("edge-links-all");
    const few = html(lineWith([link(1), link(2)]));
    expect(count(few, "data-requirement=")).toBe(2);
    expect(few).not.toContain("edge-links-all");
  });

  it("links the decision a condition names, so a line between cards still opens it", () => {
    const markup = html(lineWith([link(1, { kind: "condition", clause: ["only if \"", { decision: "a1", title: "a1" }, "\" is yes"] })]));
    expect(markup).toContain(">a1</a>");
    expect(markup).toContain(">b1</a>");
    // Every name is a link to its own node, so a value that happens to read like another decision's title is not one.
    const twice = html(lineWith([link(1, { kind: "condition", clause: ["only if \"", { decision: "x", title: "Same" }, "\" is \"Same\" and \"", { decision: "y", title: "Same" }, "\" is yes"] })]));
    expect(twice).toMatch(/data-node="x"[^>]*>Same<\/a>.*&quot; is &quot;Same&quot; and &quot;<a data-node="y"/);
    expect(twice).not.toContain("&quot;&quot;");
  });

  it("says the view draws no line, and offers the ends the graph has, when the line is gone", () => {
    const missing = html(null);
    expect(missing).toContain("edge-missing");
    expect(count(missing, "<a ")).toBe(1);
  });
});

describe("a line's card in the review rail", () => {
  // The proposal removes the requirement and the node that was required: the graph after has no title for it.
  const before: Graph = { nodes: [{ key: "n_old", id: "old", kind: "action", title: "Old check" }, { key: "n_next", id: "next", kind: "action", title: "Next step", requires: ["n_old"] }] };
  const after: Graph = { nodes: [{ key: "n_next", id: "next", kind: "action", title: "Next step" }] };
  const model = { names: namesOf([before, after], { revision: 1 }), diff: graphDiff(before, after) };
  const removed = lineOf("n_old->n_next", "n_old", "n_next", [{ requirement: "n_old", dependent: "n_next", kind: "requires", holds: false, sentence: "" }]);
  const markup = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(LayerLine, { line: removed, ends: { from: "n_old", to: "n_next" }, has: (key: string) => key === "n_next", model })));

  it("names an end the proposal removes by the title the graph before gives it, in the head, the sentence and the way to it", () => {
    expect(markup).toContain("Next step waits on Old check");
    expect(markup).toContain(">Old check</a>");
    expect(markup).not.toContain("n_old<");
  });

  it("words the removal of a condition line restored with a removed node, though the proposal's requirements do not name it", () => {
    const edge: LineLink = { requirement: "n_old", dependent: "n_next", kind: "condition", holds: false, sentence: "", clause: [] };
    const condition = lineOf("n_old->n_next", "n_old", "n_next", [{ ...edge, removed: true }]);
    const quiet = { names: model.names, diff: { ...model.diff, edgesRemoved: [] } };
    const restored = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(LayerLine, { line: condition, ends: { from: "n_old", to: "n_next" }, has: () => true, model: quiet })));
    expect(restored).toContain('layer-word-removed">Removed</span>');
    const surviving = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(LayerLine, { line: { ...condition, edges: [edge] }, ends: { from: "n_old", to: "n_next" }, has: () => true, model: quiet })));
    expect(surviving).not.toContain("layer-word-removed");
  });
});
