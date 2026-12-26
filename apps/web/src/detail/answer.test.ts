// B2: Save is enabled only for something new, and nothing is preselected.
import { describe, expect, it } from "vitest";

import type { Mutation } from "../data/writes.ts";
import { outgoing, refusalIsStale, type AnswerState } from "./answer.ts";

const fresh: AnswerState = { stored: undefined, storedReason: undefined, draft: undefined, reason: undefined, named: "" };
const decided: AnswerState = { ...fresh, stored: { boolean: true }, storedReason: "- cheaper" };

describe("what Save would send", () => {
  it("is nothing until something new is chosen, and a different answer starts with no reason", () => {
    expect(outgoing(fresh)).toBeUndefined();
    expect(outgoing({ ...decided, draft: { boolean: true } })).toBeUndefined();
    expect(outgoing({ ...fresh, draft: { boolean: false }, reason: "too slow" })).toEqual({ value: { boolean: false }, reason: "too slow" });
    expect(outgoing({ ...decided, draft: { boolean: false } })).toEqual({ value: { boolean: false }, reason: "" });
    expect(outgoing({ ...decided, reason: "- cheaper and faster" })).toEqual({ value: { boolean: true }, reason: "- cheaper and faster" });
  });
});

describe("typed days the engine has not passed", () => {
  it("leave nothing to save, even after a valid number was drafted", () => {
    const days: AnswerState = { ...fresh, stored: { days: 8 } };
    expect(outgoing({ ...days, draft: { days: 9 }, daysHeld: false })?.value).toEqual({ days: 9 });
    expect(outgoing({ ...days, draft: { days: 9 }, daysHeld: true })).toBeUndefined();
  });

  it("hold back only a days answer, so a decision that is no longer one saves", () => {
    expect(outgoing({ ...decided, draft: { boolean: false }, daysHeld: true })?.value).toEqual({ boolean: false });
  });
});

describe("a refusal", () => {
  const refused: Mutation[] = [{ op: "answer", decision: "n_d", value: { days: 12 } }];
  it("stands while Save would send just what was refused", () => {
    expect(refusalIsStale(refused, [{ op: "answer", decision: "n_d", value: { days: 12 } }])).toBe(false);
  });

  it("is set aside once the answer, its reason, or a new identity's name/scope differs, or nothing would be sent", () => {
    expect(refusalIsStale(refused, [{ op: "answer", decision: "n_d", value: { days: 10 } }])).toBe(true);
    expect(refusalIsStale(refused, [{ op: "answer", decision: "n_d", value: { days: 12 }, rationale: "the vendor said so" }])).toBe(true);
    expect(refusalIsStale(refused, undefined)).toBe(true);
    const localNew: Mutation[] = [
      { op: "create_identity", identity: { key: "who_new", name: "Ann", journey: "j_vendor" } },
      { op: "answer", decision: "n_who", value: { identity: "who_new" } },
    ];
    const sharedNew: Mutation[] = [
      { op: "create_identity", identity: { key: "who_new", name: "Ann" } },
      { op: "answer", decision: "n_who", value: { identity: "who_new" } },
    ];
    expect(refusalIsStale(localNew, localNew)).toBe(false);
    expect(refusalIsStale(localNew, sharedNew)).toBe(true);
  });
});
