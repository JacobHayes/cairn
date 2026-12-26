// Sticky detail panel and delete confirmation dialog for the feedback board.
import { useEffect, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";

import type { FeedbackCategory, FeedbackElement, FeedbackItem, UpdateFeedbackRequest } from "../data/feedback.ts";
import { Button } from "../ui/kit.tsx";
import { formatElementLabel, formatFeedbackDate, safeFeedbackLink } from "./dom.ts";

const CATEGORIES: readonly { value: FeedbackCategory; label: string }[] = [
  { value: "ux", label: "UX" },
  { value: "bug", label: "Bug" },
  { value: "feature", label: "Feature" },
  { value: "other", label: "Other" },
];

function itemElements(item: FeedbackItem): FeedbackElement[] {
  if (item.elements.length > 0) {
    return item.elements;
  }
  if (item.element_selector != null) {
    return [
      {
        selector: item.element_selector,
        role: item.element_role ?? null,
        tag: item.element_tag ?? null,
        text: item.element_text ?? null,
        rect: item.element_rect ?? null,
      },
    ];
  }
  return [];
}

function ElementList({ elements }: { elements: readonly FeedbackElement[] }) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  if (elements.length === 0) {
    return null;
  }
  return (
    <div className="fb-element-list">
      {elements.map((el, index) => (
        <div key={`${el.selector}-${String(index)}`} className="fb-element-row">
          <span className="fb-element-num">{index + 1}</span>
          <span className="fb-element-label">{formatElementLabel(el)}</span>
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(el.selector).then(() => {
                setCopiedIdx(index);
                window.setTimeout(() => {
                  setCopiedIdx((cur) => (cur === index ? null : cur));
                }, 1500);
              });
            }}
          >
            {copiedIdx === index ? "Copied" : "Copy selector"}
          </Button>
        </div>
      ))}
    </div>
  );
}

function EditForm({
  item,
  busy,
  onSave,
  onCancel,
}: {
  item: FeedbackItem;
  busy: boolean;
  onSave: (change: UpdateFeedbackRequest) => void;
  onCancel: () => void;
}) {
  const [comment, setComment] = useState(item.comment);
  const [category, setCategory] = useState<FeedbackCategory>(item.category);
  return (
    <>
      <div className="fb-pills" role="group" aria-label="Edit category">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.value}
            type="button"
            className="fb-pill"
            aria-pressed={category === cat.value}
            onClick={() => {
              setCategory(cat.value);
            }}
          >
            {cat.label}
          </button>
        ))}
      </div>
      <textarea
        className="fb-textarea"
        data-testid="feedback-edit-comment"
        value={comment}
        onChange={(event) => {
          setComment(event.target.value);
        }}
      />
      <div className="fb-detail-actions">
        <Button
          primary
          disabled={busy || comment.trim().length === 0}
          data-testid="feedback-edit-save"
          onClick={() => {
            onSave({ comment: comment.trim(), category });
          }}
        >
          Save
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </>
  );
}

export function ConfirmDeleteDialog({
  item,
  busy,
  onConfirm,
  onCancel,
}: {
  item: FeedbackItem | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) {
      return;
    }
    if (item !== null && !dialog.open) {
      dialog.showModal();
    } else if (item === null && dialog.open) {
      dialog.close();
    }
  }, [item]);

  return (
    <dialog ref={ref} className="fb-dialog" onCancel={onCancel} data-testid="feedback-delete-dialog">
      {item !== null ? (
        <div className="fb-dialog-inner">
          <h2 className="fb-dialog-title">Delete feedback #{item.id}?</h2>
          <p className="fb-page-sub">This permanently removes the item from the feedback queue.</p>
          <div className="fb-dialog-actions">
            <Button onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
            <Button primary onClick={onConfirm} disabled={busy} data-testid="feedback-delete-confirm">
              {busy ? "Deleting..." : "Delete"}
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

function DetailMeta({ item }: { item: FeedbackItem }) {
  const rawPath = item.route_path ?? item.page_url ?? "/";
  const safeLink = safeFeedbackLink(rawPath);
  return (
    <dl className="fb-detail-meta">
      <dt>Page</dt>
      <dd>{safeLink !== null ? <Link to={safeLink}>{rawPath}</Link> : rawPath}</dd>
      <dt>Submitted</dt>
      <dd>{formatFeedbackDate(item.created_at)}</dd>
      <dt>Author</dt>
      <dd>{item.author_email}</dd>
      {item.viewport != null ? (
        <>
          <dt>Viewport</dt>
          <dd>
            {item.viewport.width}x{item.viewport.height}
          </dd>
        </>
      ) : null}
      {item.resolved_at != null ? (
        <>
          <dt>Resolved</dt>
          <dd>{formatFeedbackDate(item.resolved_at)}</dd>
        </>
      ) : null}
    </dl>
  );
}

function AdminActions({
  item,
  busy,
  note,
  noteRef,
  onNote,
  onUpdate,
  onEdit,
  onDelete,
}: {
  item: FeedbackItem;
  busy: boolean;
  note: string;
  noteRef: RefObject<HTMLTextAreaElement | null>;
  onNote: (value: string) => void;
  onUpdate: (id: number, change: UpdateFeedbackRequest) => Promise<void>;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <textarea
        ref={noteRef}
        className="fb-textarea"
        data-testid="feedback-resolution-note"
        placeholder="Resolution note (optional)..."
        value={note}
        onChange={(event) => {
          onNote(event.target.value);
        }}
      />
      <div className="fb-detail-actions">
        {item.status === "open" ? (
          <Button
            primary
            disabled={busy}
            data-testid="feedback-resolve-btn"
            onClick={() => {
              void onUpdate(item.id, { status: "resolved", resolution_note: note });
            }}
          >
            Resolve
          </Button>
        ) : (
          <Button
            disabled={busy}
            data-testid="feedback-reopen-btn"
            onClick={() => {
              void onUpdate(item.id, { status: "open", resolution_note: note });
            }}
          >
            Reopen
          </Button>
        )}
        <Button disabled={busy} data-testid="feedback-edit-btn" onClick={onEdit}>
          Edit
        </Button>
        <Button disabled={busy} data-testid="feedback-delete-btn" onClick={onDelete}>
          Delete
        </Button>
      </div>
    </>
  );
}

function UserActions({ busy, onEdit, onDelete }: { busy: boolean; onEdit: () => void; onDelete: () => void }) {
  return (
    <div className="fb-detail-actions">
      <Button disabled={busy} data-testid="feedback-edit-btn" onClick={onEdit}>
        Edit
      </Button>
      <Button disabled={busy} data-testid="feedback-delete-btn" onClick={onDelete}>
        Delete
      </Button>
    </div>
  );
}

interface FeedbackDetailProps {
  item: FeedbackItem;
  adminMode: boolean;
  busy: boolean;
  noteRef: RefObject<HTMLTextAreaElement | null>;
  onUpdate: (id: number, change: UpdateFeedbackRequest) => Promise<void>;
  onRequestDelete: (item: FeedbackItem) => void;
}

export function FeedbackDetail({ item, adminMode, busy, noteRef, onUpdate, onRequestDelete }: FeedbackDetailProps) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(item.resolution_note ?? "");

  useEffect(() => {
    setEditing(false);
    setNote(item.resolution_note ?? "");
  }, [item.id, item.resolution_note]);

  const startEdit = () => {
    setEditing(true);
  };
  const requestDelete = () => {
    onRequestDelete(item);
  };

  return (
    <aside className="fb-detail" data-testid="feedback-detail">
      <div className="fb-detail-head">
        <span>#{item.id}</span>
        <span className="fb-composer-head-actions">
          <span className={`fb-badge ${item.status === "open" ? "fb-badge-open" : "fb-badge-resolved"}`}>
            {item.status}
          </span>
          <span className={`fb-badge ${item.category === "bug" ? "fb-badge-bug" : ""}`}>{item.category}</span>
        </span>
      </div>
      <div className="fb-detail-body">
        {editing ? (
          <EditForm
            item={item}
            busy={busy}
            onSave={(change) => {
              void onUpdate(item.id, change).then(() => {
                setEditing(false);
              });
            }}
            onCancel={() => {
              setEditing(false);
            }}
          />
        ) : (
          <p className="fb-detail-comment">{item.comment}</p>
        )}
        <ElementList elements={itemElements(item)} />
        <DetailMeta item={item} />
        {adminMode ? (
          <AdminActions
            item={item}
            busy={busy}
            note={note}
            noteRef={noteRef}
            onNote={setNote}
            onUpdate={onUpdate}
            onEdit={startEdit}
            onDelete={requestDelete}
          />
        ) : !editing ? (
          <UserActions busy={busy} onEdit={startEdit} onDelete={requestDelete} />
        ) : null}
      </div>
    </aside>
  );
}
