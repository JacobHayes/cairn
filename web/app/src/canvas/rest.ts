// Resting the pointer on a card or a line focuses it, as selecting does (C7).
// The pointer enters a target and waits `TIP_SHOW_MS` before it is focused; leaving drops the
// focus at once. Every move restarts the wait so crossing cards flashes nothing. Escape drops
// the focus until the pointer leaves. While something is selected, resting is disabled.
import { TIP_SHOW_MS } from "../ui/tip.ts";

/** What the pointer rests on: a card (its node key) or a line, by its id and the cards it joins as drawn. */
export type RestTarget = { kind: "node"; id: string } | { kind: "line"; id: string; from: string; to: string };

function sameTarget(a: RestTarget | undefined, b: RestTarget | undefined): boolean {
  return a !== undefined && b !== undefined && a.kind === b.kind && a.id === b.id;
}

export interface RestController {
  enter: (target: RestTarget) => void;
  leave: () => void;
  dismiss: () => void;
  setDisabled: (disabled: boolean) => void;
  dispose: () => void;
}

/** Plain setTimeout controller for resting focus: zero xstate overhead, testable with fake timers. */
export function createRestController(onChange: (target: RestTarget | undefined) => void): RestController {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let focused: RestTarget | undefined;
  let dismissed: RestTarget | undefined;
  let disabled = false;

  const stopTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const setFocused = (next: RestTarget | undefined) => {
    if (sameTarget(focused, next) || (focused === undefined && next === undefined)) {
      return;
    }
    focused = next;
    onChange(next);
  };

  return {
    enter(target) {
      if (disabled) {
        return;
      }
      if (sameTarget(dismissed, target)) {
        return;
      }
      dismissed = undefined;
      if (sameTarget(focused, target)) {
        return;
      }
      stopTimer();
      setFocused(undefined);
      timer = setTimeout(() => {
        timer = undefined;
        if (!disabled) {
          setFocused(target);
        }
      }, TIP_SHOW_MS);
    },
    leave() {
      stopTimer();
      dismissed = undefined;
      setFocused(undefined);
    },
    dismiss() {
      stopTimer();
      if (focused !== undefined) {
        dismissed = focused;
        setFocused(undefined);
      }
    },
    setDisabled(next) {
      if (disabled === next) {
        return;
      }
      disabled = next;
      stopTimer();
      dismissed = undefined;
      if (disabled) {
        setFocused(undefined);
      }
    },
    dispose() {
      stopTimer();
    },
  };
}
