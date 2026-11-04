// What a card says in plain words (the density call): the one date in its foot, a
// condition's "if" sentence, a snooze's target, a container's progress. Pure and apart from the
// components, so the unit tests read the same sentences the canvas draws.
import { isLeaf } from "../authoring/graph.ts";
import type { NodeKind } from "../detail/model.ts";
import { dateWords, daysUntil, dueWords, isSoon, lateWords, NEAR_DAYS, SOON_DAYS } from "../status/when.ts";
import type { DisplayState } from "../status/words.ts";
import type { Line, LineKind, LineLink, Tone } from "./model.ts";

/** What a card's foot knows about its node. */
export interface FootFacts {
  kind: NodeKind;
  state: DisplayState;
  today: string;
  due: string | undefined;
  latestStart: string | undefined;
  /** D3, F6: how many days past its due date, as the engine derived it; none when it is not overdue. */
  overdueDays: number | undefined;
  /** Still to do and in scope (`open`): a finished or ruled-out node has no date to give. */
  open: boolean;
  /** A milestone's effective date. */
  doneOn: string | undefined;
}

/**
 * The one date a card's foot gives, in words, with the tone it reads in: how late when late;
 * "Start by" when the node has not started and must within two weeks; else its due words
 * (warning ink within a week). A finished or ruled-out node has none (a milestone says
 * when it was done).
 */
export function footWords(facts: FootFacts): { words: string; tone: Tone } | undefined {
  const { kind, state, today, due, latestStart, overdueDays, open, doneOn } = facts;
  if (kind === "milestone" && state === "done") {
    return doneOn === undefined ? undefined : { words: `Done ${dateWords(doneOn, today)}`, tone: "plain" };
  }
  if (!open) {
    return undefined;
  }
  if (overdueDays !== undefined) {
    return { words: lateWords(overdueDays), tone: "bad" };
  }
  const started = state === "active";
  if (latestStart !== undefined && !started && !isLeaf(kind) && daysUntil(latestStart, today) <= NEAR_DAYS) {
    const left = daysUntil(latestStart, today);
    return { words: `Start by ${dateWords(latestStart, today)}`, tone: left < 0 ? "bad" : left <= SOON_DAYS ? "warn" : "plain" };
  }
  if (due === undefined) {
    return kind === "milestone" && doneOn !== undefined ? { words: dateWords(doneOn, today), tone: "plain" } : undefined;
  }
  return { words: dueWords(due, today, kind === "decision", undefined), tone: isSoon(due, today) ? "warn" : "plain" };
}

/** Progress as words: `3 of 10 done`. */
export function progressWords(done: number, total: number): string {
  return `${String(done)} of ${String(total)} done`;
}

/** What a marked-done container says: its kept work still pending, or how many of its nodes were skipped. */
export function markedDoneWords(keptPending: boolean, skipped: number): string {
  return keptPending ? "Kept work pending" : skipped === 0 ? "Marked done" : `Marked done \u00b7 ${String(skipped)} skipped`;
}

/** A checklist's progress as words: `7 of 11 ticked`. */
export function checklistWords(ticked: number, total: number): string {
  return `${String(ticked)} of ${String(total)} ticked`;
}

/** What each kind of line is called, and how the Key says to tell it apart: one table, for the Key and for a line's card. */
export const LINE_KIND_WORDS: Record<LineKind, { label: string; key: string }> = {
  requires: { label: "Needs", key: "the line ends in an arrow." },
  condition: { label: "Condition", key: "the line ends in a hollow diamond." },
};

/** What the Key says of a date relationship, which is drawn for the selected node only and is not a kind of edge. */
export const DATE_LINE_KEY = "Dates: a dashed line, shown for the selected node; an open arrowhead marks the later end when the order is fixed.";

/**
 * C1: what one edge says, in words, subject first: the dependent, then what it needs of the
 * requirement, or the answer it applies under. The ends are whatever the caller passes (quoted
 * titles for a hover, links for a card, which a link already sets off), so the two say the same
 * thing. A line drawn to a card that stands for the dependent says which (`inside`).
 */
export function edgeSentence<T>(edge: Pick<LineLink, "kind" | "holds" | "clause">, ends: { dependent: T; requirement: T; inside?: T | undefined; decision: (piece: { decision: string; title: string }) => T }): (T | string)[] {
  const { dependent, requirement, inside, decision } = ends;
  const subject: (T | string)[] = inside === undefined ? [dependent] : [dependent, " (inside ", inside, ")"];
  switch (edge.kind) {
    case "requires":
      return edge.holds ? [...subject, " needs ", requirement, ", and so does everything inside it"] : [...subject, " needs ", requirement];
    case "condition":
      if (edge.clause === undefined) {
        throw new Error("a condition line carries the condition it says");
      }
      return [...subject, " applies ", ...edge.clause.map((piece) => (typeof piece === "string" ? piece : decision(piece))), ", and waits for that answer"];
  }
}

const quoted = (title: string) => `"${title}"`;

/** The edge's sentence as one string, for a hover: every node name in quotes. */
export function edgeWords(edge: Pick<LineLink, "kind" | "holds" | "clause">, dependent: string, requirement: string, inside?: string): string {
  return edgeSentence(edge, { dependent: quoted(dependent), requirement: quoted(requirement), inside: inside === undefined ? undefined : quoted(inside), decision: (piece) => piece.title }).join("");
}

/** What a still-waiting or settled edge of `kind` is called: a requirement waits, a condition waits for its answer. */
const WAIT_WORDS: Record<LineKind, { waiting: string; settled: string }> = {
  requires: { waiting: "still waiting", settled: "holds nothing back now" },
  condition: { waiting: "waiting for the answer", settled: "answered" },
};

/** A condition that stops gating without an answer (its decision was skipped or ruled out) is not "answered". */
const UNANSWERED_SETTLED = "no longer waiting";

/** Whether a line still holds anything back, in the words of its strongest kind; none where there is no state. */
export function lineWaitWords(line: Pick<Line, "satisfied" | "kind"> & { edges?: readonly Pick<LineLink, "kind" | "answered">[] }): string | undefined {
  if (line.satisfied === undefined) {
    return undefined;
  }
  const unanswered = line.kind === "condition" && (line.edges ?? []).some((edge) => edge.kind === "condition" && edge.answered === false);
  return line.satisfied ? (unanswered ? UNANSWERED_SETTLED : WAIT_WORDS[line.kind].settled) : WAIT_WORDS[line.kind].waiting;
}

/** Whether an edge still holds its dependent back, in words; none where there is no state. */
export function waitWords(edge: Pick<LineLink, "waits" | "kind" | "answered">): string | undefined {
  if (edge.waits === undefined) {
    return undefined;
  }
  return edge.waits ? WAIT_WORDS[edge.kind].waiting : edge.kind === "condition" && edge.answered === false ? UNANSWERED_SETTLED : WAIT_WORDS[edge.kind].settled;
}
