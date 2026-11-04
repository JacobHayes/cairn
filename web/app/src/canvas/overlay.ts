// `CanvasOverlay`: a layer drawn over a canvas's cards and lines without changing them, for
// what a screen wants to point at. Here it is the focus (C7), which selecting or resting on a node
// draws as its trace and on a line as the line with its ends, and the proposal layer's marks
// (C14), which the cards draw as a fill, an edge and a word in their own kind line. The two
// combine (`combined`): the marks stay and the focus fades what it leaves out. A traced card shows
// its tag; when the overlay dims, unmarked cards and the lines it does not light fade to the one
// fade level, so the marked set stands out without anything moving.
import { CHANGE_LEADS, DIFF_LABELS, edgeChanges, lineChange, type DiffKind, type DiffMark, type EdgeDiff } from "../proposals/model.ts";
import type { CanvasModel, Card, Line, Trace } from "./model.ts";

export type MarkTone = "ink" | "accent" | "good" | "warn" | "bad" | "plain";

/** What an overlay says about one card. */
export interface OverlayMark {
  tone: MarkTone;
  /** The tag it hangs, and what tests read. */
  label: string;
  /** More to say of the card, on the tag's hover (a diff's left-out node). */
  note?: string;
  /** A gravity contributor (an UNBLOCKS tag): a dot leads the tag, whose hover says it adds to the selected node's gravity. */
  contributor?: true;
  /** The tag is not drawn: the traced card itself, which the selection already shows. */
  quiet?: true;
  /** The card is going away: kept where it was, struck and ghosted (a proposal's removal). */
  ghost?: true;
  /** The proposal layer's mark (C14): the card is added, changed or removed, drawn as a fill, an edge and the word in its kind line, never a tag. */
  diff?: DiffKind;
  /** Under the proposal's layer with a focus: the trace's own mark for the card, which hangs its tag beside the change. */
  tag?: OverlayMark;
  /** A marked card the focus leaves out: its change stays drawn, and it takes the out-of-focus level like any card. */
  unfocused?: true;
}

/** The tag a card hangs: its trace mark, or under the proposal's layer the one it carries beside its change. */
export function tagOf(mark: OverlayMark | undefined): OverlayMark | undefined {
  return mark?.diff === undefined ? mark : mark.tag;
}

/** How a line is lit: ink (upstream) or accent (downstream), lit for a card a diff marks, or add or remove for a requirement the diff adds or removes. */
export type LineMark = "ink" | "accent" | "lit" | "add" | "remove";

const CHANGE_MARKS: Record<"added" | "removed", LineMark> = { added: "add", removed: "remove" };

/** Which of several marks one drawn line takes where it stands for lines marked differently (tiles join them): a change first, in the order the diff leads, then ink over accent over the plain lighting. */
export function leadingMark(marks: readonly LineMark[]): LineMark | undefined {
  const order: LineMark[] = [...CHANGE_LEADS.map((kind) => CHANGE_MARKS[kind]), "ink", "accent", "lit"];
  return order.find((mark) => marks.includes(mark));
}

/** A layer over a canvas: marks by card, lines it lights, and what it marks off this canvas. */
export interface CanvasOverlay {
  /** What it shows, for its legend (eg "Trace of Test plan"). */
  title: string;
  marks: Record<string, OverlayMark>;
  /** Line ids it lights, and how; with `dim`, every other line fades. */
  lines: Record<string, LineMark>;
  /** Fade what it does not mark. */
  dim: boolean;
  /** Nodes it marks that have no card on this canvas (outside the view, or with no stand-in). */
  outside: string[];
  /** Lines it lights that a focus over it leaves out: they keep their look and take the out-of-focus level. */
  unfocused?: ReadonlySet<string>;
}

/** C7: the trace's labels: the node traced, what it needs, what it unblocks. */
export const TRACE_LABELS = {
  traced: "selected",
  needs: "needs",
  unblocks: "unblocks",
  both: "needs and unblocks",
} as const;

/** What each card stands for: itself and the hidden nodes rolled up into it (C2). */
export function standsFor(card: Card): string[] {
  return [card.key, ...card.rolledUp];
}

/** What a card in a line's focus carries: it stays in focus and says nothing. */
export const FOCUS_MARK: OverlayMark = { tone: "plain", label: "focus", quiet: true };

/** C1: what a card at the far end of the selected node's date line carries: a mark that keeps it in focus and says nothing. */
export const DATED_MARK: OverlayMark = { tone: "plain", label: "dates", quiet: true };

function markOf(card: Card, trace: Trace, sets: { up: Set<string>; down: Set<string>; contributors: Set<string> }): OverlayMark | undefined {
  const keys = standsFor(card);
  if (keys.includes(trace.node)) {
    return { tone: "accent", label: TRACE_LABELS.traced, quiet: true };
  }
  const [up, down] = [keys.some((key) => sets.up.has(key)), keys.some((key) => sets.down.has(key))];
  const contributor = down && keys.some((key) => sets.contributors.has(key));
  if (up && down) {
    return { tone: "accent", label: TRACE_LABELS.both };
  }
  if (up) {
    return { tone: "ink", label: TRACE_LABELS.needs };
  }
  if (down) {
    return { tone: "accent", label: TRACE_LABELS.unblocks, ...(contributor ? { contributor: true as const } : {}) };
  }
  return undefined;
}

/**
 * C7: the trace of one node over a canvas, its tags and its lines. A line is upstream (ink) when
 * its source is needed and its target is needed or holds something needed (the node itself
 * included, so the containers around it count); downstream (accent) when its target is unblocked
 * and its source is unblocked or holds something unblocked; any other line rests. Rolled-up ends
 * follow their card's marks, and a line's kind or finished state never matters. `dated` are the
 * cards at the far end of the selected node's date lines: kept in focus, with no tag.
 */
export function traceOverlay(trace: Trace, model: CanvasModel, title: string, dated: ReadonlySet<string> = new Set()): CanvasOverlay {
  const sets = { up: new Set(trace.upstream), down: new Set(trace.downstream), contributors: new Set(trace.gravity_contributors) };
  const marks: Record<string, OverlayMark> = {};
  for (const card of model.cards) {
    // The card at the far end of a date line stays in focus without a tag: it is not part of the trace.
    const mark = markOf(card, trace, sets) ?? (dated.has(card.key) ? DATED_MARK : undefined);
    if (mark !== undefined) {
      marks[card.key] = mark;
    }
  }
  // A container holding a card at the far end of a date line stays in focus with it: a frame is never dimmed over contents that are not.
  const parentOf = new Map(model.cards.map((card) => [card.key, card.parent]));
  for (const key of dated) {
    for (let at = parentOf.get(key); at !== undefined; at = parentOf.get(at)) {
      marks[at] ??= DATED_MARK;
    }
  }
  const label = (key: string) => marks[key]?.label;
  const upward = (key: string) => label(key) === TRACE_LABELS.needs || label(key) === TRACE_LABELS.traced || label(key) === TRACE_LABELS.both;
  const downward = (key: string) => label(key) === TRACE_LABELS.unblocks || label(key) === TRACE_LABELS.traced || label(key) === TRACE_LABELS.both;
  // A card carries a side of the trace when it, or a card inside it, is on that side; the traced
  // card is on both, so the containers around it carry both.
  const carriers = (onSide: (key: string) => boolean) => {
    const carrying = new Set<string>();
    for (const card of model.cards.filter((each) => onSide(each.key))) {
      for (let at: string | undefined = card.key; at !== undefined && !carrying.has(at); at = parentOf.get(at)) {
        carrying.add(at);
      }
    }
    return carrying;
  };
  const [upCarriers, downCarriers] = [carriers(upward), carriers(downward)];
  const lines: Record<string, LineMark> = {};
  for (const line of model.lines) {
    if (label(line.from) === TRACE_LABELS.traced && label(line.to) === TRACE_LABELS.traced) {
      continue;
    }
    if (upward(line.from) && upCarriers.has(line.to)) {
      lines[line.id] = "ink";
    } else if (downCarriers.has(line.from) && downward(line.to)) {
      lines[line.id] = "accent";
    }
  }
  const drawn = new Set(model.cards.flatMap(standsFor));
  const outside = [...trace.upstream, ...trace.downstream].filter((key) => !drawn.has(key)).sort();
  return { title, marks, lines, dim: true, outside };
}

/**
 * C7: the focus of a selected or rested line over a canvas: the line, its two end cards and what
 * they stand for (the cards inside an end that is a container, and the containers around an end)
 * are in focus; every other card and line goes out of focus. A card standing for hidden nodes is
 * its own end, so what it stands for is in focus with it. Cost at the limits (2,000 nodes, depth
 * 16, 64 edges in and out per node, so 64,000 lines): one pass over the cards and one over the
 * lines, each walking at most 16 parents and allocating nothing per step, about two million steps
 * (overlay.property.test.ts).
 */
export function lineOverlay(line: Line, model: CanvasModel, title: string): CanvasOverlay {
  const parentOf = new Map(model.cards.map((card) => [card.key, card.parent]));
  const within = (key: string, ends: readonly string[]) => {
    for (let at: string | undefined = key; at !== undefined; at = parentOf.get(at)) {
      if (ends.includes(at)) {
        return true;
      }
    }
    return false;
  };
  const ends = [line.from, line.to];
  const [fromEnd, toEnd] = [[line.from], [line.to]];
  const marks: Record<string, OverlayMark> = {};
  for (const card of model.cards) {
    if (within(card.key, ends)) {
      marks[card.key] = FOCUS_MARK;
    }
  }
  // A frame holding an end stays in focus with it.
  for (const end of ends) {
    for (let at = parentOf.get(end); at !== undefined; at = parentOf.get(at)) {
      marks[at] ??= FOCUS_MARK;
    }
  }
  // A line joined from several (between two tiles, or two cards holding others) lights each line it joins, which a tiling then draws as one.
  const lines: Record<string, LineMark> = { [line.id]: "ink" };
  for (const each of model.lines) {
    if (within(each.from, fromEnd) && within(each.to, toEnd)) {
      lines[each.id] = "ink";
    }
  }
  return { title, marks, lines, dim: true, outside: [] };
}

/**
 * C7, C14: the proposal's marks with a focus over them (the trace of a node, or a line's ends):
 * every mark stays, the focus's tags hang beside the changes, and what the focus leaves out fades,
 * marked or not (the lowest opacity wins: a removed card's ghost goes to the out-of-focus level
 * like any card). Without marks the focus is the overlay.
 */
export function combined(marks: CanvasOverlay | undefined, focus: CanvasOverlay): CanvasOverlay {
  if (marks === undefined) {
    return focus;
  }
  const cards: Record<string, OverlayMark> = { ...focus.marks };
  for (const [key, mark] of Object.entries(marks.marks)) {
    const traced = focus.marks[key];
    cards[key] = traced !== undefined ? { ...mark, tag: traced } : focus.dim ? { ...mark, unfocused: true } : mark;
  }
  // A line a change draws keeps its look; the focus's ink and accent take the rest from the plain lighting beside a change.
  const lines: Record<string, LineMark> = { ...marks.lines, ...focus.lines };
  for (const [id, mark] of Object.entries(marks.lines)) {
    if (mark === "add" || mark === "remove") {
      lines[id] = mark;
    }
  }
  const unfocused = new Set(focus.dim ? Object.keys(marks.lines).filter((id) => focus.lines[id] === undefined) : []);
  return { title: focus.title, marks: cards, lines, dim: focus.dim, outside: [...new Set([...marks.outside, ...focus.outside])].sort(), unfocused };
}

/** The tone a kind of change takes on a line or a chip. */
const TONES: Record<DiffKind, MarkTone> = { added: "good", changed: "warn", removed: "bad" };

/** What the layer changes on a canvas that the marks alone do not say: the kept cards that lost nodes rolled up into them. */
export interface LayerDrawn {
  shrunk?: ReadonlyMap<string, string[]>;
}

/**
 * C14: the proposal layer's marks over a canvas: each card shows the mark of the node it stands
 * for, or of one rolled up into it (a kept card that lost nodes rolled up into it is changed);
 * lines into or out of a marked card are lit, a requirement the proposal adds is drawn as added
 * and one it removes as removed. Nothing dims by itself, so what a change leaves alone stays
 * readable (`combined` adds a focus over it). A marked node with no card is listed as outside.
 */
export function marksOverlay(title: string, marks: Record<string, DiffMark>, model: CanvasModel, diff?: EdgeDiff, drawn: LayerDrawn = {}): CanvasOverlay {
  const shown: Record<string, OverlayMark> = {};
  for (const card of model.cards) {
    const key = standsFor(card).find((each) => marks[each] !== undefined);
    const mark = key === undefined ? undefined : marks[key];
    const lost = drawn.shrunk?.get(card.key);
    if (mark !== undefined) {
      shown[card.key] = { tone: TONES[mark.kind], label: DIFF_LABELS[mark.kind], diff: mark.kind, ...(mark.note === undefined ? {} : { note: mark.note }), ...(mark.kind === "removed" ? { ghost: true as const } : {}) };
    } else if (lost !== undefined) {
      shown[card.key] = { tone: "warn", label: DIFF_LABELS.changed, diff: "changed", note: `${String(lost.length)} inside it removed` };
    }
  }
  // A line is drawn as added or removed by the edges it stands for (the one rule beside the diff), never by the cards at its ends.
  const changes = edgeChanges(diff);
  const lines: Record<string, LineMark> = {};
  for (const line of model.lines) {
    const change = lineChange(changes, line.edges);
    if (change !== undefined) {
      lines[line.id] = CHANGE_MARKS[change];
    } else if (shown[line.from] !== undefined || shown[line.to] !== undefined) {
      lines[line.id] = "lit";
    }
  }
  const present = new Set(model.cards.flatMap(standsFor));
  const outside = Object.keys(marks).filter((key) => !present.has(key)).sort();
  return { title, marks: shown, lines, dim: false, outside };
}
