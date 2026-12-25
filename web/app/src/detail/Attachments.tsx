// G1, G2: the node's notes and links, attributed and timestamped, each editable and
// deletable; a link is the node's artifact by its type, which Edit picks (G2: a
// `requires_artifact` deliverable's guard looks for one on the node itself; removing it after
// completion leaves the node done and `stale`). Adding one is a form kept as a draft until it
// is sent. The
// journey's own notes and links (G1, on the journey's overview) are the same list with no
// node, and no artifact.
import type { Schema } from "@cairn/client";

import { useUserWords } from "../data/react.ts";
import { dateWords } from "../status/when.ts";
import { Button, Input } from "../ui/kit.tsx";
import { LinkRow } from "../ui/LinkRow.tsx";
import { Markdown } from "../ui/markdown.tsx";
import { foldKey } from "./folds.ts";
import type { Annotation, NodeDetail, Ready } from "./model.ts";
import { Section } from "./parts.tsx";
import { Rejected } from "./Rejected.tsx";
import { useFormDraft, useNodeWrite, type NodeWrite } from "./write.ts";

type Body = Schema<"AnnotationBody">;

/** An annotation's type: a note, or a typed link (G1). */
export type AnnotationType = "note" | "artifact" | "reference" | "conversation";

export const ANNOTATION_TYPES: AnnotationType[] = ["note", "artifact", "reference", "conversation"];

/** What an annotation says: its type and its text or address. */
export function contentOf(body: Body): { type: AnnotationType; text: string } {
  for (const type of ANNOTATION_TYPES) {
    const text = body[type];
    if (text !== undefined) {
      return { type, text };
    }
  }
  return { type: "note", text: "" };
}

/** The body with `type` and `text` as its content, its key, node, and title kept. */
export function withContent(body: Body, type: AnnotationType, text: string): Body {
  const kept: Body = { key: body.key, node: body.node ?? null };
  const titled = body.title == null || body.title === "" ? kept : { ...kept, title: body.title };
  return { ...titled, [type]: text };
}

/** A fresh attachment key: `a_` and 24 hex digits from the browser's random UUID. */
export function newAttachmentKey(): string {
  return `a_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

interface AnnotationDraft {
  key: string;
  /** A new one, rather than an edit of the one with this key. */
  adding: boolean;
  type: AnnotationType;
  title: string;
  text: string;
}

function Editor({ write, node, form, types }: { write: NodeWrite; node: string | null; form: ReturnType<typeof useFormDraft<AnnotationDraft>>; types: AnnotationType[] }) {
  const { draft } = form;
  if (draft === undefined) {
    return null;
  }
  const { value } = draft;
  const body: Body = withContent({ key: value.key, node, ...(value.title === "" ? {} : { title: value.title }) }, value.type, value.text);
  const save = async () => {
    const op = value.adding ? "add_annotation" : "edit_annotation";
    if (await write.run([{ op, annotation: body }], draft)) {
      form.close();
    }
  };
  return (
    <div className="stack" data-testid="annotation-editor">
      <span className="row">
        <select aria-label="Type" value={value.type} onChange={(event) => { form.change({ ...value, type: event.target.value as AnnotationType }); }}>
          {types.map((type) => (
            <option key={type} value={type}>
              {type === "note" ? "Note" : `${type[0]?.toUpperCase() ?? ""}${type.slice(1)} link`}
            </option>
          ))}
        </select>
        <Input aria-label="Title" placeholder="Title (optional)" value={value.title} onChange={(event) => { form.change({ ...value, title: event.target.value }); }} />
      </span>
      {value.type === "note" ? (
        <textarea aria-label="Note" value={value.text} onChange={(event) => { form.change({ ...value, text: event.target.value }); }} />
      ) : (
        <Input type="url" aria-label="Address" placeholder="https://" value={value.text} onChange={(event) => { form.change({ ...value, text: event.target.value }); }} />
      )}
      <span className="row">
        <Button primary disabled={write.disabled || value.text.trim() === ""} onClick={() => void save()}>
          {value.adding ? "Add" : "Save"}
        </Button>
        <Button onClick={() => { form.close(); write.dismiss(); }}>Cancel</Button>
      </span>
    </div>
  );
}

export function Item({ annotation, today, userWords, write, held, onEdit }: { annotation: Annotation; today: string; userWords: (user: string) => string; write: NodeWrite; held?: string | undefined; onEdit: () => void }) {
  const { body } = annotation;
  const { type, text } = contentOf(body);
  const link = type !== "note";
  return (
    <li className="stack attachment" data-testid="annotation" data-key={body.key} data-type={type}>
      {link ? <LinkRow type={type} tone={type === "artifact" ? "good" : "plain"} title={body.title} address={text} /> : <LinkRow type={type} title={body.title} />}
      {link ? null : <Markdown text={text} />}
      <span className="muted small">
        Added by {userWords(annotation.created_by)} on {dateWords(annotation.created_at.slice(0, 10), today)}
        {annotation.edited_at == null ? "" : `; edited ${dateWords(annotation.edited_at.slice(0, 10), today)}`}
      </span>
      {!write.writable ? null : <span className="row">
        <Button disabled={write.disabled} held={held} onClick={onEdit}>Edit</Button>
        <Button disabled={write.disabled} onClick={() => void write.run([{ op: "remove_annotation", annotation: body.key }])}>
          Remove
        </Button>
      </span>}
    </li>
  );
}

/**
 * G1: notes and links on `node`, or on the journey itself when `node` is null, with the form
 * that adds or edits one where the page offers writes (an archived journey's are only listed);
 * `summary` heads the section, unless a fold of the caller's own holds it (`bare`).
 */
export function AnnotationList({
  view,
  node,
  annotations,
  summary,
  bare = false,
  open = true,
  readOnly = false,
  fold,
}: {
  view: Ready;
  node: string | null;
  annotations: Annotation[];
  summary?: string;
  bare?: boolean;
  /** Whether the section starts open, and the key its fold is remembered under (folds.ts). */
  open?: boolean;
  /** Suppresses add/edit/remove controls (e.g. in structure edit mode). */
  readOnly?: boolean;
  fold?: string | undefined;
}) {
  const write = useNodeWrite(view, `annotations:${node ?? "journey"}`, node ?? undefined);
  const userWords = useUserWords();
  const form = useFormDraft<AnnotationDraft>(write.journey, node ?? "journey", "annotation");
  const types = node === null ? ANNOTATION_TYPES.filter((type) => type !== "artifact") : ANNOTATION_TYPES;
  const effectiveWrite = readOnly ? { ...write, writable: false } : write;
  const edit = (annotation: Annotation) => {
    const { type, text } = contentOf(annotation.body);
    form.open({ key: annotation.body.key, adding: false, type, title: annotation.body.title ?? "", text }, write.seen);
  };
  const body = (
    <>
      <ul className="plain-list stack">
        {annotations.map((annotation) => (
          <Item key={annotation.body.key} annotation={annotation} today={view.derived.today} userWords={userWords} write={effectiveWrite} held={form.draft === undefined ? undefined : "Save or cancel the form below first, or its changes are lost"} onEdit={() => { edit(annotation); }} />
        ))}
      </ul>
      {!effectiveWrite.writable ? null : form.draft === undefined ? (
        <span className="row">
          <Button disabled={write.disabled} onClick={() => { form.open({ key: newAttachmentKey(), adding: true, type: "note", title: "", text: "" }, write.seen); }}>
            Add a note or link
          </Button>
        </span>
      ) : (
        <Editor write={write} node={node} form={form} types={types} />
      )}
      {readOnly ? null : <Rejected view={view} write={write} onResolved={form.close} />}
    </>
  );
  return bare ? (
    <div className="stack" data-testid="annotations">
      {body}
    </div>
  ) : (
    <Section title="Notes and links" summary={summary} open={open} {...(fold === undefined ? {} : { fold })} testId="annotations">
      {body}
    </Section>
  );
}

/** G1, G2: the node's notes and links, with the form that adds or edits one; open once there are any unless `startOpen` overrides. */
export function AttachmentList({ view, detail, startOpen, readOnly = false }: { view: Ready; detail: NodeDetail; startOpen?: boolean; readOnly?: boolean }) {
  const { annotations } = detail;
  const summary = annotations.length === 0 ? "" : String(annotations.length);
  return <AnnotationList view={view} node={detail.node.key} annotations={annotations} summary={summary} open={startOpen ?? annotations.length > 0} readOnly={readOnly} fold={readOnly ? undefined : foldKey(detail.node.kind, "notes")} />;
}
