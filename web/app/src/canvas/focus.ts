// The focus of a node or a line (C7): the one place both selecting and resting resolve a target
// and build what the canvas draws for it. A node is traced (read from the derivation it is in:
// the graph after, or before for a node a proposal removes), a line, already resolved by the caller, keeps its two ends in focus;
// the overlay is the same whichever way the target came (the address, or the pointer resting).
import { valueOf } from "../data/keyed-read.ts";
import type { GraphNode } from "../detail/model.ts";
import { useProjected, type Held } from "./hooks.ts";
import { type CanvasModel, type Line, type Trace } from "./model.ts";
import { combined, lineOverlay, traceOverlay, type CanvasOverlay } from "./overlay.ts";

/** What a focus is read from: the derivation, the one before a proposal where there is a layer, the graph's nodes and the names the legend uses. */
export interface FocusSource {
  held: Held;
  /** The derivation before a proposal, where a node the proposal removes is still traced. */
  was?: Held | undefined;
  nodes: readonly GraphNode[];
  title: (key: string) => string;
}

/** What is focused: a node, or the line between two cards (as drawn: either end may be a tile or a card standing for hidden nodes). */
export type FocusTarget = { kind: "node" } | { kind: "line"; line: Line };

/** The trace of `key`, a node: from the graph before where the proposal removes it, over what a card standing for hidden nodes stands for (`standing`), as a selected one is traced. */
export function useTraceOf(source: FocusSource | undefined, key: string | undefined, standing: readonly string[]): Trace | undefined {
  const held = source?.was !== undefined && key !== undefined && !source.nodes.some((node) => node.key === key) ? source.was : source?.held;
  const own = useProjected(held, key === undefined ? undefined : { projection: "trace", key });
  // One walk from the card's node and every node it stands for; until it arrives, or if it fails, the node's own trace stands.
  const joined = useProjected(held, key === undefined || standing.length === 0 ? undefined : { projection: "trace", key, standing: [...standing] });
  return (joined.status === "current" ? joined.value : undefined) ?? valueOf(own);
}

/**
 * The overlay `target` draws over `marks` (the proposal's, if any): its focus (a node's trace, which
 * tags the cards it reaches; a line with its ends), with the marks kept under it. `trace` is the
 * node's, read by `useTraceOf`; `dated` the cards at the far end of its date lines.
 */
export function focusedOver(marks: CanvasOverlay | undefined, target: FocusTarget | undefined, read: { trace: Trace | undefined; model: CanvasModel; title: (key: string) => string; dated?: ReadonlySet<string> | undefined }): CanvasOverlay | undefined {
  const { trace, model, title, dated } = read;
  if (target === undefined) {
    return marks;
  }
  if (target.kind === "node") {
    return trace === undefined ? marks : combined(marks, traceOverlay(trace, model, title(trace.node), dated));
  }
  const { line } = target;
  return combined(marks, lineOverlay(line, model, `${title(line.from)} to ${title(line.to)}`));
}
