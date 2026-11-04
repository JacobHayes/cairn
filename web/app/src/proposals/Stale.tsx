// I6: a proposal whose destination moved since it was drafted. It shows what moved: for a
// journey, the patches committed since (its last ones, one per revision, from its history);
// for anything else, each record the intervening events touched. Refreshing drafts it again on the
// destination as it stands, the reviewer's choices carried over, at a new revision, so it is
// reviewed again before it can be applied.
import type { Schema } from "@cairn/client";
import { useState, type ReactNode } from "react";
import type { Host } from "../data/host.ts";
import { HOST_READ, type ReadSource } from "../data/keyed-read.ts";
import { allPages } from "../data/live.ts";
import type { ProposalReview } from "../data/proposals.ts";
import { useJourney, useKeyedRead, useSession, useToday } from "../data/react.ts";
import { joinPatches, PatchList } from "../detail/History.tsx";
import { useRecordWords } from "../screens/RejectionView.tsx";
import { Button } from "../ui/kit.tsx";
import { intervening } from "./model.ts";
import { Failed } from "../ui/Failed.tsx";

type PatchEvents = Schema<"PatchEvents">;

/** What the intervening patches are read from. */
interface InterveningArgs {
  host: Host;
  journey: string;
  expected: number;
  current: number;
}

const INTERVENING: ReadSource<InterveningArgs, PatchEvents[]> = {
  policy: HOST_READ,
  read: async ({ host, journey, expected, current }) => {
    const patches = await allPages<PatchEvents, number>(async (after) => {
      const page = await host.history(journey, undefined, after);
      return { items: page.patches, next: page.next ?? null };
    });
    return intervening(joinPatches(patches), expected, current);
  },
};

/** I6: journey `journey`'s patches between `expected` and `current`, read from its history. */
function useIntervening(journey: string | undefined, expected: number, current: number): PatchEvents[] | { failed: string } | undefined {
  const { host } = useSession();
  const { view } = useKeyedRead(INTERVENING, journey === undefined ? undefined : { of: [journey], freshness: [expected, current], args: { host, journey, expected, current } });
  if (view.status === "current") {
    return view.value;
  }
  return view.status === "failed" || view.status === "behind" ? { failed: view.error.message } : undefined;
}

/**
 * I6: how many of the changes since a proposal was drafted the panel tells (the newest), the rest
 * counted. The panel is the rail's fixed top: a destination dozens of changes on would
 * push the outline below the fold, and the newest few say what moved.
 */
export const STALE_SHOWN = 3;

/**
 * The newest `STALE_SHOWN` of `items` (oldest first) as `children` tells them, then how many more
 * there are. The destination has no page of its own for its history, so the count is a control:
 * pressing it tells every change, and pressing again folds the older ones away.
 */
export function Since<T>({ items, children }: { items: readonly T[]; children: (shown: T[]) => ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = all ? [...items] : items.slice(-STALE_SHOWN);
  const more = items.length - STALE_SHOWN;
  return (
    <>
      {children(shown)}
      {more <= 0 ? null : (
        <button
          type="button"
          className="intervening-more"
          aria-expanded={all}
          onClick={() => {
            setAll(!all);
          }}
          data-testid="intervening-more"
        >
          {all ? "Show only the newest" : `and ${String(more)} more since it was drafted`}
        </button>
      )}
    </>
  );
}

/** The newest patches that came between, each as who did what, in order. */
function InterveningPatches({ journey, patches }: { journey: string; patches: PatchEvents[] }) {
  const view = useJourney(journey);
  const sessionToday = useToday();
  const ready = view.status === "ready" ? view : undefined;
  return <Since items={patches}>{(shown) => <PatchList scope={{ view: ready, node: "", today: ready?.key.today ?? sessionToday }} patches={shown} testId="intervening" />}</Since>;
}

export interface StaleProps {
  review: ProposalReview;
  disabled: boolean;
  onRefresh: () => void;
}

/** I6: what moved since the proposal was drafted, and its refresh. */
export function StalePanel({ review, disabled, onRefresh }: StaleProps) {
  const words = useRecordWords();
  const stale = review.stale;
  const destination = review.proposal.destination;
  const journey = destination !== "deployment" && "journey" in destination ? destination.journey : undefined;
  const patches = useIntervening(stale == null ? undefined : journey, stale?.conflict.expected ?? 0, stale?.conflict.current ?? 0);
  if (stale == null) {
    return null;
  }
  return (
    <section className="callout stack" role="alert" tabIndex={-1} data-testid="stale" data-expected={stale.conflict.expected} data-current={stale.conflict.current}>
      <strong>This proposal is out of date.</strong>
      <span>It was drafted before its {journey === undefined ? "destination" : "journey"} last changed. Refresh it, then review it again before applying.</span>
      <span className="row">
        <Button primary disabled={disabled} onClick={onRefresh} data-testid="refresh">
          Refresh against the current {journey === undefined ? "destination" : "journey"}
        </Button>
      </span>
      {journey === undefined ? (
        <Since items={words(stale.intervening)}>
          {(shown) => (
            <ul className="detail-list" data-testid="intervening">
              {shown.map((record) => (
                <li key={record} data-testid="intervening-record">
                  {record}
                </li>
              ))}
            </ul>
          )}
        </Since>
      ) : patches === undefined ? (
        <span className="muted small">Reading what changed...</span>
      ) : "failed" in patches ? (
        <span className="author-problem"><Failed what="What changed" error={patches.failed} /></span>
      ) : (
        <InterveningPatches journey={journey} patches={patches} />
      )}
    </section>
  );
}
