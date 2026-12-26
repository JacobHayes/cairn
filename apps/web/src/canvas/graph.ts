// What a graph canvas draws, for a journey and for a route alike (C1 to C7, C14, C15): the view's
// level read from the derivation the worker holds, turned into the canvas model by the side that
// owns the cards' looks, laid out in the layout worker, and the overlay over it: the proposal
// layer's marks, and the focus of what is selected, which combine. A node selected is traced (a
// card standing for hidden nodes traces what they trace) and a line selected keeps its two ends in
// focus, both under a proposal's layer too; Reveal draws the traced nodes the view hides, and
// Frontier and Depth's Fade fade the rest. The two canvases (JourneyCanvas.tsx, RouteCanvas.tsx)
// supply their side, their actions and their chrome; nothing of this is written twice.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router";

import { errorWords, valueOf } from "../data/keyed-read.ts";
import { KINDS, type GraphNode, type Ready } from "../detail/model.ts";
import { journeyLayoutView, type LevelRequest } from "../journeys/requests.ts";
import { withRemoved, type Composed, type Layer } from "../proposals/layer.ts";
import { itemNode } from "../proposals/model.ts";
import type { Reveal } from "./GraphCanvas.tsx";
import { useLaidOut, useLevel, useProjected, type Held } from "./hooks.ts";
import { ancestorsOf } from "./ladder.ts";
import { datesAround, dateLinesOf } from "./dates.ts";
import { nodeTitle } from "../ui/gone.ts";
import { endsOf, joinLines, mergeViolations, rolledLine, violationsByNode, type CanvasModel, type DateLine, type Level } from "./model.ts";
import { useEditViolations } from "../ui/Finding.tsx";
import { focusedOver, useTraceOf, type FocusSource, type FocusTarget } from "./focus.ts";
import { marksOverlay, standsFor } from "./overlay.ts";
import type { GraphView } from "./settings.ts";
import { useViewLevel } from "./viewLevel.ts";

/**
 * One graph the canvas draws a level of: the derivation it is read from, its nodes, and how its
 * level becomes cards and lines (the side's own looks). `model` is none while the side is not
 * ready to draw (a journey waits for the nodes that are the viewer's).
 */
export interface Side {
  held: Held;
  nodes: readonly GraphNode[];
  model: ((level: Level) => CanvasModel) | undefined;
}

/**
 * What Reveal shows beside the view: the level with every kind and class and no filter or
 * search, less what the view does not draw (`drawn`, the view's own level under the same
 * collapse) and the trace does not touch. The traced nodes the view hides are drawn, ghosted
 * where not relevant.
 */
export function onlyTraced(model: CanvasModel, traced: ReadonlySet<string>, drawn: ReadonlySet<string>): CanvasModel {
  const out = new Set(model.cards.filter((card) => !drawn.has(card.key) && !standsFor(card).some((key) => traced.has(key))).map((card) => card.key));
  // A line to a card left out runs to the nearest card kept above it, as the view would have drawn it (C2).
  const byKey = new Map(model.cards.map((card) => [card.key, card]));
  const standIn = (key: string): string | undefined => {
    let at = byKey.get(key);
    while (at !== undefined && out.has(at.key)) {
      at = at.parent === undefined ? undefined : byKey.get(at.parent);
    }
    return at?.key;
  };
  const lines = joinLines(model.lines, standIn, (key) => nodeTitle(byKey.get(key)?.title)).map((joined) => joined.line);
  return { cards: model.cards.filter((card) => !out.has(card.key)), lines };
}

/** The model with each line marked selectable when `ids` (the lines the view's own level draws) holds it; every line is when there is no restriction. */
export function withSelectable(model: CanvasModel, ids: ReadonlySet<string> | undefined): CanvasModel {
  return ids === undefined ? model : { ...model, lines: model.lines.map((line) => ({ ...line, selectable: ids.has(line.id) })) };
}

/** What the trace reaches that has no card of its own (outside the step, folded into a container, or left out). */
export function outsideOf(trace: { upstream: string[]; downstream: string[] } | undefined, model: CanvasModel): number {
  const drawnAs = new Set(model.cards.map((card) => card.key));
  return trace === undefined ? 0 : [...trace.upstream, ...trace.downstream].filter((key) => !drawnAs.has(key)).length;
}

/**
 * The selected node's trace. A card standing for hidden nodes (a collapsed stage) traces what they
 * trace (C2, C7), so the line that leaves it is followed; what the card stands for is learned from
 * the drawn canvas, once it is.
 */
function useSelectionTrace(source: FocusSource, selected: string | undefined) {
  const [stands, setStands] = useState<{ node: string | undefined; keys: string[] }>({ node: undefined, keys: [] });
  const trace = useTraceOf(source, selected, stands.node === selected ? stands.keys : NO_NODE_KEYS);
  const learn = useCallback((rolledUp: string[]) => {
    setStands((was) => (was.node === selected && was.keys.join() === rolledUp.join() ? was : { node: selected, keys: rolledUp }));
  }, [selected]);
  return { trace, learn };
}

const NO_NODE_KEYS: readonly string[] = [];

export interface CanvasGraphArgs {
  view: GraphView;
  /** The graph drawn: the journey, or the route's shown graph. */
  side: Side;
  /** Under a proposal's layer, the graph as it is, at the same level, which supplies what the proposal removes, put back where it was. */
  was: Side | undefined;
  /** The before side is still being derived: the canvas waits for it, as what it draws changes then. */
  wait?: boolean;
  layer: Layer | undefined;
  /** The journey, for the stages that are current and the nodes Frontier lights; none for a route, which has neither. */
  ready: Ready | undefined;
  /** The one node that is selected and traced. */
  selected: string | undefined;
  /** The node the address names, which the level always draws (C7). */
  address: string | undefined;
  /** What the layout is of: another domain's positions never hint this one's. */
  domain: string;
  /** A node's title, for the trace's legend. */
  title: (key: string) => string;
  /** The line whose card is open, as `<from>~<to>` in the address; none for no line. */
  edge?: string | undefined;
  /** The selected node's Dates section is open and in view: its date lines are drawn only then. */
  datesOpen: boolean;
}

/** The whole graph's level under the same collapse, which Reveal draws from. */
function everythingOf(collapsed: string[]): LevelRequest {
  return { projection: "level", shown: KINDS, ...(collapsed.length === 0 ? {} : { collapsed }) };
}

/** The view's level (C2), and while Reveal is on, the whole graph's beside it under the same collapse, less what neither draws nor the trace reaches. */
function useComposed(args: { side: Side; was: Side | undefined; wait: boolean; layer: Layer | undefined; level: Level | undefined; own: Level | undefined; collapsed: string[]; revealed: ReadonlySet<string> | undefined; wasLevel: Level | undefined; wasFailed: boolean }) {
  const { side, was, wait, layer, level, own, collapsed, revealed, wasLevel, wasFailed } = args;
  const everything = useMemo<LevelRequest | undefined>(() => (revealed === undefined ? undefined : everythingOf(collapsed)), [revealed, collapsed]);
  const wholeRead = useProjected(side.held, everything);
  const whole = valueOf(wholeRead);
  const build = side.model;
  const wasBuild = was?.model;
  const composed = useMemo<Composed | undefined>(() => {
    const shown = revealed === undefined ? level : whole;
    if (level === undefined || shown === undefined || build === undefined || wait || (was !== undefined && wasLevel === undefined && !wasFailed)) {
      return undefined;
    }
    const drawn = build(shown);
    const kept = revealed === undefined ? drawn : onlyTraced(drawn, revealed, new Set(level.nodes.map((node) => node.key)));
    // A line opens its card only where the view's own level draws it; a line the proposal removes is drawn from the level before, and opens its card too.
    const selectable = own === shown && revealed === undefined ? undefined : new Set((own === undefined ? [] : build(own).lines).map((line) => line.id));
    if (layer?.model === undefined || wasBuild === undefined || wasLevel === undefined) {
      return { model: withSelectable(kept, selectable), removedLines: new Set(), shrunk: new Map() };
    }
    const composed = withRemoved(kept, wasBuild(wasLevel), layer.removed, layer.model.diff.edgesRemoved);
    return { ...composed, model: withSelectable(composed.model, selectable === undefined ? undefined : new Set([...selectable, ...composed.removedLines])) };
  }, [build, level, own, whole, revealed, was, wait, wasBuild, wasLevel, wasFailed, layer]);
  return { composed, error: errorWords(wholeRead) };
}

/** Preview violations mapped to displayed nodes (proposal layer + active edit-mode preview). */
function useGraphViolations(layer: Layer | undefined, nodes: readonly GraphNode[]) {
  const editViolations = useEditViolations();
  return useMemo(() => violationsByNode(mergeViolations(layer?.model?.preview.violations, editViolations), nodes), [layer, editViolations, nodes]);
}

/** What the canvas draws: the view's level laid out, the selected node's trace over it, what the highlights light, and what Reveal asks for. */
export function useCanvasGraph({ view, side, was, wait = false, layer, ready, selected, address, domain, title, edge, datesOpen }: CanvasGraphArgs) {
  const { nodes } = side;
  // What a focus is read from; a node the proposal removes is traced in the graph before, where it still is.
  const rest = useMemo<FocusSource>(() => ({ held: side.held, was: layer === undefined ? undefined : was?.held, nodes, title }), [side.held, was, layer, nodes, title]);
  const { trace, learn } = useSelectionTrace(rest, selected);
  // A node the proposal removes has no card in the graph after; its address is drawn from the level before, so the level after is asked for no node.
  const asked = layer !== undefined && address !== undefined && !nodes.some((node) => node.key === address) ? undefined : address;
  // Reveal is a moment, not an address: it ends when something else is selected.
  const [revealedFor, setRevealedFor] = useState<{ node: string | undefined; linked: number } | undefined>(undefined);
  const traced = useMemo(() => (trace === undefined ? undefined : new Set([trace.node, ...trace.upstream, ...trace.downstream])), [trace]);
  const revealed = revealedFor !== undefined && revealedFor.node === selected ? revealedFor : undefined;
  const traceOnly = revealed === undefined ? undefined : traced;
  const open = useMemo(() => (traceOnly === undefined ? [] : [...traceOnly].flatMap((key) => ancestorsOf(nodes, key))), [traceOnly, nodes]);
  const { depth, collapsed, request, level, own, error: levelError, faded, base: lit, badges } = useViewLevel({
    screen: "graph",
    state: view.state,
    nodes,
    selected: asked,
    ready,
    held: side.held,
    folds: view,
    unfold: open,
    alsoDrawn: traceOnly,
  });
  const removedAt = asked === address ? undefined : address;
  const wasRead = useLevel(was?.held, was?.nodes ?? NO_NODES, was === undefined ? undefined : request, removedAt);
  const { composed, error: wholeError } = useComposed({ side, was, wait, layer, level, own, collapsed, revealed: traceOnly, wasLevel: wasRead.level, wasFailed: wasRead.error !== undefined });
  const model = composed?.model;
  // Frontier, Fade's dimming and the viewer's expands and collapses keep the layout's positions; the step drawn, the Filter and the search lay it out afresh.
  const laidRead = useLaidOut(domain, journeyLayoutView(view.state, depth), model);
  const laidOut = valueOf(laidRead);
  // The line is the one the canvas draws: none when the view draws no such line, nothing yet before the first layout or when the level failed.
  const ends = edge === undefined ? undefined : endsOf(edge);
  // A line between two cards that hold others (two tiles) stands for every line between what they hold, so its card lists all of them.
  const line = edge === undefined || laidOut === undefined || levelError !== undefined ? undefined : ((ends === undefined ? undefined : rolledLine(laidOut.model, ends)) ?? null);
  const rolledUp = laidOut?.model.cards.find((card) => card.key === selected)?.rolledUp;
  useEffect(() => {
    if (rolledUp !== undefined) {
      learn(rolledUp);
    }
  }, [rolledUp, learn]);
  const { dates, farEnds } = useDateLines(side.held, side.nodes, !datesOpen ? undefined : traceOnly === undefined ? request : everythingOf(collapsed), selected);
  const overlay = useMemo(() => {
    if (laidOut === undefined) {
      return undefined;
    }
    const marks = layer?.model === undefined ? undefined : marksOverlay("What the proposal changes", layer.model.marks, laidOut.model, layer.model.diff, composed);
    // The focus: the selected node's trace, else the selected line's ends; the marks stay under either.
    const target: FocusTarget | undefined = selected !== undefined ? { kind: "node" } : line === undefined || line === null ? undefined : { kind: "line", line };
    return focusedOver(marks, target, { trace, model: laidOut.model, title, dated: farEnds });
  }, [selected, trace, line, laidOut, layer, composed, title, farEnds]);
  const violations = useGraphViolations(layer, nodes);
  return {
    depth, trace, faded, laidOut, line, dates, overlay, violations, rest, lit, badges, layer,
    revealed: revealed?.linked,
    error: levelError ?? wholeError ?? errorWords(laidRead),
    reveal: (linked: number) => { setRevealedFor({ node: selected, linked }); },
    hide: () => { setRevealedFor(undefined); },
  };
}

const NO_NODES: readonly GraphNode[] = [];
const NO_DATES: DateLine[] = [];

/**
 * The nodes a first fit frames under the layer, in the order the rail lists them: those waiting on a choice, then the other nodes the proposal marks, then the ends of the requirements it changes. Empty while the destination after is still being derived (a preview that finished without one, an invalid proposal's, is not waited for): the canvas waits for it, as what it draws changes then.
 */
export function changedKeys(layer: Layer): string[] | undefined {
  const model = layer.model;
  if (model === undefined) {
    return undefined;
  }
  if (!model.known && !model.previewed && layer.mode === "reviewing" && model.previewError === undefined) {
    return [];
  }
  // The rail's own order: the items waiting on a choice as its fold lists them, then its changes.
  const waiting = (model.draft.items ?? []).flatMap((item, index) => (model.unresolved.has(index) ? [itemNode(item)] : [])).filter((key): key is string => key !== undefined);
  const keys = [...waiting, ...model.entries.map((entry) => entry.key), ...[...model.diff.edgesAdded, ...model.diff.edgesRemoved].flatMap((edge) => [edge.node, edge.requires])];
  return keys.length === 0 ? undefined : [...new Set(keys)];
}

/**
 * Where the canvas is asked to go: what a navigation asked for (its `reveal` state), else, while
 * the location is still the one the canvas mounted at, the node its address names, centred once. Any
 * navigation changes the location, so an opening request is gone for good and never comes back to
 * centre the first node after a later reveal.
 */
export function useRevealed(selected: string | undefined): Reveal | undefined {
  const location = useLocation();
  const [opened] = useState(() => ({ key: location.key, node: selected }));
  const asked = (location.state as { reveal?: { key: string; how: Reveal["how"] } } | null)?.reveal;
  return useMemo<Reveal | undefined>(() => {
    if (asked !== undefined) {
      return { key: asked.key, how: asked.how, id: location.key };
    }
    return opened.key === location.key && opened.node !== undefined ? { key: opened.node, how: "centre", id: location.key } : undefined;
  }, [asked, opened, location.key]);
}

/**
 * C1: the selected node's date lines, drawn while it alone is selected and its Dates section is
 * open (no `request` otherwise), and the cards at their far ends, which stay in focus. The level
 * carries the relationships for the card its query selects only, so they are a read of their own
 * that the layout never waits on.
 */
function useDateLines(held: Held, nodes: readonly GraphNode[], request: LevelRequest | undefined, selected: string | undefined) {
  const around = valueOf(useProjected(held, request === undefined || selected === undefined ? undefined : { ...request, selected }));
  return useMemo(() => {
    const card = around?.nodes.find((each) => each.key === selected || (each.rolled_up ?? []).includes(selected ?? ""))?.key;
    const dates = around === undefined ? NO_DATES : datesAround(dateLinesOf(around, [...nodes]), card);
    return { dates, farEnds: new Set(dates.map((line) => (line.from === card ? line.to : line.from))) };
  }, [around, selected, nodes]);
}
