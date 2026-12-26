// A10, G3: Fold 6 (Guidance) — the node's route-authored resources: markdown tips, typed links,
// and message drafts. When live, drafts render with the journey's context in the derive worker;
// when !live (route / route proposal), the raw draft text with placeholders as written is shown
// without calling `deriver.renderDraft`.
import type { Schema } from "@cairn/client";
import type { RenderedDraft } from "@cairn/wasm";

import type { Deriver } from "../data/host.ts";
import { PROJECTION, valueOf, type ReadSource } from "../data/keyed-read.ts";
import { useKeyedRead, useSession } from "../data/react.ts";
import { journeyPath } from "../journeys/address.ts";
import { CopyButton } from "../ui/CopyButton.tsx";
import { Failed } from "../ui/Failed.tsx";
import { LinkRow } from "../ui/LinkRow.tsx";
import { Markdown } from "../ui/markdown.tsx";
import { Tip } from "../ui/Tip.tsx";
import { foldKey } from "./folds.ts";
import type { NodeDetail, Ready } from "./model.ts";
import { Section } from "./parts.tsx";
import { addressOf, typeOf } from "./resource-kind.ts";

type Resource = Schema<"Resource">;

/** G3: the text a segment shows and a rendered draft copies as: a missing placeholder is the engine's marker. */
const shown = (segment: RenderedDraft["segments"][number]): string => ("text" in segment ? segment.text : segment.missing.text);

/** The page's link to the journey (`{{journey.url}}`): its address on this origin (the journey, which opens on its Summary). */
export function journeyUrl(journey: string, origin: string): string {
  return `${origin}${journeyPath({ journey }, "summary")}`;
}

/** A message draft rendered in the derive worker. */
const DRAFT: ReadSource<{ deriver: Deriver; slot: string; journeyId: string; node: string; resource: string }, RenderedDraft> = {
  policy: PROJECTION,
  read: ({ deriver, slot, journeyId, node, resource }) => deriver.renderDraft(slot, { key: node, resource, url: journeyUrl(journeyId, location.origin) }),
};

function MessageDraft({ view, node, resource }: { view: Ready; node: string; resource: string }) {
  const { deriver } = useSession();
  const slot = view.key.journey;
  const journeyId = view.journey.header.id;
  const read = useKeyedRead(DRAFT, { of: [slot, node, resource], freshness: [JSON.stringify(view.key)], args: { deriver, slot, journeyId, node, resource } }).view;
  const rendered = valueOf(read);
  if (rendered === undefined) {
    return read.status === "failed" ? (
      <span className="callout callout-bad">
        <Failed what="The draft" verb="rendered" error={read.error} />
      </span>
    ) : (
      <span className="muted small">Rendering...</span>
    );
  }
  return (
    <div className="stack" data-testid="message-draft">
      <blockquote className="draft" data-testid="draft-text">
        {rendered.segments.map((segment, at) =>
          "text" in segment ? (
            <span key={at}>{shown(segment)}</span>
          ) : (
            <Tip key={at} tip="Nothing fills this yet" tap>
              <mark data-testid="draft-missing">{shown(segment)}</mark>
            </Tip>
          ),
        )}
      </blockquote>
      <span className="row">
        <CopyButton what="the message" text={rendered.segments.map(shown).join("")} />
      </span>
    </div>
  );
}

/** Raw message draft for !live (route / route proposal): placeholders shown as written, never calling renderDraft. */
function RawMessageDraft({ text }: { text: string }) {
  return (
    <div className="stack" data-testid="message-draft">
      <blockquote className="draft" data-testid="draft-text">
        {text}
      </blockquote>
      <span className="row">
        <CopyButton what="the message" text={text} />
      </span>
    </div>
  );
}

export function Item({ view, node, resource, live = true }: { view: Ready; node: string; resource: Resource; live?: boolean }) {
  const type = typeOf(resource);
  return (
    <li className="stack attachment" data-testid="resource" data-key={resource.key}>
      <LinkRow type={type.replace("_", " ")} title={resource.title} address={addressOf(resource)} />
      {resource.tip === undefined ? null : <Markdown text={resource.tip} />}
      {resource.message_draft === undefined ? null : live ? (
        <MessageDraft view={view} node={node} resource={resource.key} />
      ) : (
        <RawMessageDraft text={resource.message_draft} />
      )}
    </li>
  );
}

/** Body of Fold 6 (Guidance), reused for current and proposal Was blocks. */
export function GuidanceBody({ view, detail, live }: { view: Ready; detail: NodeDetail; live: boolean }) {
  const resources = detail.node.resources ?? [];
  if (resources.length === 0) {
    return <span className="muted small">None.</span>;
  }
  return (
    <ul className="plain-list stack">
      {resources.map((resource) => (
        <Item key={resource.key} view={view} node={detail.node.key} resource={resource} live={live} />
      ))}
    </ul>
  );
}

/** A10: Fold 6 (Guidance) — the route's guidance on this node. */
export function ResourceList({
  view,
  detail,
  live = true,
  changed = false,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live?: boolean;
  changed?: boolean;
  before?: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const resources = detail.node.resources ?? [];
  if (resources.length === 0 && !changed) {
    return null;
  }
  const open = !live || detail.derived.display_state === "ready" || detail.derived.display_state === "active";
  return (
    <Section
      title="Guidance"
      summary={resources.length === 0 ? undefined : String(resources.length)}
      open={open}
      changed={changed}
      was={changed && before !== undefined ? <GuidanceBody view={before.view} detail={before.detail} live={live} /> : undefined}
      fold={foldKey(detail.node.kind, "guidance")}
      testId="resources"
    >
      <GuidanceBody view={view} detail={detail} live={live} />
    </Section>
  );
}
