// The canvas's resting focus (rest.ts) in React: plain setTimeout controller, pointer handlers,
// and the overlay a rested card or line draws (shared with click focus in focus.ts).
import type { Node } from "@xyflow/react";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

import type { DateEdge, LineEdge } from "./EdgeLine.tsx";
import { focusedOver, useTraceOf, type FocusSource, type FocusTarget } from "./focus.ts";
import { rolledLine, type CanvasModel } from "./model.ts";
import type { CanvasOverlay } from "./overlay.ts";
import { createRestController, type RestController, type RestTarget } from "./rest.ts";

/** The line the pointer is over as drawn (a date line is not one): its ends are the cards or tiles it runs between. */
function lineTarget(edge: LineEdge | DateEdge): RestTarget | undefined {
  return edge.type === "line" && edge.data !== undefined ? { kind: "line", id: edge.id, from: edge.data.line.from, to: edge.data.line.to } : undefined;
}

const NO_KEYS: readonly string[] = [];

type Handlers = Record<string, (...args: never[]) => void>;

/** `own` and `rest`'s handlers as one set: where both have a handler for an event, both run. */
export function bothHandle<T extends Handlers, R extends Handlers>(own: T, rest: R): T & R {
  const merged: Handlers = { ...own, ...rest };
  for (const [name, handle] of Object.entries(own)) {
    const other = rest[name];
    if (other !== undefined) {
      merged[name] = (...args: never[]) => { handle(...args); other(...args); };
    }
  }
  return merged as T & R;
}

export interface RestArgs {
  source: FocusSource | undefined;
  model: CanvasModel;
  /** What the canvas draws without resting: the proposal's marks, or the selection's focus. */
  overlay: CanvasOverlay | undefined;
  /** Cards at the far end of date lines, kept lit when resting on a node. */
  dated?: ReadonlySet<string> | undefined;
  /** Something is selected (a node, a line or several): its focus wins, and resting shows only the tip. */
  selected: boolean;
}

/** The overlay with the rested card or line's focus over it (the one selecting it draws: focus.ts), and the handlers that drive it from the pointer. */
export function useRestFocus({ source, model, overlay, dated, selected }: RestArgs) {
  const [target, setTarget] = useState<RestTarget | undefined>(undefined);
  const controllerRef = useRef<RestController | undefined>(undefined);
  controllerRef.current ??= createRestController(setTarget);
  const controller = controllerRef.current;

  useEffect(() => () => { controller.dispose(); }, [controller]);
  useEffect(() => {
    controller.setDisabled(selected);
  }, [controller, selected]);
  // Capture phase so Escape dismisses resting focus even when an open tooltip stops propagation.
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        controller.dismiss();
      }
    };
    document.addEventListener("keydown", dismiss, { capture: true });
    return () => { document.removeEventListener("keydown", dismiss, { capture: true }); };
  }, [controller]);

  const node = target?.kind === "node" ? target.id : undefined;
  const standing = useMemo(() => (node === undefined ? NO_KEYS : (model.cards.find((card) => card.key === node)?.rolledUp ?? NO_KEYS)), [node, model]);
  const trace = useTraceOf(source, node, standing);
  const rested = useMemo(() => {
    if (source === undefined || target === undefined || selected) {
      return overlay;
    }
    const line = target.kind === "line" ? rolledLine(model, target) : undefined;
    if (target.kind === "line" && line === undefined) {
      return overlay;
    }
    const focus: FocusTarget = line === undefined ? { kind: "node" } : { kind: "line", line };
    return focusedOver(overlay, focus, { trace, model, title: source.title, dated });
  }, [source, target, selected, trace, model, overlay, dated]);

  // The pointer only: a touch has no hover, and the keyboard selects.
  const touch = useRef(false);
  const toward = (event: ReactMouseEvent, next: RestTarget | undefined) => {
    if (next !== undefined && !touch.current && event.buttons === 0) {
      controller.enter(next);
    }
  };
  const leave = () => {
    controller.leave();
  };
  return {
    overlay: rested,
    root: {
      onPointerDownCapture: (event: ReactPointerEvent) => { touch.current = event.pointerType === "touch"; },
      onPointerMoveCapture: (event: ReactPointerEvent) => { touch.current = event.pointerType === "touch"; },
    },
    handlers: {
      onNodeMouseEnter: (event: ReactMouseEvent, card: Node) => { toward(event, { kind: "node", id: card.id }); },
      onNodeMouseMove: (event: ReactMouseEvent, card: Node) => { toward(event, { kind: "node", id: card.id }); },
      onNodeMouseLeave: leave,
      onEdgeMouseEnter: (event: ReactMouseEvent, line: LineEdge | DateEdge) => { toward(event, lineTarget(line)); },
      onEdgeMouseMove: (event: ReactMouseEvent, line: LineEdge | DateEdge) => { toward(event, lineTarget(line)); },
      onEdgeMouseLeave: leave,
      onMoveStart: leave,
    },
  };
}
