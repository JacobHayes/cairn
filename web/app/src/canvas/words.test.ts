// C1: the one sentence a relationship says on the canvas, subject first, every node name in quotes.
import { describe, expect, it } from "vitest";

import { joinLines, lineOf, type LineLink } from "./model.ts";
import { edgeSentence, edgeWords, lineWaitWords, waitWords } from "./words.ts";

/** A decision named in a condition, in quotes. */
const D = ['"', { decision: "n_d", title: "D" }, '"'] as const;
const link = (extra: Partial<LineLink>): LineLink => ({ requirement: "n_b", dependent: "n_a", kind: "requires", holds: false, sentence: "", ...extra });

describe("edgeWords", () => {
  it("says a requirement, and that it holds what is inside a container", () => {
    expect(edgeWords(link({}), "A", "B")).toBe('"A" needs "B"');
    expect(edgeWords(link({ holds: true }), "A", "B")).toBe('"A" needs "B", and so does everything inside it');
  });

  it("says the whole clause a condition applies under, and unless for a negated one", () => {
    expect(edgeWords(link({ kind: "condition", clause: ["only if ", ...D, " is yes"] }), "A", "D")).toBe('"A" applies only if "D" is yes, and waits for that answer');
    expect(edgeWords(link({ kind: "condition", clause: ["unless ", ...D, " is yes"] }), "A", "D")).toBe('"A" applies unless "D" is yes, and waits for that answer');
  });

  it("says which card stands for the dependent when the line is drawn to one around it", () => {
    expect(edgeWords(link({}), "A", "B", "Testing")).toBe('"A" (inside "Testing") needs "B"');
    expect(edgeWords(link({ kind: "condition", clause: ["only if ", ...D, " is yes"] }), "A", "D", "Testing")).toBe('"A" (inside "Testing") applies only if "D" is yes, and waits for that answer');
  });

  it("leaves the ends as the caller gives them, so a card can pass links", () => {
    expect(edgeSentence(link({}), { dependent: "<a>", requirement: "<b>", decision: (piece) => `<${piece.title}>` })).toEqual(["<a>", " needs ", "<b>"]);
    const gated = link({ kind: "condition", clause: ["only if ", ...D, " is yes"] });
    expect(edgeSentence(gated, { dependent: "<a>", requirement: "<b>", decision: (piece) => `<${piece.title}>` })).toEqual(["<a>", " applies ", "only if ", '"', "<D>", '"', " is yes", ", and waits for that answer"]);
  });
});

describe("a line's hover", () => {
  const edge = (index: number, kind: LineLink["kind"]) => link({ kind, sentence: `${kind} ${String(index)}` });

  it("names every edge, strongest kind first, so a weaker kind is not dropped", () => {
    const line = lineOf("b->a", "b", "a", [edge(1, "condition"), edge(2, "condition"), edge(3, "requires"), edge(4, "condition")]);
    expect(line.sentence).toBe("requires 3; condition 1; condition 2; condition 4");
  });

  it("cuts a long list to three and counts the rest", () => {
    const line = lineOf("b->a", "b", "a", [1, 2, 3, 4, 5, 6].map((index) => edge(index, "requires")));
    expect(line.sentence).toBe("requires 1; requires 2; requires 3; and 3 more");
  });
});

describe("what a line says of its state", () => {
  it("agrees with the sentence: a requirement waits, a condition waits for its answer", () => {
    expect([waitWords(link({ waits: true })), waitWords(link({ waits: false }))]).toEqual(["still waiting", "holds nothing back now"]);
    expect([waitWords(link({ kind: "condition", waits: true })), waitWords(link({ kind: "condition", waits: false }))]).toEqual(["waiting for the answer", "answered"]);
    expect(waitWords(link({}))).toBeUndefined();
    expect(lineWaitWords({ kind: "condition", satisfied: false })).toBe("waiting for the answer");
    expect(lineWaitWords({ kind: "condition", satisfied: true })).toBe("answered");
    expect(lineWaitWords({ kind: "requires", satisfied: false })).toBe("still waiting");
    expect(lineWaitWords({ kind: "requires", satisfied: true })).toBe("holds nothing back now");
    expect(lineWaitWords({ kind: "requires" })).toBeUndefined();
  });

  it("does not say answered when a condition stopped gating without an answer", () => {
    expect(waitWords(link({ kind: "condition", waits: false, answered: false }))).toBe("no longer waiting");
    expect(lineWaitWords({ kind: "condition", satisfied: true, edges: [link({ kind: "condition", answered: true }), link({ kind: "condition", answered: false })] })).toBe("no longer waiting");
  });
});

describe("a line drawn to a card that stands for the dependent", () => {
  const edge = link({ requirement: "n_d", dependent: "n_w", titles: { dependent: "Work", requirement: "D" }, sentence: '"Work" needs "D"' });
  const line = lineOf("n_d->n_w", "n_d", "n_w", [edge]);
  const stand = (key: string) => (key === "n_w" ? "n_box" : key);

  it("names the card when the zoomed-out view re-targets it, and not when the dependent is the card", () => {
    const [joined] = joinLines([line], stand, (key) => (key === "n_box" ? "Box" : key));
    expect(joined?.line.sentence).toBe('"Work" (inside "Box") needs "D"');
    const [same] = joinLines([line], (key) => key, (key) => key);
    expect(same?.line.sentence).toBe('"Work" needs "D"');
  });
});
