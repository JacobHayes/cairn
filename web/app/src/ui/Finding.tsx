// The one violation mark across canvas cards, collapsed roll-ups, tiles, list rows, and the
// inspector (DESIGN, Violations on nodes): a 16px filled square in error ink (matching blocked's
// square shape so colour is never the only cue), wrapped in a toggletip (`Tip`, kind="describe",
// tap) so hover, tap, and keyboard focus all reach the engine's violation message(s). Clicking
// selects the node; there is no dismiss button because violations must be fixed.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { violationNode, type Violation } from "../data/writes.ts";
import { Tip, TIP_TAPPED } from "./Tip.tsx";

/** The 16px x 16px error-ink filled square used by both `Finding` and the inspector lead lines. */
export function FindingIcon() {
  return (
    <svg className="finding-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="3" y="3" width="10" height="10" fill="currentColor" />
    </svg>
  );
}

export interface FindingProps {
  /** Engine violation messages (or roll-up summary lines), rendered one per line in the toggletip. */
  messages: readonly string[];
  /** Optional count of violated descendants rolled up into a collapsed container or tile. */
  count?: number | undefined;
  /** Accessible name for the button. */
  label?: string | undefined;
  /** Selects the node when clicked. */
  onSelect?: (() => void) | undefined;
  className?: string | undefined;
  testId?: string | undefined;
}

/** Compact 16px error-ink violation mark with toggletip and optional roll-up count. */
export function Finding({ messages, count, label, onSelect, className, testId = "violation-mark" }: FindingProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  // `Tip` with `tap` intercepts clicks in the capture phase and dispatches `TIP_TAPPED`,
  // so listen for it to also select the node on click/tap.
  useEffect(() => {
    const element = buttonRef.current;
    if (element === null) {
      return undefined;
    }
    const onTapped = () => {
      selectRef.current?.();
    };
    element.addEventListener(TIP_TAPPED, onTapped);
    return () => {
      element.removeEventListener(TIP_TAPPED, onTapped);
    };
  }, []);

  if (messages.length === 0) {
    return null;
  }

  const tip =
    messages.length === 1 ? (
      messages[0]
    ) : (
      <span className="finding-tip">
        {messages.map((message, index) => (
          <span key={index}>{message}</span>
        ))}
      </span>
    );

  const ariaLabel =
    label ??
    (count === undefined
      ? messages.length === 1
        ? "Violation"
        : `${String(messages.length)} violations`
      : `${String(count)} ${count === 1 ? "violation" : "violations"} inside`);

  const classes = ["finding-mark", count === undefined ? "" : "finding-rollup", "nodrag", className].filter(Boolean).join(" ");

  return (
    <Tip tip={tip} kind="describe" tap>
      <button
        ref={buttonRef}
        type="button"
        className={classes}
        aria-label={ariaLabel}
        data-testid={testId}
        data-count={count === undefined ? undefined : String(count)}
        onClick={(event) => {
          if (onSelect !== undefined) {
            event.stopPropagation();
            onSelect();
          }
        }}
      >
        <FindingIcon />
        {count === undefined ? null : <span className="finding-count">{count}</span>}
      </button>
    </Tip>
  );
}

// ---- Active edit-mode live-preview violations shared across canvas, list, and inspector ----

const NO_VIOLATIONS: readonly Violation[] = [];

const EditViolationsContext = createContext<readonly Violation[]>(NO_VIOLATIONS);
const EditViolationsSetContext = createContext<((next: readonly Violation[]) => void) | undefined>(undefined);

/** Structural equality for violation lists so publishing a fresh empty array never loops. */
function sameViolations(a: readonly Violation[], b: readonly Violation[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  return a.every((left, index) => {
    const right = b[index];
    return right !== undefined && left.code === right.code && left.message === right.message && violationNode(left) === violationNode(right) && left.at.field === right.at.field && left.at.path === right.at.path;
  });
}

/** Holds live-preview violations from the active node editor so canvas cards and list rows show the same mark as the inspector. */
export function EditViolationsProvider({ children }: { children: ReactNode }) {
  const [violations, setViolations] = useState<readonly Violation[]>(NO_VIOLATIONS);
  const publish = useCallback((next: readonly Violation[]) => {
    setViolations((prev) => (sameViolations(prev, next) ? prev : next.length === 0 ? NO_VIOLATIONS : next));
  }, []);
  return (
    <EditViolationsSetContext value={publish}>
      <EditViolationsContext value={violations}>{children}</EditViolationsContext>
    </EditViolationsSetContext>
  );
}

/** Active edit-mode live-preview violations, if any. */
export function useEditViolations(): readonly Violation[] {
  return useContext(EditViolationsContext);
}

/** Publishes the active node editor's live-preview violations while mounted; clears on unmount. */
export function usePublishEditViolations(violations: readonly Violation[]): void {
  const publish = useContext(EditViolationsSetContext);
  useEffect(() => {
    publish?.(violations);
  }, [publish, violations]);
  useEffect(() => () => { publish?.(NO_VIOLATIONS); }, [publish]);
}
