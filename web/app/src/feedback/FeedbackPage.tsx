// User feedback queue (/feedback) and admin triage board (/admin/feedback).
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Link, useSearchParams } from "react-router";

import { pathTo } from "../address.ts";
import type {
  FeedbackCounts,
  FeedbackItem,
  FeedbackStatusFilter,
  UpdateFeedbackRequest,
} from "../data/feedback.ts";
import { ReadFailed } from "../data/host.ts";
import { useCaller, useSession } from "../data/react.ts";
import { Button } from "../ui/kit.tsx";
import { Pending } from "../ui/Pending.tsx";
import { overlayOpen, typing } from "../ui/typing.ts";
import { FEEDBACK_UPDATED_EVENT, formatFeedbackDate, toggleFeedbackWidget } from "./dom.ts";
import { ConfirmDeleteDialog, FeedbackDetail } from "./FeedbackDetail.tsx";

const STATUS_TABS: readonly { value: FeedbackStatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

function countFor(counts: FeedbackCounts, tab: FeedbackStatusFilter): number {
  if (tab === "open") {
    return counts.open;
  }
  if (tab === "resolved") {
    return counts.resolved;
  }
  return counts.total;
}

function useBoardKeys(
  items: readonly FeedbackItem[],
  selected: FeedbackItem | null,
  adminMode: boolean,
  onSelect: (id: number) => void,
  onUpdate: (id: number, change: UpdateFeedbackRequest) => Promise<void>,
  onFocusNote: () => void,
): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || overlayOpen()) {
        return;
      }
      if ((event.key === "j" || event.key === "k") && items.length > 0) {
        event.preventDefault();
        const idx = selected === null ? -1 : items.findIndex((each) => each.id === selected.id);
        const step = event.key === "j" ? 1 : -1;
        const next = idx === -1 ? (step === 1 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, idx + step));
        const target = items[next];
        if (target !== undefined) {
          onSelect(target.id);
        }
        return;
      }
      if (!adminMode || selected === null) {
        return;
      }
      if (event.key === "d" && selected.status === "open") {
        event.preventDefault();
        void onUpdate(selected.id, { status: "resolved" });
      } else if (event.key === "o" && selected.status === "resolved") {
        event.preventDefault();
        void onUpdate(selected.id, { status: "open" });
      } else if (event.key === "n") {
        event.preventDefault();
        onFocusNote();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [items, selected, adminMode, onSelect, onUpdate, onFocusNote]);
}

function FeedbackTable({
  items,
  selectedId,
  adminMode,
  onSelect,
}: {
  items: readonly FeedbackItem[];
  selectedId: number | null;
  adminMode: boolean;
  onSelect: (id: number) => void;
}) {
  return (
    <div className="fb-table-wrap">
      <table className="fb-table" data-testid="feedback-table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Category</th>
            <th>Status</th>
            <th>Submitted</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item.id}
              data-testid="feedback-row"
              data-selected={item.id === selectedId ? "true" : "false"}
              onClick={() => {
                onSelect(item.id);
              }}
            >
              <td>
                <div className="fb-row-comment">{item.comment}</div>
                <div className="fb-row-meta">
                  #{item.id} {item.route_path ?? item.page_url ?? "/"}
                  {adminMode ? ` - ${item.author_email}` : ""}
                </div>
              </td>
              <td>
                <span className={`fb-badge ${item.category === "bug" ? "fb-badge-bug" : ""}`}>{item.category}</span>
              </td>
              <td>
                <span className={`fb-badge ${item.status === "open" ? "fb-badge-open" : "fb-badge-resolved"}`}>
                  {item.status}
                </span>
              </td>
              <td>
                <span className="fb-row-meta">{formatFeedbackDate(item.created_at)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BoardHeader({
  adminMode,
  isAdmin,
  status,
  counts,
  onStatus,
}: {
  adminMode: boolean;
  isAdmin: boolean;
  status: FeedbackStatusFilter;
  counts: FeedbackCounts;
  onStatus: (next: FeedbackStatusFilter) => void;
}) {
  return (
    <header className="fb-page-head">
      <div>
        <h1 className="fb-page-title">{adminMode ? "Feedback Triage" : "My Feedback"}</h1>
        <p className="fb-page-sub">
          {adminMode
            ? "All queued user feedback across Cairn. Keys: j/k move, d resolve, o reopen, n note."
            : "Items you have queued from across Cairn."}
        </p>
      </div>
      <div className="fb-page-actions">
        <div className="fb-segmented" role="tablist" aria-label="Filter feedback status">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={status === tab.value}
              data-testid={`feedback-tab-${tab.value}`}
              onClick={() => {
                onStatus(tab.value);
              }}
            >
              <span>{tab.label}</span>
              <span className="fb-tab-count">{countFor(counts, tab.value)}</span>
            </button>
          ))}
        </div>
        {!adminMode && isAdmin ? (
          <Link to={pathTo("adminFeedback")} className="button">
            Admin queue
          </Link>
        ) : null}
        {adminMode ? (
          <Link to={pathTo("feedback")} className="button">
            My feedback
          </Link>
        ) : null}
        <Button primary onClick={toggleFeedbackWidget} data-testid="feedback-new-btn">
          New feedback
        </Button>
      </div>
    </header>
  );
}

function useFeedbackBoard(adminMode: boolean, status: FeedbackStatusFilter) {
  const { host } = useSession();
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [counts, setCounts] = useState<FeedbackCounts>({ open: 0, resolved: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    try {
      const data = adminMode ? await host.feedback.adminList(status) : await host.feedback.list(status);
      setItems(data.items);
      setCounts(data.counts);
      setForbidden(false);
    } catch (thrown: unknown) {
      if (thrown instanceof ReadFailed && thrown.failure.status === 403) {
        setForbidden(true);
      } else {
        setError(thrown instanceof Error ? thrown.message : "Could not load feedback");
      }
    } finally {
      setLoading(false);
    }
  }, [adminMode, status, host.feedback]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onUpdated = () => {
      void reload();
    };
    window.addEventListener(FEEDBACK_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(FEEDBACK_UPDATED_EVENT, onUpdated);
    };
  }, [reload]);

  return { items, counts, loading, forbidden, error, setError, reload };
}

function BoardBody({
  items,
  selected,
  status,
  adminMode,
  busy,
  noteRef,
  onSelect,
  onUpdate,
  onRequestDelete,
}: {
  items: readonly FeedbackItem[];
  selected: FeedbackItem | null;
  status: FeedbackStatusFilter;
  adminMode: boolean;
  busy: boolean;
  noteRef: RefObject<HTMLTextAreaElement | null>;
  onSelect: (id: number) => void;
  onUpdate: (id: number, change: UpdateFeedbackRequest) => Promise<void>;
  onRequestDelete: (item: FeedbackItem) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="fb-empty" data-testid="feedback-empty">
        <p>No {status === "all" ? "" : `${status} `}feedback items yet.</p>
        <Button primary onClick={toggleFeedbackWidget}>
          Send feedback
        </Button>
      </div>
    );
  }
  return (
    <div className="fb-split">
      <FeedbackTable items={items} selectedId={selected?.id ?? null} adminMode={adminMode} onSelect={onSelect} />
      {selected !== null ? (
        <FeedbackDetail
          item={selected}
          adminMode={adminMode}
          busy={busy}
          noteRef={noteRef}
          onUpdate={onUpdate}
          onRequestDelete={onRequestDelete}
        />
      ) : null}
    </div>
  );
}

function useBoardMutations(adminMode: boolean, reload: () => Promise<void>, setError: (err: string | null) => void) {
  const { host } = useSession();
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FeedbackItem | null>(null);

  const handleUpdate = useCallback(
    async (id: number, change: UpdateFeedbackRequest) => {
      setBusy(true);
      try {
        await (adminMode ? host.feedback.adminUpdate(id, change) : host.feedback.update(id, change));
        await reload();
      } catch (thrown: unknown) {
        setError(thrown instanceof Error ? thrown.message : "Could not update feedback");
      } finally {
        setBusy(false);
      }
    },
    [adminMode, host.feedback, reload, setError],
  );

  const handleConfirmDelete = useCallback(() => {
    if (deleteTarget === null) {
      return;
    }
    setBusy(true);
    const call = adminMode ? host.feedback.adminRemove(deleteTarget.id) : host.feedback.remove(deleteTarget.id);
    call
      .then(() => {
        setDeleteTarget(null);
        return reload();
      })
      .catch((thrown: unknown) => {
        setError(thrown instanceof Error ? thrown.message : "Could not delete feedback");
      })
      .finally(() => {
        setBusy(false);
      });
  }, [deleteTarget, adminMode, host.feedback, reload, setError]);

  return { busy, deleteTarget, setDeleteTarget, handleUpdate, handleConfirmDelete };
}

function ForbiddenView() {
  return (
    <div className="fb-page" data-testid="feedback-forbidden">
      <div className="fb-empty">
        <h1 className="fb-page-title">Admin access required</h1>
        <p className="fb-page-sub">Only configured deployment admins can view the global feedback triage queue.</p>
        <Link to={pathTo("feedback")} className="button">
          Go to my feedback
        </Link>
      </div>
    </div>
  );
}

function FeedbackBoard({ adminMode }: { adminMode: boolean }) {
  const { caller } = useCaller();
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<FeedbackStatusFilter>("open");
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const board = useFeedbackBoard(adminMode, status);
  const mutations = useBoardMutations(adminMode, board.reload, board.setError);
  const paramSelected = Number(searchParams.get("selected"));
  const selectedId = Number.isFinite(paramSelected) && paramSelected > 0 ? paramSelected : null;
  const selected = board.items.find((each) => each.id === selectedId) ?? board.items[0] ?? null;

  const selectId = useCallback(
    (id: number) => {
      setSearchParams({ selected: String(id) }, { replace: true });
    },
    [setSearchParams],
  );

  useBoardKeys(board.items, selected, adminMode, selectId, mutations.handleUpdate, () => {
    noteRef.current?.focus();
  });

  if (board.loading) {
    return (
      <div className="fb-page">
        <Pending>Loading feedback...</Pending>
      </div>
    );
  }
  if (board.forbidden) {
    return <ForbiddenView />;
  }

  return (
    <div className="fb-page" data-testid={adminMode ? "admin-feedback-page" : "feedback-page"}>
      <BoardHeader
        adminMode={adminMode}
        isAdmin={caller?.is_admin === true}
        status={status}
        counts={board.counts}
        onStatus={setStatus}
      />
      {board.error !== null ? (
        <p className="fb-error" role="alert">
          {board.error}
        </p>
      ) : null}
      <BoardBody
        items={board.items}
        selected={selected}
        status={status}
        adminMode={adminMode}
        busy={mutations.busy}
        noteRef={noteRef}
        onSelect={selectId}
        onUpdate={mutations.handleUpdate}
        onRequestDelete={mutations.setDeleteTarget}
      />
      <ConfirmDeleteDialog
        item={mutations.deleteTarget}
        busy={mutations.busy}
        onConfirm={mutations.handleConfirmDelete}
        onCancel={() => {
          mutations.setDeleteTarget(null);
        }}
      />
    </div>
  );
}

export function FeedbackPage() {
  return <FeedbackBoard adminMode={false} />;
}

export function AdminFeedbackPage() {
  return <FeedbackBoard adminMode />;
}
