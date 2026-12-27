// Floating right-edge feedback tab, composer panel, keyboard shortcuts, and queued toast.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";

import { pathTo } from "../address.ts";
import { draftServerKey } from "../data/drafts.ts";
import type { CreateFeedbackRequest, FeedbackCategory, FeedbackMode } from "../data/feedback.ts";
import { useCaller, useSession } from "../data/react.ts";
import { currentPageUrl } from "../native/runtime.ts";
import { Button } from "../ui/kit.tsx";
import { Tip } from "../ui/Tip.tsx";
import { overlayOpen, typing } from "../ui/typing.ts";
import {
  currentViewport,
  FEEDBACK_TOGGLE_EVENT,
  notifyFeedbackUpdated,
  type FeedbackElementDraft,
} from "./dom.ts";
import { PickerOverlays, useElementPicker, type PinnedElement } from "./FeedbackPicker.tsx";

const DRAFT_KEY = "cairn.feedback.draft";
const CATEGORIES: readonly { value: FeedbackCategory; label: string }[] = [
  { value: "ux", label: "UX" },
  { value: "bug", label: "Bug" },
  { value: "feature", label: "Feature" },
  { value: "other", label: "Other" },
];

interface DraftState {
  comment: string;
  category: FeedbackCategory;
  mode: FeedbackMode;
}

function feedbackDraftKey(): string {
  return `${DRAFT_KEY}:${draftServerKey()}`;
}

function loadDraft(): DraftState {
  try {
    const raw = sessionStorage.getItem(feedbackDraftKey());
    if (raw !== null) {
      const parsed = JSON.parse(raw) as Partial<DraftState>;
      const cat = parsed.category;
      const validCat = cat === "ux" || cat === "bug" || cat === "feature" || cat === "other";
      return {
        comment: typeof parsed.comment === "string" ? parsed.comment : "",
        category: validCat ? cat : "ux",
        mode: parsed.mode === "element" ? "element" : "page",
      };
    }
  } catch {
    // Ignore storage errors.
  }
  return { comment: "", category: "ux", mode: "page" };
}

function saveDraft(draft: DraftState): void {
  try {
    const key = feedbackDraftKey();
    if (draft.comment.length === 0 && draft.category === "ux" && draft.mode === "page") {
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, JSON.stringify(draft));
    }
  } catch {
    // Ignore storage errors.
  }
}

function useFeedbackShortcuts(
  open: boolean,
  picking: boolean,
  onOpen: () => void,
  onStartPick: () => void,
  onClose: () => void,
): void {
  useEffect(() => {
    const onToggle = () => {
      if (open) {
        onClose();
      } else {
        onOpen();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === "Escape" && open && !picking) {
        event.preventDefault();
        onClose();
        return;
      }
      if (typing(event.target) || overlayOpen() || open || picking) {
        return;
      }
      if (event.key === "!" || (event.key === "f" && document.querySelector(".react-flow") === null)) {
        event.preventDefault();
        onOpen();
      } else if (event.key === "p" && document.querySelector('[data-testid="triage-card"]') === null) {
        event.preventDefault();
        onStartPick();
      }
    };
    window.addEventListener(FEEDBACK_TOGGLE_EVENT, onToggle);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(FEEDBACK_TOGGLE_EVENT, onToggle);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, picking, onOpen, onStartPick, onClose]);
}

function ComposerHead({ isAdmin, onClose }: { isAdmin: boolean; onClose: () => void }) {
  return (
    <div className="fb-composer-head">
      <span className="fb-composer-title">Feedback</span>
      <span className="fb-composer-head-actions">
        <Link to={pathTo("feedback")} className="fb-composer-link" onClick={onClose}>
          My feedback
        </Link>
        {isAdmin ? (
          <Link to={pathTo("adminFeedback")} className="fb-composer-link" onClick={onClose}>
            Admin queue
          </Link>
        ) : null}
        <button type="button" className="fb-composer-close" aria-label="Close feedback" onClick={onClose}>
          x
        </button>
      </span>
    </div>
  );
}

function ComposerContext({
  pagePath,
  mode,
  pinned,
  onRemoveElement,
}: {
  pagePath: string;
  mode: FeedbackMode;
  pinned: readonly PinnedElement[];
  onRemoveElement: (index: number) => void;
}) {
  return (
    <div className="fb-context-card">
      <div className="fb-context-line">
        <span className="fb-context-label">Page</span>
        <span className="fb-context-value">{pagePath}</span>
      </div>
      {mode === "element" ? (
        pinned.length === 0 ? (
          <div className="fb-context-line">
            <span className="fb-context-label">Element</span>
            <span className="fb-context-value">None selected yet</span>
          </div>
        ) : (
          <>
            <div className="fb-element-list">
              {pinned.map((item, index) => (
                <div key={`${item.draft.selector}-${String(index)}`} className="fb-element-row">
                  <span className="fb-element-num">{index + 1}</span>
                  <span className="fb-element-label">{item.draft.label}</span>
                  <button
                    type="button"
                    className="fb-element-remove"
                    aria-label={`Remove element ${String(index + 1)}`}
                    onClick={() => {
                      onRemoveElement(index);
                    }}
                  >
                    x
                  </button>
                </div>
              ))}
            </div>
            <details className="fb-tech-details">
              <summary>Technical selector</summary>
              <div className="fb-tech-code">{pinned.map((p) => p.draft.selector).join("\n")}</div>
            </details>
          </>
        )
      ) : null}
    </div>
  );
}

function ModeAndPickRow({
  mode,
  pinnedCount,
  onMode,
  onStartPick,
}: {
  mode: FeedbackMode;
  pinnedCount: number;
  onMode: (mode: FeedbackMode) => void;
  onStartPick: () => void;
}) {
  return (
    <div className="fb-composer-row">
      <div className="fb-segmented" role="group" aria-label="Feedback target">
        <button
          type="button"
          aria-pressed={mode === "page"}
          onClick={() => {
            onMode("page");
          }}
        >
          Page
        </button>
        <button
          type="button"
          aria-pressed={mode === "element"}
          onClick={() => {
            onMode("element");
          }}
        >
          Element
        </button>
      </div>
      <button type="button" className="fb-pick-btn" data-testid="feedback-pick-btn" onClick={onStartPick}>
        {pinnedCount > 0 ? "Pick more" : "Pick element"}
      </button>
    </div>
  );
}

interface ComposerDialogProps {
  pagePath: string;
  isAdmin: boolean;
  draft: DraftState;
  pinned: readonly PinnedElement[];
  submitting: boolean;
  error: string | null;
  onDraft: (next: Partial<DraftState>) => void;
  onStartPick: () => void;
  onRemoveElement: (index: number) => void;
  onClose: () => void;
  onSubmit: () => void;
}

function CategoryPills({
  category,
  onSelect,
}: {
  category: FeedbackCategory;
  onSelect: (category: FeedbackCategory) => void;
}) {
  return (
    <div className="fb-pills" role="group" aria-label="Feedback category">
      {CATEGORIES.map((item) => (
        <button
          key={item.value}
          type="button"
          className="fb-pill"
          aria-pressed={category === item.value}
          onClick={() => {
            onSelect(item.value);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function ComposerFooter({
  submitting,
  canSubmit,
  onClose,
  onSubmit,
}: {
  submitting: boolean;
  canSubmit: boolean;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="fb-composer-foot">
      <span className="fb-composer-hint">Cmd/Ctrl+Enter</span>
      <span className="fb-composer-actions">
        <Button onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button primary onClick={onSubmit} disabled={submitting || !canSubmit} data-testid="feedback-submit">
          {submitting ? "Sending..." : "Queue feedback"}
        </Button>
      </span>
    </div>
  );
}

function ComposerDialog(props: ComposerDialogProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="fb-composer" role="dialog" aria-label="Send feedback" data-feedback-ui="" data-testid="feedback-composer">
      <ComposerHead isAdmin={props.isAdmin} onClose={props.onClose} />
      <div className="fb-composer-body popover-body">
        <ModeAndPickRow
          mode={props.draft.mode}
          pinnedCount={props.pinned.length}
          onMode={(mode) => {
            props.onDraft({ mode });
          }}
          onStartPick={props.onStartPick}
        />
        <ComposerContext
          pagePath={props.pagePath}
          mode={props.draft.mode}
          pinned={props.pinned}
          onRemoveElement={props.onRemoveElement}
        />
        <CategoryPills
          category={props.draft.category}
          onSelect={(category) => {
            props.onDraft({ category });
          }}
        />
        <textarea
          ref={inputRef}
          className="fb-textarea"
          data-testid="feedback-comment"
          placeholder="What felt off, broken, or missing here?"
          value={props.draft.comment}
          onChange={(event) => {
            props.onDraft({ comment: event.target.value });
          }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              props.onSubmit();
            }
          }}
        />
        {props.error !== null ? (
          <p className="fb-error" role="alert">
            {props.error}
          </p>
        ) : null}
      </div>
      <ComposerFooter
        submitting={props.submitting}
        canSubmit={props.draft.comment.trim().length > 0}
        onClose={props.onClose}
        onSubmit={props.onSubmit}
      />
    </div>
  );
}

function toWireElement(draft: FeedbackElementDraft) {
  return {
    selector: draft.selector,
    tag: draft.tag,
    role: draft.role,
    text: draft.text ?? null,
    rect: draft.rect ?? null,
  };
}

function buildPayload(pagePath: string, draft: DraftState, pinned: readonly PinnedElement[]): CreateFeedbackRequest {
  const elements = draft.mode === "element" ? pinned.map((item) => toWireElement(item.draft)) : [];
  const first = elements[0];
  return {
    route_path: pagePath,
    page_url: currentPageUrl(),
    mode: elements.length > 0 ? "element" : "page",
    category: draft.category,
    comment: draft.comment.trim(),
    viewport: currentViewport(),
    elements,
    ...(first === undefined
      ? {}
      : {
          element_selector: first.selector,
          element_role: first.role,
          element_tag: first.tag,
          element_text: first.text,
          element_rect: first.rect,
        }),
  };
}

function useFeedbackToast(): [number | null, (id: number | null) => void] {
  const [toastId, setToastId] = useState<number | null>(null);
  useEffect(() => {
    if (toastId === null) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setToastId(null);
    }, 6000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [toastId]);
  return [toastId, setToastId];
}

function useFeedbackState(pagePath: string) {
  const { host } = useSession();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<DraftState>(loadDraft);
  const [pinned, setPinned] = useState<PinnedElement[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastId, setToastId] = useFeedbackToast();

  useEffect(() => {
    saveDraft(draft);
  }, [draft]);

  const onOpen = useCallback(() => {
    setError(null);
    setPicking(false);
    setOpen(true);
  }, []);
  const onClose = useCallback(() => {
    setOpen(false);
    setPicking(false);
    setPinned([]);
    setError(null);
  }, []);
  const onStartPick = useCallback(() => {
    setError(null);
    setOpen(false);
    setPicking(true);
  }, []);
  const onFinishPick = useCallback(() => {
    setPicking(false);
    setOpen(true);
  }, []);
  const onToggleElement = useCallback((item: PinnedElement, keepPicking: boolean) => {
    setPinned((prev) => {
      const idx = prev.findIndex((existing) => existing.draft.selector === item.draft.selector);
      return idx >= 0 ? prev.filter((_, i) => i !== idx) : [...prev, item];
    });
    setDraft((prev) => ({ ...prev, mode: "element" }));
    if (!keepPicking) {
      setPicking(false);
      setOpen(true);
    }
  }, []);
  const onSubmit = useCallback(() => {
    if (submitting || draft.comment.trim().length === 0) {
      return;
    }
    setSubmitting(true);
    setError(null);
    host.feedback
      .create(buildPayload(pagePath, draft, pinned))
      .then((item) => {
        setDraft({ comment: "", category: "ux", mode: "page" });
        setPinned([]);
        setOpen(false);
        setToastId(item.id);
        notifyFeedbackUpdated();
      })
      .catch((thrown: unknown) => {
        setError(thrown instanceof Error ? thrown.message : "Could not queue feedback");
      })
      .finally(() => {
        setSubmitting(false);
      });
  }, [submitting, draft, pagePath, pinned, host.feedback, setToastId]);

  return { open, picking, draft, pinned, submitting, error, toastId, setToastId, setDraft, setPinned, onOpen, onClose, onStartPick, onFinishPick, onToggleElement, onSubmit };
}

function FeedbackToast({ toastId, onDismiss }: { toastId: number | null; onDismiss: () => void }) {
  if (toastId === null) {
    return null;
  }
  return (
    <div className="fb-toast" role="status" data-feedback-ui="" data-testid="feedback-toast">
      <span>Feedback #{toastId} queued</span>
      <Link to={`${pathTo("feedback")}?selected=${String(toastId)}`} onClick={onDismiss}>
        Open
      </Link>
    </div>
  );
}

/** Global floating feedback widget mounted in the app shell. */
export function FeedbackWidget() {
  const { caller } = useCaller();
  const { pathname, search } = useLocation();
  const pagePath = `${pathname}${search}`;
  const state = useFeedbackState(pagePath);

  useFeedbackShortcuts(state.open, state.picking, state.onOpen, state.onStartPick, state.onClose);
  const hover = useElementPicker({ active: state.picking, onToggleElement: state.onToggleElement, onCancel: state.onFinishPick });

  return (
    <>
      {!state.open && !state.picking ? (
        <Tip tip="Send feedback (! or f; p to pick element)">
          <button type="button" className="fb-edge-tab" data-feedback-ui="" data-testid="feedback-tab" aria-label="Send feedback" onClick={state.onOpen}>
            <span className="fb-edge-tab-icon" aria-hidden="true">+</span>
            <span>Feedback</span>
          </button>
        </Tip>
      ) : null}
      <PickerOverlays active={state.picking} hover={hover} pinned={state.pinned} onDone={state.onFinishPick} onCancel={state.onFinishPick} />
      {state.open ? (
        <ComposerDialog
          pagePath={pagePath}
          isAdmin={caller?.is_admin === true}
          draft={state.draft}
          pinned={state.pinned}
          submitting={state.submitting}
          error={state.error}
          onDraft={(next) => { state.setDraft((prev) => ({ ...prev, ...next })); }}
          onStartPick={state.onStartPick}
          onRemoveElement={(index) => { state.setPinned((prev) => prev.filter((_, i) => i !== index)); }}
          onClose={state.onClose}
          onSubmit={state.onSubmit}
        />
      ) : null}
      <FeedbackToast toastId={state.toastId} onDismiss={() => { state.setToastId(null); }} />
    </>
  );
}
