// Multi-element DOM picker overlay and pointer/keyboard capture hooks.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "../ui/kit.tsx";
import { describeElement, shortHoverLabel, type FeedbackElementDraft } from "./dom.ts";

interface HoverState {
  rect: DOMRect;
  label: string;
}

export interface PinnedElement {
  draft: FeedbackElementDraft;
  node: Element | null;
}

function isFeedbackUi(el: Element | null): boolean {
  return el !== null && el.closest("[data-feedback-ui]") !== null;
}

function liveRect(item: PinnedElement): DOMRect | null {
  if (item.node !== null && item.node.isConnected) {
    return item.node.getBoundingClientRect();
  }
  const r = item.draft.rect;
  return r === undefined ? null : new DOMRect(r.x, r.y, r.width, r.height);
}

interface PickerCallbacks {
  active: boolean;
  onToggleElement: (item: PinnedElement, keepPicking: boolean) => void;
  onCancel: () => void;
}

/** Captures pointer hover and clicks while element-picking mode is active. */
export function useElementPicker({ active, onToggleElement, onCancel }: PickerCallbacks): HoverState | null {
  const [hover, setHover] = useState<HoverState | null>(null);

  useEffect(() => {
    if (!active) {
      setHover(null);
      return undefined;
    }
    const onMove = (event: MouseEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (target === null || isFeedbackUi(target)) {
        setHover(null);
        return;
      }
      setHover({ rect: target.getBoundingClientRect(), label: shortHoverLabel(target) });
    };
    const onClick = (event: MouseEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (target === null || isFeedbackUi(target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onToggleElement({ draft: describeElement(target), node: target }, event.shiftKey);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [active, onToggleElement, onCancel]);

  return hover;
}

function PinnedHighlights({ pinned }: { pinned: readonly PinnedElement[] }) {
  return (
    <>
      {pinned.map((item, index) => {
        const rect = liveRect(item);
        if (rect === null || rect.width === 0 || rect.height === 0) {
          return null;
        }
        return (
          <div
            key={`${item.draft.selector}-${String(index)}`}
            className="fb-pick-pinned"
            data-feedback-ui=""
            data-overhang=""
            style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
          >
            <span className="fb-pick-badge" data-overhang="">
              {index + 1}
            </span>
          </div>
        );
      })}
    </>
  );
}

function PickerBar({ count, onDone, onCancel }: { count: number; onDone: () => void; onCancel: () => void }) {
  return (
    <div id="fb-pick-bar" className="fb-pick-bar" data-feedback-ui="" data-testid="feedback-pick-bar" role="status">
      <span>
        {count === 0
          ? "Click an element to attach it (Shift+click for multiple)"
          : `${String(count)} selected - Shift+click to add more`}
      </span>
      <span className="fb-pick-bar-actions">
        {count > 0 ? (
          <Button primary onClick={onDone} data-testid="feedback-pick-done">
            Done
          </Button>
        ) : null}
        <Button onClick={onCancel} data-testid="feedback-pick-cancel">
          Cancel
        </Button>
      </span>
    </div>
  );
}

interface PickerOverlaysProps {
  active: boolean;
  hover: HoverState | null;
  pinned: readonly PinnedElement[];
  onDone: () => void;
  onCancel: () => void;
}

/** Renders the dashed hover box, numbered pinned highlights, and top picker control bar. */
export function PickerOverlays({ active, hover, pinned, onDone, onCancel }: PickerOverlaysProps) {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!active && pinned.length === 0) {
      return undefined;
    }
    const refresh = () => {
      setTick((value) => value + 1);
    };
    window.addEventListener("scroll", refresh, true);
    window.addEventListener("resize", refresh);
    return () => {
      window.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
    };
  }, [active, pinned.length]);

  if (!active && pinned.length === 0) {
    return null;
  }

  return createPortal(
    <>
      <PinnedHighlights pinned={pinned} />
      {active && hover !== null ? (
        <div
          id="fb-pick-box"
          className="fb-pick-box"
          data-feedback-ui=""
          data-overhang=""
          style={{ top: hover.rect.top, left: hover.rect.left, width: hover.rect.width, height: hover.rect.height }}
        >
          <span className="fb-pick-label" data-overhang="">
            {hover.label}
          </span>
        </div>
      ) : null}
      {active ? <PickerBar count={pinned.length} onDone={onDone} onCancel={onCancel} /> : null}
    </>,
    document.body,
  );
}
