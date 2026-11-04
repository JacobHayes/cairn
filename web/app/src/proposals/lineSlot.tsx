// Where a selected line's card goes under a proposal's layer: inside the review rail, in place of
// the proposal's body. The canvas derives the line (what a drawn line stands for) and the rail owns
// the column, and the two are siblings, so the page hosts a slot: the rail draws the empty place
// (`RailLine`) and the canvas puts the card in it (`InRail`). The canvas also says which card
// draws each node (`useDrawnCards`), so the rail names a line by the cards the view draws.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Slot {
  element: HTMLElement | null;
  place: (element: HTMLElement | null) => void;
  /** The key of the card that draws a node, as the canvas draws it now. */
  drawnAs: { of: (key: string) => string };
  draw: (of: (key: string) => string) => void;
}

const SAME = { of: (key: string) => key };

const LineSlot = createContext<Slot | undefined>(undefined);

/** The page's host of the slot, around both the canvas and the rail. */
export function LineSlotHost({ children }: { children: ReactNode }) {
  const [element, place] = useState<HTMLElement | null>(null);
  const [drawnAs, setDrawnAs] = useState(SAME);
  const draw = useCallback((of: (key: string) => string) => { setDrawnAs({ of }); }, []);
  return <LineSlot value={{ element, place, drawnAs, draw }}>{children}</LineSlot>;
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

/** The canvas says which card draws each node: itself, or the card it is rolled up into or folded under. */
export function useDrawnCards(drawnAs: (key: string) => string): void {
  const draw = useContext(LineSlot)?.draw;
  useEffect(() => {
    draw?.(drawnAs);
  }, [draw, drawnAs]);
}

/** The key of the card that draws `key` on the canvas beside the rail (the node's own where there is no canvas). */
export function useDrawnAs(): (key: string) => string {
  return useContext(LineSlot)?.drawnAs.of ?? SAME.of;
}
