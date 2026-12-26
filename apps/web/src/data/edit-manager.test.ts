// H5, H6: every write the tab sends is owned by the edit manager by its patch id, so writes
// from different views meet only through H5: one busy write per edit, an unrelated save leaves
// another write's problem alone, and a rejection waits to be dealt with.
import type { Answered, HttpFailure, Rejection } from "@cairn/client";
import { describe, expect, it } from "vitest";

import { aboutNode, renaming, startRoot } from "./edits.test-support.ts";
import { inFlightOf, pendingOf, problemsOf, startingProposalOf, submitWrite, unansweredOf, unlandedWords, type Sent } from "./edit-manager.ts";
import { CountingClock, FakeHost, deferred, settled } from "./fake.test-support.ts";
import { RESEND_COUNT_MAX, writeView, type WriteSnapshot } from "./write-machine.ts";
import { patchOf } from "./writes.ts";

const receipt = { patch_id: "p_x", domain: { journey: "j_one" }, content_hash: "h", revision: 4 };
const applied: Answered<HttpFailure> = { outcome: "answered", answer: { outcome: "applied", receipt, consequences: {} } };
const lost: Answered<HttpFailure> = { outcome: "failed", error: { status: 0, message: "network down" } };
const invalid: Rejection = { rejection: "invalid", violations: [{ at: {}, code: "limit_exceeded", message: "The title is too long" }] };
const refusal = (rejection: Rejection): Answered<HttpFailure> => ({ outcome: "rejected", rejection });

describe("one busy write per edit", () => {
  it("sends once when a control submits twice before React could re-render", async () => {
    const { host, submit } = await startRoot();
    host.answers = [applied, applied];
    submit(renaming("p_first"));
    submit(renaming("p_second"));
    await settled();
    expect(host.sent.map((patch) => patch.id)).toEqual(["p_first"]);
  });

  it("lets another edit's write go out beside it", async () => {
    const { host, submit } = await startRoot();
    host.answers = [deferred<Answered<HttpFailure>>().promise, applied];
    submit(renaming("p_a", "n_a"), aboutNode("n_a"));
    submit(renaming("p_b", "n_b"), aboutNode("n_b"));
    await settled();
    expect(host.sent.map((patch) => patch.id)).toEqual(["p_a", "p_b"]);
  });

  it("lets a new submit replace a write that was refused, and keeps none of the old", async () => {
    const { host, submit, writes } = await startRoot();
    host.answers = [refusal(invalid), applied];
    submit(renaming("p_old"));
    await settled();
    expect(Object.keys(writes())).toEqual(["p_old"]);
    submit(renaming("p_new"));
    await settled();
    expect(host.sent.map((patch) => patch.id)).toEqual(["p_old", "p_new"]);
    expect(writes()).toEqual({});
  });
});

describe("a write with no answer", () => {
  it("is not resolved by an unrelated save to the same journey, and stays until it is dealt with", async () => {
    const { host, edits, submit, advance, saves, writes } = await startRoot();
    host.answers = [lost, ...Array.from({ length: RESEND_COUNT_MAX }, () => lost)];
    submit(renaming("p_a", "n_a"), aboutNode("n_a"));
    await settled();
    // Resending, it is in flight and not yet a problem.
    expect(inFlightOf(writes())).toBe(1);
    expect(problemsOf(writes(), false)).toEqual([]);
    for (let resend = 0; resend < RESEND_COUNT_MAX; resend += 1) {
      await advance(15_000);
    }
    expect(inFlightOf(writes())).toBe(0);
    expect(problemsOf(writes(), false)).toEqual([expect.objectContaining({ id: "p_a", kind: "failed", retry: true, label: "Step n_a" })]);
    host.answers = [applied];
    submit(renaming("p_b", "n_b"), aboutNode("n_b"));
    await settled();
    expect(saves).toHaveLength(1);
    expect(problemsOf(writes(), false).map((problem) => problem.id)).toEqual(["p_a"]);
    // Discard is an event sent to the write that owns the problem.
    edits.send({ type: "discard", id: "p_a" });
    await settled();
    expect(problemsOf(writes(), false)).toEqual([]);
  });
});

describe("a rejection that arrives after the control is gone", () => {
  it("waits on the chip with its label and address, and is dropped for good by Discard", async () => {
    const held = deferred<Answered<HttpFailure>>();
    const first = await startRoot();
    first.host.answers = [held.promise];
    first.submit(renaming("p_a"));
    await settled();
    // The control is long gone by the time the answer comes.
    held.resolve(refusal({ rejection: "stale", conflicts: [{ of: { domain: { journey: "j_one" } }, expected: 3, current: 0 }], intervening: [] }));
    await settled();
    expect(problemsOf(first.writes(), false)).toEqual([
      { id: "p_a", kind: "rejected", message: expect.stringMatching(/deleted/) as string, label: "Step n_a", address: undefined, retry: false },
    ]);
    expect(first.host.sent).toHaveLength(1);
    first.edits.send({ type: "discard", id: "p_a" });
    await settled();
    expect(problemsOf(first.writes(), false)).toEqual([]);
  });

  it("keeps a stale rejection with where it happened, as a conflict", async () => {
    const host = new FakeHost();
    const first = await startRoot({ host });
    first.host.answers = [refusal({ rejection: "stale", conflicts: [{ of: { domain: { journey: "j_one" } }, expected: 3, current: 4 }], intervening: [] })];
    first.submit(renaming("p_a"));
    await settled();
    expect(problemsOf(first.writes(), false)).toEqual([
      expect.objectContaining({ id: "p_a", kind: "conflict", label: "Step n_a", address: "/journeys/j_one/n_a", retry: false }),
    ]);
  });
});

describe("what the chip says of a write", () => {
  const base = { id: "p_a", about: aboutNode(), command: { kind: "patch" as const, patch: renaming("p_a") } };
  const stale: Rejection = { rejection: "stale", conflicts: [], intervening: [] };

  it("calls a stale rejection a conflict and another refusal not saved, offers Retry only where a resend can help, and says nothing of a write still trying", () => {
    const words = (view: Parameters<typeof unlandedWords>[0], skewed = false) => {
      const found = unlandedWords(view, skewed);
      return found === undefined ? undefined : [found.kind, found.retry];
    };
    expect(words({ ...base, state: "rejected", rejection: stale })).toEqual(["conflict", false]);
    expect(words({ ...base, state: "rejected", rejection: invalid })).toEqual(["rejected", false]);
    expect(words({ ...base, state: "gone", removed: { node: "n_a" } })).toEqual(["rejected", false]);
    expect(words({ ...base, state: "stopped", failure: undefined }, true)).toEqual(["failed", true]);
    expect(words({ ...base, state: "stopped", failure: { status: 401, message: "sign in" } })).toEqual(["failed", true]);
    expect(words({ ...base, state: "unconfirmed", failure: { status: 0, message: "down" }, retrying: false })).toEqual(["failed", true]);
    expect(words({ ...base, state: "unconfirmed", failure: { status: 0, message: "down" }, retrying: true })).toBeUndefined();
    expect(words({ ...base, state: "sending" })).toBeUndefined();
  });

  it("says what was removed, and offers no way back to it", async () => {
    const { host, submit, writes } = await startRoot();
    host.answers = [refusal({ rejection: "stale", conflicts: [{ of: { domain: { journey: "j_one" } }, expected: 3, current: 0 }], intervening: [] })];
    submit(renaming("p_a"));
    await settled();
    const view = writeView(writes().p_a?.snapshot as WriteSnapshot);
    expect(view).toMatchObject({ state: "gone", removed: { journey: "j_one" } });
    expect(problemsOf(writes(), false)[0]).toMatchObject({ kind: "rejected", address: undefined });
  });
});

/** The write of `patch`, as a workflow or a control sends it. */
const sentOf = (patch: ReturnType<typeof renaming>, about = aboutNode(), check?: Sent["check"]): Sent => ({
  id: patch.id,
  command: { kind: "patch", patch },
  about,
  ...(check === undefined ? {} : { check }),
});

describe("waiting on a write", () => {
  it("is answered with the landing, and only when the write landed", async () => {
    const { host, edits } = await startRoot();
    host.answers = [applied];
    expect(await submitWrite(edits, sentOf(renaming("p_a")))).toMatchObject({ outcome: "applied" });
  });

  it("is answered none for a rejection, which the manager keeps for the person", async () => {
    const { host, edits, writes } = await startRoot();
    host.answers = [refusal(invalid)];
    expect(await submitWrite(edits, sentOf(renaming("p_a")))).toBeUndefined();
    expect(Object.keys(writes())).toEqual(["p_a"]);
  });

  it("is answered none, without sending, when another write of the edit is out", async () => {
    const { host, edits, submit, writes } = await startRoot();
    host.answers = [deferred<Answered<HttpFailure>>().promise, applied];
    submit(renaming("p_a"));
    await settled();
    expect(await submitWrite(edits, sentOf(renaming("p_b")))).toBeUndefined();
    expect(host.sent.map((patch) => patch.id)).toEqual(["p_a"]);
    expect(Object.keys(writes())).toEqual(["p_a"]);
  });

  it("is answered both times when the same write is sent twice, and goes out once", async () => {
    const { host, edits } = await startRoot();
    const held = deferred<Answered<HttpFailure>>();
    host.answers = [held.promise];
    const answers = [submitWrite(edits, sentOf(renaming("p_a"))), submitWrite(edits, sentOf(renaming("p_a")))];
    await settled();
    held.resolve(applied);
    expect(await Promise.all(answers)).toEqual([expect.objectContaining({ outcome: "applied" }), expect.objectContaining({ outcome: "applied" })]);
    expect(host.sent).toHaveLength(1);
  });

  it("is answered none when a lost write waits for Retry, and a Retry by hand resolves nothing but lands it", async () => {
    const { host, edits, advance, saves, writes } = await startRoot();
    host.answers = Array.from({ length: RESEND_COUNT_MAX + 1 }, () => lost);
    const waiting = submitWrite(edits, sentOf(renaming("p_a")));
    await settled();
    for (let resend = 0; resend < RESEND_COUNT_MAX; resend += 1) {
      await advance(15_000);
    }
    expect(await waiting).toBeUndefined();
    host.answers = [applied];
    edits.send({ type: "retry", id: "p_a" });
    await settled();
    expect(saves).toHaveLength(1);
    expect(writes()).toEqual({});
  });
});

/** The write of a proposal's `op`, as the review sends it. */
const closing = (op: "apply" | "discard" | "refresh", id: string): Sent => ({
  id,
  command: {
    kind: "proposal",
    call:
      op === "apply"
        ? { op, destination: { journey: "j_one" }, proposal: "pr_one", request: { patch_id: id, reviewed_revision: 4 } }
        : { op, destination: { journey: "j_one" }, proposal: "pr_one", request: { patch_id: id, base_revision: 4 } },
  },
  about: { edit: "proposal:pr_one", label: "Plan", address: "/journeys/j_one/proposals/pr_one" },
});

describe("waiting through a Retry on a write that closes a proposal", () => {
  it.each(["apply", "discard"] as const)("keeps waiting on a lost %s, and is answered by the Retry that lands it", async (op) => {
    const { host, edits, advance, writes } = await startRoot();
    host.proposed = Array.from({ length: RESEND_COUNT_MAX + 1 }, () => lost as never);
    const waiting = submitWrite(edits, closing(op, "p_a"));
    await settled();
    for (let resend = 0; resend < RESEND_COUNT_MAX; resend += 1) {
      await advance(15_000);
    }
    expect(Object.keys(writes())).toEqual(["p_a"]);
    host.proposed = [applied];
    edits.send({ type: "retry", id: "p_a" });
    expect(await waiting).toMatchObject({ outcome: "applied" });
  });

  it("is answered by the Retry that lands an apply that was not sent", async () => {
    const { host, edits } = await startRoot();
    host.proposed = [{ outcome: "failed", error: { status: 401, message: "sign in" } } as never, applied];
    const waiting = submitWrite(edits, closing("apply", "p_a"));
    await settled();
    edits.send({ type: "retry", id: "p_a" });
    expect(await waiting).toMatchObject({ outcome: "applied" });
  });

  it("is answered none by a refusal, since no Retry follows it", async () => {
    const { host, edits } = await startRoot();
    host.proposed = [refusal(invalid)];
    expect(await submitWrite(edits, closing("apply", "p_a"))).toBeUndefined();
  });

  it("is not waited on for another proposal write: a refresh lost past its resends answers none", async () => {
    const { host, edits, advance } = await startRoot();
    host.proposed = Array.from({ length: RESEND_COUNT_MAX + 1 }, () => lost as never);
    const waiting = submitWrite(edits, closing("refresh", "p_a"));
    await settled();
    for (let resend = 0; resend < RESEND_COUNT_MAX; resend += 1) {
      await advance(15_000);
    }
    expect(await waiting).toBeUndefined();
  });
});

describe("a waiting caller that goes, or a root that stops", () => {
  it("stops waiting when the caller does, and the write goes on to land and be saved", async () => {
    const { host, edits, saves, writes } = await startRoot();
    const held = deferred<Answered<HttpFailure>>();
    host.answers = [held.promise];
    const abort = new AbortController();
    const waiting = submitWrite(edits, sentOf(renaming("p_a")), abort.signal);
    await settled();
    abort.abort();
    expect(await waiting).toBeUndefined();
    held.resolve(applied);
    await settled();
    expect(saves).toHaveLength(1);
    expect(writes()).toEqual({});
  });

  it("is answered none, leaving no timer, when the root stops under it", async () => {
    const clock = new CountingClock();
    const { host, root, edits } = await startRoot({ clock });
    host.answers = [lost];
    const waiting = submitWrite(edits, sentOf(renaming("p_a")));
    await settled();
    expect(clock.pending.length).toBeGreaterThan(0);
    root.stop();
    expect(await waiting).toBeUndefined();
    expect(clock.pending).toEqual([]);
  });
});

describe("a check before the write is sent", () => {
  it("leaves only its own rejection when a stopped write of the edit is submitted again and refused", async () => {
    const { host, edits, writes } = await startRoot();
    host.answers = [{ outcome: "failed", error: { status: 401, message: "sign in" } }];
    await submitWrite(edits, sentOf(renaming("p_old")));
    expect(unansweredOf(writeView(writes().p_old?.snapshot as WriteSnapshot))).toBe("stopped");
    expect(await submitWrite(edits, sentOf(renaming("p_new"), aboutNode(), () => Promise.resolve(invalid)))).toBeUndefined();
    expect(Object.keys(writes())).toEqual(["p_new"]);
    expect(unansweredOf(writeView(writes().p_new?.snapshot as WriteSnapshot))).toBeUndefined();
    expect(writeView(writes().p_new?.snapshot as WriteSnapshot)).toMatchObject({ state: "rejected", rejection: invalid });
    expect(host.sent.map((patch) => patch.id)).toEqual(["p_old"]);
  });

  it("is kept as the rejection, and the write is not sent", async () => {
    const first = await startRoot();
    await submitWrite(first.edits, sentOf(renaming("p_a"), aboutNode(), () => Promise.resolve(invalid)));
    expect(problemsOf(first.writes(), false)).toEqual([expect.objectContaining({ id: "p_a", kind: "rejected", label: "Step n_a" })]);
    expect(first.host.sent).toEqual([]);
  });
});

describe("the writes of the other kinds", () => {
  const apply = (id: string): Sent => ({
    id,
    command: { kind: "proposal", call: { op: "apply", destination: { journey: "j_one" }, proposal: "pr_one", request: { patch_id: id, reviewed_revision: 4 } } },
    about: { edit: "proposal:pr_one", label: "Plan", address: "/journeys/j_one/proposals/pr_one" },
  });
  const upload: Sent = {
    id: "p_i",
    command: { kind: "import", request: { patch_id: "p_i", file: { format: 1, route: "r_one", name: "One", nodes: [] } as never } },
    about: { edit: "import:new-route", label: "One.yaml" },
  };

  it("hold a rejected proposal or import with the command it tried", async () => {
    const first = await startRoot();
    first.host.proposed = [{ outcome: "rejected", rejection: invalid }];
    first.host.imports = [refusal(invalid)];
    await submitWrite(first.edits, apply("p_a"));
    await submitWrite(first.edits, upload);
    expect(problemsOf(first.writes(), false).map((problem) => [problem.id, problem.kind])).toEqual([["p_a", "rejected"], ["p_i", "rejected"]]);
    expect(first.writes().p_i?.snapshot.context.command).toEqual(upload.command);
    expect(first.writes().p_a?.snapshot.context.command).toEqual(apply("p_a").command);
  });

});

describe("whether leaving the tab should ask", () => {
  it("holds while a write is out or may have committed, and not once everything is answered", async () => {
    const { host, submit, advance, writes } = await startRoot();
    expect(pendingOf(writes())).toBe(false);
    const held = deferred<Answered<HttpFailure>>();
    host.answers = [held.promise];
    submit(renaming("p_a", "n_a"), aboutNode("n_a"));
    await settled();
    expect(pendingOf(writes())).toBe(true);
    held.resolve(lost);
    await settled();
    expect(pendingOf(writes())).toBe(true);
    host.answers = [applied];
    await advance(15_000);
    expect(pendingOf(writes())).toBe(false);
  });

  it("does not hold for a write known not to have committed", async () => {
    const { host, submit, writes } = await startRoot();
    host.answers = [refusal(invalid)];
    submit(renaming("p_a"));
    await settled();
    expect(pendingOf(writes())).toBe(false);
  });
});

describe("the problems in order", () => {
  it("lists the writes that need the person in the order they were sent, whatever their kind", async () => {
    const { host, edits } = await startRoot();
    host.answers = [refusal(invalid)];
    host.imports = [refusal(invalid)];
    await submitWrite(edits, sentOf(renaming("p_a", "n_a"), aboutNode("n_a")));
    await submitWrite(edits, { id: "p_i", command: { kind: "import", request: { patch_id: "p_i", file: {} as never } }, about: { edit: "import:new-route" } });
    await submitWrite(edits, sentOf(patchOf({ target: { journey: "j_one" }, baseRevision: 3, mutations: [] }, "p_c"), aboutNode("n_c"), () => Promise.resolve(invalid)));
    expect(problemsOf(edits.getSnapshot().context.writes, false).map((problem) => problem.id)).toEqual(["p_a", "p_i", "p_c"]);
  });
});

describe("a route's first edit", () => {
  const starting = (id: string, route: string, extra: { proposalRevision?: number } = {}): Sent => ({
    id,
    command: { kind: "patch", patch: patchOf({ target: { route }, baseRevision: 3, mutations: [] }, id), proposal: `pr_${id}`, ...extra },
    about: { edit: `author:route:${route}:node-form:n_a` },
  });

  it("is out from its send until its page holds the proposal, only for its own route, and only as a start", async () => {
    const { host, edits, writes } = await startRoot();
    expect(startingProposalOf(writes(), "vendor")).toBe(false);
    const held = deferred<Answered<HttpFailure>>();
    host.answers = [held.promise, applied];
    void submitWrite(edits, starting("p_a", "vendor"));
    await settled();
    expect(startingProposalOf(writes(), "vendor")).toBe(true);
    expect(startingProposalOf(writes(), "other")).toBe(false);
    held.resolve(applied);
    await settled();
    // An edit added to a proposal that exists starts nothing.
    expect(startingProposalOf(writes(), "other")).toBe(false);
    void submitWrite(edits, { ...starting("p_b", "other", { proposalRevision: 2 }), about: { edit: "author:proposal:pr_x:node-form:n_b" } });
    await settled();
    expect(startingProposalOf(writes(), "other")).toBe(false);
  });
});
