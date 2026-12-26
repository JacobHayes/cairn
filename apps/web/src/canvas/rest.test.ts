// Resting focus: the tooltip's delay before anything fades, an instant return on leaving, no skip
// window across neighbours, and nothing at all while something is selected.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TIP_SHOW_MS } from "../ui/tip.ts";
import { createRestController, type RestTarget } from "./rest.ts";

const a: RestTarget = { kind: "node", id: "n_a" };
const b: RestTarget = { kind: "node", id: "n_b" };
const c: RestTarget = { kind: "line", id: "n_a->n_b", from: "n_a", to: "n_b" };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function resting() {
  let current: RestTarget | undefined;
  const controller = createRestController((next) => { current = next; });
  return {
    enter: (target: RestTarget) => { controller.enter(target); },
    leave: () => { controller.leave(); },
    dismiss: () => { controller.dismiss(); },
    select: (on: boolean) => { controller.setDisabled(on); },
    advance: (ms: number) => { vi.advanceTimersByTime(ms); },
    focused: () => current,
  };
}

describe("resting focus: Escape", () => {
  it("drops the focus, and a move over the same target does not bring it back until the pointer leaves", () => {
    const { enter, leave, dismiss, advance, focused } = resting();
    enter(a);
    advance(TIP_SHOW_MS);
    dismiss();
    expect(focused()).toBeUndefined();
    enter(a);
    advance(TIP_SHOW_MS * 2);
    expect(focused()).toBeUndefined();
    leave();
    enter(a);
    advance(TIP_SHOW_MS);
    expect(focused()).toEqual(a);
  });

  it("ends a wait in progress", () => {
    const { enter, dismiss, advance, focused } = resting();
    enter(a);
    dismiss();
    advance(TIP_SHOW_MS * 2);
    expect(focused()).toBeUndefined();
  });
});

describe("resting focus: the wait", () => {
  it("focuses after the tooltip's delay and not a moment before", () => {
    const { enter, advance, focused } = resting();
    enter(a);
    advance(TIP_SHOW_MS - 1);
    expect(focused()).toBeUndefined();
    advance(1);
    expect(focused()).toEqual(a);
  });

  it("a move within the target restarts the wait, and once focused does not drop the focus", () => {
    const { enter, advance, focused } = resting();
    enter(a);
    advance(TIP_SHOW_MS - 100);
    enter(a);
    advance(100);
    expect(focused()).toBeUndefined();
    advance(TIP_SHOW_MS - 100);
    expect(focused()).toEqual(a);
    enter(a);
    expect(focused()).toEqual(a);
  });

  it("leaving drops the focus in the same tick, and a wait in progress is forgotten", () => {
    const { enter, leave, advance, focused } = resting();
    enter(a);
    advance(TIP_SHOW_MS);
    leave();
    expect(focused()).toBeUndefined();
    enter(b);
    advance(TIP_SHOW_MS - 1);
    leave();
    advance(TIP_SHOW_MS * 2);
    expect(focused()).toBeUndefined();
  });

  it("never focuses while the pointer crosses cards 100 ms apart, and there is no skip window after a focus", () => {
    const { enter, leave, advance, focused } = resting();
    for (const target of [a, b, c]) {
      enter(target);
      advance(100);
      expect(focused()).toBeUndefined();
    }
    advance(TIP_SHOW_MS);
    expect(focused()).toEqual(c);
    // The focus drops the moment the pointer is on another target, which then waits the full delay.
    enter(a);
    expect(focused()).toBeUndefined();
    advance(TIP_SHOW_MS - 1);
    expect(focused()).toBeUndefined();
    advance(1);
    expect(focused()).toEqual(a);
    leave();
    enter(b);
    advance(TIP_SHOW_MS - 1);
    expect(focused()).toBeUndefined();
  });

});

describe("resting focus: selection", () => {
  it("does nothing while something is selected, and starts again when nothing is", () => {
    const { enter, select, advance, focused } = resting();
    select(true);
    enter(a);
    advance(TIP_SHOW_MS * 2);
    expect(focused()).toBeUndefined();
    select(false);
    enter(a);
    advance(TIP_SHOW_MS);
    expect(focused()).toEqual(a);
  });

  it("a selection made while resting drops the focus at once", () => {
    const { enter, select, advance, focused } = resting();
    enter(a);
    advance(TIP_SHOW_MS);
    select(true);
    expect(focused()).toBeUndefined();
  });

  it("the pointer leaving while something is selected does not bring the machine back on", () => {
    const { enter, leave, select, advance, focused } = resting();
    select(true);
    leave();
    enter(a);
    advance(TIP_SHOW_MS * 2);
    expect(focused()).toBeUndefined();
  });
});
