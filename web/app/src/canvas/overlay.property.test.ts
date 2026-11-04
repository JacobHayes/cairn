// C7: over generated cards and lines up to the limits, the focus of a line (`lineOverlay`) holds
// the line's two end cards, everything inside them and every frame around them in focus, lights the
// line and every line between what its ends hold, and leaves every other card and line out of
// focus. The reference below walks each card's whole chain of parents by its own index, not by the
// overlay's single pass. The cases come from a seeded generator, so a run is the same every time;
// every case must pass, and a failure prints the case that broke it.
import { CONTAINMENT_DEPTH_MAX, EDGE_COUNT_PER_NODE_MAX, NODE_COUNT_MAX } from "@cairn/client";
import { describe, expect, test } from "vitest";

import { lineIdOf, lineOf, type CanvasModel, type Card, type Line } from "./model.ts";
import { lineOverlay } from "./overlay.ts";

/** A small seeded generator (mulberry32): the same seed always draws the same numbers. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const card = (key: string, parent: string | undefined): Card => ({ key, kind: "action", title: key, parent, stage: false, collapsed: false, rolledUp: [], hiddenPrerequisites: [], matched: false, journey: undefined });

/** The most lines a graph of `cards` nodes holds: a node's edges in and out together are at most EDGE_COUNT_PER_NODE_MAX, and each line counts at both of its ends. */
const linesMax = (cards: number) => Math.floor((cards * EDGE_COUNT_PER_NODE_MAX) / 2);

/** A random forest no deeper than `depth`, and `lines` lines between distinct cards, none doubled; with `saturated`, every card on exactly the most lines (card i with the next EDGE_COUNT_PER_NODE_MAX / 2 around a ring). */
function generated(seed: number, shape: { cards: number; depth: number; lines: number; saturated?: true }): CanvasModel {
  if (shape.cards > NODE_COUNT_MAX || shape.depth > CONTAINMENT_DEPTH_MAX || shape.lines > linesMax(shape.cards)) {
    throw new Error("the shape is past the limits");
  }
  const next = generator(seed);
  const between = (max: number) => Math.floor(next() * max);
  const depths: number[] = [];
  const cards: Card[] = [];
  for (let at = 0; at < shape.cards; at += 1) {
    const candidates = cards.map((_, each) => each).filter((each) => (depths[each] ?? 0) + 1 < shape.depth);
    const parent = candidates.length > 0 && next() < 0.8 ? candidates[between(candidates.length)] : undefined;
    depths.push(parent === undefined ? 0 : (depths[parent] ?? 0) + 1);
    cards.push(card(`n_${String(at)}`, parent === undefined ? undefined : `n_${String(parent)}`));
  }
  const lines = new Map<string, Line>();
  const ring = shape.saturated === true ? EDGE_COUNT_PER_NODE_MAX / 2 : 0;
  for (let at = 0; at < shape.cards * ring; at += 1) {
    const [from, to] = [`n_${String(at % shape.cards)}`, `n_${String((at % shape.cards + 1 + Math.floor(at / shape.cards)) % shape.cards)}`];
    lines.set(lineIdOf(from, to), lineOf(lineIdOf(from, to), from, to, [{ requirement: from, dependent: to, kind: "requires", holds: false, sentence: "" }]));
  }
  for (let tries = 0; lines.size < shape.lines && tries < shape.lines * 4; tries += 1) {
    const [from, to] = [`n_${String(between(shape.cards))}`, `n_${String(between(shape.cards))}`];
    if (from !== to) {
      lines.set(lineIdOf(from, to), lineOf(lineIdOf(from, to), from, to, [{ requirement: from, dependent: to, kind: "requires", holds: false, sentence: "" }]));
    }
  }
  if (shape.saturated === true && lines.size !== shape.lines) {
    throw new Error(`the ring drew ${String(lines.size)} lines, not ${String(shape.lines)}`);
  }
  return { cards, lines: [...lines.values()] };
}

/** The keys from `key` up through every parent. */
function chain(parents: ReadonlyMap<string, string | undefined>, key: string): string[] {
  const found: string[] = [];
  for (let at: string | undefined = key; at !== undefined; at = parents.get(at)) {
    found.push(at);
  }
  return found;
}

/** What the focus of `line` must hold, from the definition alone: the cards in focus and the lines lit. */
function expected(model: CanvasModel, line: Line) {
  const parents = new Map(model.cards.map((each) => [each.key, each.parent]));
  const cards = new Set<string>();
  for (const each of model.cards) {
    const up = chain(parents, each.key);
    // Inside an end (or an end itself), or a frame around an end: the chain of an end reaches this card.
    if (up.includes(line.from) || up.includes(line.to) || chain(parents, line.from).includes(each.key) || chain(parents, line.to).includes(each.key)) {
      cards.add(each.key);
    }
  }
  const lines = new Set<string>([line.id]);
  for (const each of model.lines) {
    if (chain(parents, each.from).includes(line.from) && chain(parents, each.to).includes(line.to)) {
      lines.add(each.id);
    }
  }
  return { cards, lines };
}

function expectFocus(label: string, model: CanvasModel, line: Line): void {
  const overlay = lineOverlay(line, model, "focus");
  const want = expected(model, line);
  const cards = new Set(Object.keys(overlay.marks));
  const lines = new Set(Object.keys(overlay.lines));
  expect({ label, cards: [...cards].sort(), lines: [...lines].sort(), dim: overlay.dim }).toEqual({ label, cards: [...want.cards].sort(), lines: [...want.lines].sort(), dim: true });
}

describe("the focus of a line over generated graphs (C7)", () => {
  // Cost, at the limits (2,000 nodes, depth 16, 64 edges in and out per node, so 2,000 x 64 / 2 =
  // 64,000 lines): one pass over the cards, each walking at most 16 parents, and one over the
  // lines, each walking two chains of at most 16 and allocating nothing: 2,000 x 16 + 64,000 x 32
  // is about 2 million steps, in the milliseconds. The last shape is that many lines.
  test("from a handful of cards to the node limit, at every depth", () => {
    const shapes: [Parameters<typeof generated>[1], number][] = [
      [{ cards: 6, depth: 3, lines: 5 }, 30],
      [{ cards: 40, depth: 4, lines: 60 }, 30],
      [{ cards: 150, depth: CONTAINMENT_DEPTH_MAX, lines: 300 }, 10],
      [{ cards: NODE_COUNT_MAX, depth: CONTAINMENT_DEPTH_MAX, lines: 4000 }, 2],
      [{ cards: NODE_COUNT_MAX, depth: CONTAINMENT_DEPTH_MAX, lines: linesMax(NODE_COUNT_MAX), saturated: true }, 2],
    ];
    for (const [shape, seeds] of shapes) {
      for (let seed = 1; seed <= seeds; seed += 1) {
        const model = generated(seed, shape);
        const next = generator(seed + 1000);
        const line = model.lines[Math.floor(next() * model.lines.length)];
        if (line === undefined) {
          throw new Error(`seed ${String(seed)} of ${JSON.stringify(shape)} drew no line`);
        }
        expectFocus(`seed ${String(seed)} of ${JSON.stringify(shape)}`, model, line);
      }
    }
  }, 60_000);

  test("a line to the deepest card of the deepest chain keeps every frame above it in focus", () => {
    const cards = Array.from({ length: CONTAINMENT_DEPTH_MAX }, (_, at) => card(`g${String(at)}`, at === 0 ? undefined : `g${String(at - 1)}`));
    const model: CanvasModel = { cards: [...cards, card("beside", undefined)], lines: [lineOf("beside->g15", "beside", "g15", [])] };
    const [line] = model.lines;
    if (line === undefined) {
      throw new Error("no line");
    }
    const marked = Object.keys(lineOverlay(line, model, "focus").marks);
    expect(marked).toHaveLength(CONTAINMENT_DEPTH_MAX + 1);
  });
});
