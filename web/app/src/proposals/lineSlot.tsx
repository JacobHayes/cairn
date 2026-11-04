// Where a selected line's card goes under a proposal's layer: inside the review rail, in place of
// the proposal's body. The canvas derives the line (what a drawn line stands for) and the rail owns
// the column, and the two are siblings, so the page hosts a slot: the rail draws the empty place
// (`RailLine`) and the canvas puts the card in it (`InRail`). The canvas also says where it draws
// each relationship at its zoom (`useDrawnLines`), so the rail offers only a line that is drawn.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { DrawnLine } from "../canvas/tiles.ts";

interface Slot {
  element: HTMLElement | null;
  place: (element: HTMLElement | null) => void;
  /** Where the canvas draws a relationship now. */
  lineOf: { of: LineOf };
  draw: (of: LineOf) => void;
}

/** Where the view draws the relationship from `requirement` to `dependent`, or why it draws none. */
export type LineOf = (requirement: string, dependent: string) => DrawnLine;

// With no canvas beside the rail, a relationship is addressed by its own two nodes, which the graph view then draws.
const OWN: { of: LineOf } = { of: (requirement, dependent) => ({ kind: "line", from: requirement, to: dependent }) };

const LineSlot = createContext<Slot | undefined>(undefined);

/** The page's host of the slot, around both the canvas and the rail. */
export function LineSlotHost({ children }: { children: ReactNode }) {
  const [element, place] = useState<HTMLElement | null>(null);
  const [lineOf, setLineOf] = useState(OWN);
  const draw = useCallback((of: LineOf) => { setLineOf({ of }); }, []);
  return <LineSlot value={{ element, place, lineOf, draw }}>{children}</LineSlot>;
}

/** The rail's place for the line's card. */
export function RailLine() {
  const slot = useContext(LineSlot);
  return <div className="stack" data-testid="rail-line" ref={slot?.place} />;
}

/** `children` drawn in the rail's place for the line's card, once the rail has made it; nothing without a rail. */
export function InRail({ children }: { children: ReactNode }) {
  const element = useContext(LineSlot)?.element;
  return element === null || element === undefined ? null : createPortal(children, element);
}

/** The canvas says where it draws each relationship. */
export function useDrawnLines(lineOf: LineOf): void {
  const draw = useContext(LineSlot)?.draw;
  useEffect(() => {
    draw?.(lineOf);
    // A canvas that goes leaves nothing behind: the rail addresses each relationship by its own nodes again.
    return () => { draw?.(OWN.of); };
  }, [draw, lineOf]);
}

/** Where the canvas beside the rail draws a relationship (by its own two nodes where there is no canvas). */
export function useLineOf(): LineOf {
  return useContext(LineSlot)?.lineOf.of ?? OWN.of;
}
