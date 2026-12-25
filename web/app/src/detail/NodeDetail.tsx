// C8, C14: the unified node inspector (`NodePanel`) used across every context — journey,
// published route version, journey proposal, and route proposal. Same header, same 11 folds in
// the same order, same wording. A journey (`live: true`) adds live state, actions, and editors;
// a proposal (`layer`) adds the change mark, review items above the head, and a Changed badge +
// muted Was block inside each changed fold.
import type { ReactNode } from "react";
import { Link } from "react-router";

import { useCaller } from "../data/react.ts";
import { useNodeAddresses } from "../journeys/address.ts";
import type { DiffMark } from "../proposals/model.ts";
import { Markdown } from "../ui/markdown.tsx";
import { Actions } from "./Actions.tsx";
import { Question } from "./Affects.tsx";
import { AttachmentList } from "./Attachments.tsx";
import { Checklist } from "./Checklist.tsx";
import { Applies, Connections } from "./Connections.tsx";
import { Contents } from "./Contents.tsx";
import { DatesSection } from "./DatesSection.tsx";
import { datesFold, datesStartOpen } from "./datesShown.ts";
import { Details } from "./Details.tsx";
import { PinEditor } from "./editors.tsx";
import { People } from "./Facts.tsx";
import { changedSections, type SectionId } from "./fieldSection.ts";
import { Header } from "./Header.tsx";
import { nodeDetail, type NodeDetail, type Ready } from "./model.ts";
import { FoldedSections } from "./parts.tsx";
import { Pieces } from "./Pieces.tsx";
import { useRankRow } from "./reads.ts";
import { Rejected } from "./Rejected.tsx";
import { useRename } from "./rename.ts";
import { ResourceList } from "./Resources.tsx";
import { positionOf, sentenceOf, type RankFacts } from "./sentence.ts";
import { Effort } from "./WhyRank.tsx";
import { useNodeWrite } from "./write.ts";

/** Proposal layer overlay for `NodePanel`. */
export interface NodeLayer {
  mark?: DiffMark | undefined;
  before?: Ready | undefined;
  /** Review items for this node, shown above the header. */
  items?: ReactNode;
  /** Trailing "Its changes" fold, kept until ux-7 removes it. */
  changes?: ReactNode;
  /** Back address to the proposal summary (`"< The proposal"`). */
  back?: string | undefined;
}

const EMPTY_SECTIONS: ReadonlySet<SectionId> = new Set();

/** F7, E3: the dates with their pin editor when live; F6: a shortfall's move sent as one patch. */
function Dates({
  view,
  detail,
  live,
  changed,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  changed: boolean;
  before: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const write = useNodeWrite(view, `dates:${detail.node.key}`, detail.node.key);
  return (
    <DatesSection
      view={view}
      detail={detail}
      live={live}
      open={live ? datesStartOpen(detail) : false}
      fold={datesFold(detail.node.kind)}
      changed={changed}
      before={before}
      onMove={live && write.writable ? (move) => void write.run([move]) : undefined}
      pinEditor={
        live ? (
          <>
            <Rejected view={view} write={write} />
            <PinEditor view={view} detail={detail} />
          </>
        ) : undefined
      }
    />
  );
}

/** The one plain sentence: what the node's state means, with links. */
function Sentence({ view, detail, rank }: { view: Ready; detail: NodeDetail; rank: RankFacts }) {
  const { caller } = useCaller();
  return (
    <p className="sentence" data-testid="detail-sentence">
      <Pieces view={view} pieces={sentenceOf(view, detail, rank, caller?.identities)} />
    </p>
  );
}

function MissingNode({ embedded, layer, live, close }: { embedded: boolean; layer: NodeLayer | undefined; live: boolean; close: string }) {
  const missing = layer !== undefined ? "The proposal has no such node." : live ? "The journey has no such node." : "This version has no such node.";
  const Wrapper = embedded ? "div" : "aside";
  return (
    <Wrapper className={embedded ? "stack item-editor" : "detail-panel panel"} data-testid="node-detail-missing">
      {layer?.back === undefined ? null : (
        <Link to={layer.back} data-testid="back-to-proposal">
          {"‹"} The proposal
        </Link>
      )}
      {layer?.items}
      <p className="callout">{missing}</p>
      {layer?.changes}
      <Link to={close}>Close</Link>
    </Wrapper>
  );
}

function NodeFolds({
  view,
  detail,
  live,
  position,
  row,
  changed,
  before,
  extra,
  changes,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  position: RankFacts["position"];
  row: RankFacts["row"];
  changed: ReadonlySet<SectionId>;
  before: { view: Ready; detail: NodeDetail } | undefined;
  extra?: ReactNode;
  changes?: ReactNode;
}) {
  return (
    <div className="detail-folds">
      <Question view={view} detail={detail} live={live} changed={changed.has("question")} before={before} />
      <Applies view={view} detail={detail} live={live} changed={changed.has("applies")} before={before} />
      <Contents view={view} detail={detail} live={live} changed={changed.has("contents")} before={before} />
      <Connections view={view} detail={detail} live={live} changed={changed.has("connections")} before={before} />
      <Checklist view={view} detail={detail} live={live} changed={changed.has("checklist")} before={before} />
      {extra === undefined ? <ResourceList view={view} detail={detail} live={live} changed={changed.has("guidance")} before={before} /> : null}
      <Dates view={view} detail={detail} live={live} changed={changed.has("dates")} before={before} />
      <Effort view={view} detail={detail} live={live} position={position} row={row} changed={changed.has("effort")} before={before} />
      <People view={view} detail={detail} live={live} changed={changed.has("people")} before={before} />
      {live ? <AttachmentList view={view} detail={detail} /> : null}
      {live ? <Details view={view} detail={detail} /> : null}
      {changes}
    </div>
  );
}

/**
 * The one node inspector across journeys, published route versions, and proposals.
 * - `live`: true on a journey or journey proposal; false on a route or route proposal.
 * - `layer`: proposal review overlay (change mark, before view for Was blocks, review items, back link, trailing changes).
 * - `extra`: edit forms (AuthoringPanel) until ux-7 moves them in place; suppresses read-only Guidance fold while present.
 * - `folded`: starts every section closed, as a triage card shows them.
 */
export function NodePanel({
  view,
  nodeKey,
  live = true,
  layer,
  extra,
  folded = false,
}: {
  view: Ready;
  nodeKey: string;
  live?: boolean;
  layer?: NodeLayer | undefined;
  extra?: ReactNode;
  folded?: boolean;
}) {
  const afterDetail = nodeDetail(view, nodeKey);
  const beforeDetail = layer?.before === undefined ? undefined : nodeDetail(layer.before, nodeKey);
  const removed = afterDetail === undefined && beforeDetail !== undefined;
  const activeView = removed && layer?.before !== undefined ? layer.before : view;
  const detail = afterDetail ?? beforeDetail;
  const rename = useRename(activeView, nodeKey, detail?.node.title ?? nodeKey);
  const row = useRankRow(activeView, nodeKey, live && !removed);
  const addresses = useNodeAddresses();
  const embedded = layer?.back !== undefined;

  if (detail === undefined) {
    return <MissingNode embedded={embedded} layer={layer} live={live} close={layer?.back ?? addresses.close()} />;
  }

  const { node } = detail;
  const position = live ? positionOf(activeView, nodeKey) : undefined;
  const description = node.description ?? "";
  const changed = removed || layer?.before === undefined ? EMPTY_SECTIONS : changedSections(layer.before, view, nodeKey);
  const before = removed || layer?.before === undefined || beforeDetail === undefined ? undefined : { view: layer.before, detail: beforeDetail };
  const wasDescription = before !== undefined && changed.has("lead") ? (before.detail.node.description ?? "") : undefined;
  const panelClass = `${embedded ? "stack item-editor" : "detail-panel panel stack"}${removed ? " detail-removed" : ""}`;
  const Wrapper = embedded ? "div" : "aside";

  return (
    <FoldedSections value={folded}>
      <Wrapper className={panelClass} aria-label={node.title} data-testid="node-detail" data-node={nodeKey}>
        {layer?.back === undefined ? null : (
          <Link to={layer.back} data-testid="back-to-proposal">
            {"‹"} The proposal
          </Link>
        )}
        {layer?.items}
        <Header view={activeView} detail={detail} rename={rename} live={live} mark={layer?.mark} before={before?.detail} />
        {live || description !== "" || wasDescription !== undefined ? (
          <div className="detail-lead">
            {live ? <Sentence view={activeView} detail={detail} rank={{ position, row }} /> : null}
            {description === "" ? null : <Markdown text={description} data-testid="description" />}
            {wasDescription !== undefined && wasDescription !== description ? (
              <div className="detail-was stack" data-testid="description-was">
                <span className="detail-was-label muted small">Was</span>
                {wasDescription === "" ? <span className="muted small">No description.</span> : <Markdown text={wasDescription} />}
              </div>
            ) : null}
            {live && !removed ? <Actions view={activeView} detail={detail} onRename={rename.start} /> : null}
          </div>
        ) : null}
        {extra}
        <NodeFolds view={activeView} detail={detail} live={live} position={position} row={row} changed={changed} before={before} extra={extra} changes={layer?.changes} />
      </Wrapper>
    </FoldedSections>
  );
}
