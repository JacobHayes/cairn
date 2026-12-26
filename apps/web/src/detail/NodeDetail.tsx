// C8, C14: the unified node inspector (`NodePanel`) used across every context — journey,
// published route version, journey proposal, and route proposal. Same header, same folds in
// the same order, same wording. A journey (`live: true`) adds live state, actions, and editors;
// a proposal (`layer`) adds the change mark, review items above the head, and a Changed badge +
// muted Was block inside each changed fold. In edit mode (`authored`), each structural fold
// renders its editor in place and saves directly to the journey or open proposal.
import type { ReactNode } from "react";
import { Link } from "react-router";

import { canHoldChildren, type GraphNode } from "../authoring/graph.ts";
import { BasicsFields, CompletionFields, DecisionFields, has, IncludeFields, WeightFields } from "../authoring/NodeFields.tsx";
import { holds, NodeFormFoot, Relevance, Rules, useNodeForm } from "../authoring/NodeForm.tsx";
import { ResourceEditor } from "../authoring/ResourceEditor.tsx";
import { Breakdown, EdgesEditor, ParticipationWiring, PlaceEditor, RemoveNode } from "../authoring/StructureEditors.tsx";
import type { Authored } from "../authoring/target.ts";
import { mergeViolations } from "../canvas/model.ts";
import { useCaller } from "../data/react.ts";
import type { Violation } from "../data/writes.ts";
import { useNodeAddresses } from "../journeys/address.ts";
import type { DiffMark } from "../proposals/model.ts";
import { daysWords } from "../status/when.ts";
import { FindingIcon, usePublishEditViolations } from "../ui/Finding.tsx";
import { Button } from "../ui/kit.tsx";
import { Markdown } from "../ui/markdown.tsx";
import { Actions } from "./Actions.tsx";
import { Question, QuestionBody } from "./Affects.tsx";
import { AttachmentList } from "./Attachments.tsx";
import { Checklist, ChecklistBody } from "./Checklist.tsx";
import { Applies, AppliesBody, Connections, ConnectionsBody } from "./Connections.tsx";
import { Contents, ContentsBody } from "./Contents.tsx";
import { DatesBody, DatesSection } from "./DatesSection.tsx";
import { datesFold, datesStartOpen } from "./datesShown.ts";
import { Details } from "./Details.tsx";
import { PinEditor } from "./editors.tsx";
import { People, PeopleBody } from "./Facts.tsx";
import { ANSWER_TYPE_WORDS, changedSections, type SectionId } from "./fieldSection.ts";
import { foldKey } from "./folds.ts";
import { Header } from "./Header.tsx";
import { isWork, nodeDetail, type NodeDetail, type Ready } from "./model.ts";
import { FoldedSections, Section } from "./parts.tsx";
import { Pieces } from "./Pieces.tsx";
import { useRankRow } from "./reads.ts";
import { Rejected } from "./Rejected.tsx";
import { useRename, type Rename } from "./rename.ts";
import { GuidanceBody, ResourceList } from "./Resources.tsx";
import { positionOf, sentenceOf, type RankFacts } from "./sentence.ts";
import { Effort, EffortBody } from "./WhyRank.tsx";
import { useNodeWrite } from "./write.ts";

/** Proposal layer overlay for `NodePanel`. */
export interface NodeLayer {
  mark?: DiffMark | undefined;
  before?: Ready | undefined;
  /** Review items for this node, shown above the header. */
  items?: ReactNode;
  /** Back address to the proposal summary (`"< The proposal"`). */
  back?: string | undefined;
  /** True when rendered inside `Rail`'s panel chrome rather than standalone in `Inspector`. */
  embedded?: boolean | undefined;
  /** Drops every mutation in the proposal whose subject is this node (in edit mode, on added/changed nodes). */
  undo?: (() => void) | undefined;
  /** Whether the undo button is disabled while a proposal write is in flight. */
  undoDisabled?: boolean | undefined;
  /** Preview violations on this node under the proposal layer. */
  violations?: readonly Violation[] | undefined;
}

/** Per-node violation summary lines rendered directly under the inspector head. */
function NodeViolations({ violations }: { violations: readonly Violation[] | undefined }) {
  if (violations === undefined || violations.length === 0) {
    return null;
  }
  return (
    <div role="alert" data-testid="node-violations">
      <ul className="detail-violations">
        {violations.map((violation, index) => (
          <li key={index} className="detail-violation" data-testid="node-violation" data-code={violation.code}>
            <FindingIcon />
            <span>{violation.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const EMPTY_SECTIONS: ReadonlySet<SectionId> = new Set();
const COMPLETION_FIELDS = ["checklist", "requires_checklist", "requires_artifact", "requires_note", "placeholder"] as const;

type BeforeSnapshot = { view: Ready; detail: NodeDetail } | undefined;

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
  before: BeforeSnapshot;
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
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  position: RankFacts["position"];
  row: RankFacts["row"];
  changed: ReadonlySet<SectionId>;
  before: BeforeSnapshot;
}) {
  return (
    <div className="detail-folds">
      <Question view={view} detail={detail} live={live} changed={changed.has("question")} before={before} />
      <Applies view={view} detail={detail} live={live} changed={changed.has("applies")} before={before} />
      <Contents view={view} detail={detail} live={live} changed={changed.has("contents")} before={before} />
      <Connections view={view} detail={detail} live={live} changed={changed.has("connections")} before={before} />
      <Checklist view={view} detail={detail} live={live} changed={changed.has("checklist")} before={before} />
      <ResourceList view={view} detail={detail} live={live} changed={changed.has("guidance")} before={before} />
      <Dates view={view} detail={detail} live={live} changed={changed.has("dates")} before={before} />
      <Effort view={view} detail={detail} live={live} position={position} row={row} changed={changed.has("effort")} before={before} />
      <People view={view} detail={detail} live={live} changed={changed.has("people")} before={before} />
      {live ? <AttachmentList view={view} detail={detail} /> : null}
      {live ? <Details view={view} detail={detail} /> : null}
    </div>
  );
}

interface EditFoldsProps {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  changed: ReadonlySet<SectionId>;
  before: BeforeSnapshot;
  authored: Authored;
  authoredNode: GraphNode;
  form: ReturnType<typeof useNodeForm>;
}

function EditStructureFolds({ view, detail, live, changed, before, authored, authoredNode, form }: EditFoldsProps) {
  const { node } = detail;
  const choices = authoredNode.choices ?? [];
  const questionSummary = choices.length === 0 ? ANSWER_TYPE_WORDS[authoredNode.answer_type ?? "boolean"] : `${String(choices.length)} choices`;
  const hasCondition = authoredNode.relevant_when != null;
  const appliesProblem = holds(form.fields, ["relevant_when"]);
  const breaksDown = isWork(authoredNode);
  const editsIncludes = has(form.fields, "includes");
  const includesProblem = holds(form.fields, ["includes"]);
  const contentsSummary = detail.children.length > 0 ? String(detail.children.length) : authoredNode.includes != null ? undefined : "None";
  const reqCount = (authoredNode.requires ?? []).length;
  return (
    <>
      {node.kind === "decision" ? (
        <Section title="Question" summary={questionSummary} open changed={changed.has("question")} was={changed.has("question") && before !== undefined ? <QuestionBody view={before.view} detail={before.detail} live={live} /> : undefined} fold={foldKey(node.kind, "question")} testId="question">
          <DecisionFields props={form.fields} />
        </Section>
      ) : null}
      <Section title="When it applies" summary={hasCondition ? "1" : "None"} open={appliesProblem || changed.has("applies")} changed={changed.has("applies")} was={changed.has("applies") && before !== undefined ? <AppliesBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined} fold={appliesProblem ? undefined : foldKey(node.kind, "applies")} testId="applies">
        {hasCondition ? null : <span className="muted small">None</span>}
        <Relevance props={form.fields} />
      </Section>
      {canHoldChildren(node.kind) ? (
        <Section title="Contents" summary={contentsSummary} open={authoredNode.placeholder === true || authoredNode.includes != null || detail.children.length > 0 || includesProblem || changed.has("contents")} changed={changed.has("contents")} was={changed.has("contents") && before !== undefined ? <ContentsBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined} fold={includesProblem ? undefined : foldKey(node.kind, "contents")} testId="contents">
          {detail.children.length > 0 ? <ContentsBody view={view} detail={detail} live={live} readOnly /> : breaksDown || editsIncludes ? null : <span className="muted small">None</span>}
          {editsIncludes ? <IncludeFields props={form.fields} /> : null}
          {breaksDown ? <Breakdown authored={authored} node={authoredNode} /> : null}
        </Section>
      ) : null}
      <Section title="Connections" summary={reqCount === 0 ? "None" : String(reqCount)} open={reqCount > 0 || changed.has("connections")} changed={changed.has("connections")} was={changed.has("connections") && before !== undefined ? <ConnectionsBody view={before.view} detail={before.detail} live={live} /> : undefined} fold={foldKey(node.kind, "connections")} testId="connections">
        <EdgesEditor authored={authored} node={authoredNode} />
        <div className="stack" data-testid="where-it-sits">
          <span className="label">Where it sits</span>
          <PlaceEditor authored={authored} node={authoredNode} />
        </div>
      </Section>
    </>
  );
}

function EditDetailFolds({ view, detail, live, changed, before, authored, authoredNode, form }: EditFoldsProps) {
  const { node } = detail;
  const completion = COMPLETION_FIELDS.filter((field) => has(form.fields, field));
  const checklistCount = (authoredNode.checklist ?? []).length;
  const completionProblem = holds(form.fields, completion);
  const resourceCount = (authoredNode.resources ?? []).length;
  const hasDateRules = authoredNode.due_by != null || authoredNode.not_before != null;
  const datesProblem = holds(form.fields, ["due_by", "not_before"]);
  const hasEffort = authoredNode.estimate != null || authoredNode.weight !== undefined;
  const effortSummary = authoredNode.estimate != null ? daysWords(authoredNode.estimate) : authoredNode.weight !== undefined ? `weight ${String(authoredNode.weight)}` : "None";
  const effortProblem = holds(form.fields, ["weight", "estimate"]);
  const peopleCount = Object.keys(authoredNode.participations ?? {}).length;
  return (
    <>
      {completion.length === 0 ? null : (
        <Section title="Checklist and completion" summary={checklistCount === 0 ? "None" : String(checklistCount)} open={completionProblem || checklistCount > 0 || changed.has("checklist")} changed={changed.has("checklist")} was={changed.has("checklist") && before !== undefined ? <ChecklistBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined} fold={completionProblem ? undefined : foldKey(node.kind, "checklist")} testId="checklist">
          <CompletionFields props={form.fields} />
        </Section>
      )}
      <Section title="Guidance" summary={resourceCount === 0 ? "None" : String(resourceCount)} open={resourceCount > 0 || changed.has("guidance")} changed={changed.has("guidance")} was={changed.has("guidance") && before !== undefined ? <GuidanceBody view={before.view} detail={before.detail} live={live} /> : undefined} fold={foldKey(node.kind, "guidance")} testId="resources">
        {resourceCount === 0 ? <span className="muted small">None</span> : null}
        <ResourceEditor authored={authored} node={authoredNode} />
      </Section>
      <Section title="Dates" summary={hasDateRules ? undefined : "None"} open={datesProblem || changed.has("dates")} changed={changed.has("dates")} was={changed.has("dates") && before !== undefined ? <DatesBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined} fold={datesProblem ? undefined : datesFold(node.kind)} testId="dates">
        {hasDateRules ? null : <span className="muted small">None</span>}
        <Rules props={form.fields} />
      </Section>
      <Section title="Effort" summary={effortSummary} open={effortProblem || changed.has("effort")} changed={changed.has("effort")} was={changed.has("effort") && before !== undefined ? <EffortBody view={before.view} detail={before.detail} live={live} position={undefined} row={undefined} open={false} includeRank={false} /> : undefined} fold={effortProblem ? undefined : foldKey(node.kind, "effort")} testId="effort">
        {hasEffort ? null : <span className="muted small">None</span>}
        <WeightFields props={form.fields} />
      </Section>
      <Section title="People" summary={peopleCount === 0 ? "None" : String(peopleCount)} open={changed.has("people")} changed={changed.has("people")} was={changed.has("people") && before !== undefined ? <PeopleBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined} fold={foldKey(node.kind, "people")} testId="participations">
        {peopleCount === 0 ? <span className="muted small">None</span> : null}
        <ParticipationWiring authored={authored} node={authoredNode} />
      </Section>
      {live ? <AttachmentList view={view} detail={detail} startOpen={false} readOnly /> : null}
      {live ? <Details view={view} detail={detail} /> : null}
    </>
  );
}

function DescriptionWas({ before, current }: { before: string | undefined; current: string }) {
  if (before === undefined || before === current) {
    return null;
  }
  return (
    <div className="detail-was stack" data-testid="description-was">
      <span className="detail-was-label muted small">Was</span>
      {before === "" ? <span className="muted small">No description.</span> : <Markdown text={before} />}
    </div>
  );
}

/** Edit mode body: one `useNodeForm` across the structural folds, with independent immediate-save editors in place. */
function EditingBody({
  view,
  detail,
  live,
  position,
  row,
  changed,
  before,
  wasDescription,
  rename,
  authored,
  authoredNode,
  layer,
  onRemoved,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  position: RankFacts["position"];
  row: RankFacts["row"];
  changed: ReadonlySet<SectionId>;
  before: BeforeSnapshot;
  wasDescription: string | undefined;
  rename: Rename;
  authored: Authored;
  authoredNode: GraphNode;
  layer: NodeLayer | undefined;
  onRemoved: (() => void) | undefined;
}) {
  const form = useNodeForm(authored, authoredNode);
  usePublishEditViolations(form.violations);
  const violations = mergeViolations(layer?.violations, form.violations);
  const foldProps: EditFoldsProps = { view, detail, live, changed, before, authored, authoredNode, form };
  return (
    <>
      <NodeViolations violations={violations} />
      <div className="stack author-panel" data-testid="node-form" data-node={detail.node.key}>
        <div className="detail-lead">
          {live ? <Sentence view={view} detail={detail} rank={{ position, row }} /> : null}
          <BasicsFields props={form.fields} />
          <DescriptionWas before={wasDescription} current={detail.node.description ?? ""} />
          {live ? <Actions view={view} detail={detail} onRename={rename.start} /> : null}
        </div>
        <div className="detail-folds">
          <EditStructureFolds {...foldProps} />
          <EditDetailFolds {...foldProps} />
        </div>
        <NodeFormFoot form={form} />
      </div>
      <div className="row panel-foot" data-testid="node-foot">
        <RemoveNode authored={authored} node={authoredNode} onRemoved={onRemoved ?? (() => undefined)} />
        {layer?.undo === undefined ? null : (
          <Button disabled={layer.undoDisabled} onClick={layer.undo} data-testid="undo-node-changes">
            Undo its changes
          </Button>
        )}
      </div>
    </>
  );
}

function ReadBody({
  view,
  detail,
  live,
  removed,
  position,
  row,
  changed,
  before,
  wasDescription,
  rename,
  violations,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  removed: boolean;
  position: RankFacts["position"];
  row: RankFacts["row"];
  changed: ReadonlySet<SectionId>;
  before: BeforeSnapshot;
  wasDescription: string | undefined;
  rename: Rename;
  violations: readonly Violation[] | undefined;
}) {
  const description = detail.node.description ?? "";
  return (
    <>
      <NodeViolations violations={violations} />
      {live || description !== "" || wasDescription !== undefined ? (
        <div className="detail-lead">
          {live ? <Sentence view={view} detail={detail} rank={{ position, row }} /> : null}
          {description === "" ? null : <Markdown text={description} data-testid="description" />}
          <DescriptionWas before={wasDescription} current={description} />
          {live && !removed ? <Actions view={view} detail={detail} onRename={rename.start} /> : null}
        </div>
      ) : null}
      <NodeFolds view={view} detail={detail} live={live} position={position} row={row} changed={changed} before={before} />
    </>
  );
}

/**
 * The one node inspector across journeys, published route versions, and proposals.
 * - `live`: true on a journey or journey proposal; false on a route or route proposal.
 * - `layer`: proposal review overlay (change mark, before view for Was blocks, review items, back link, undo action).
 * - `authored`: edit target when edit mode is on; converts each structural fold into its editor in place.
 * - `folded`: starts every section closed, as a triage card shows them.
 */
export function NodePanel({
  view,
  nodeKey,
  live = true,
  layer,
  authored,
  onRemoved,
  folded = false,
}: {
  view: Ready;
  nodeKey: string;
  live?: boolean;
  layer?: NodeLayer | undefined;
  authored?: Authored | undefined;
  onRemoved?: (() => void) | undefined;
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
  const embedded = layer?.embedded === true;

  if (detail === undefined) {
    return <MissingNode embedded={embedded} layer={layer} live={live} close={layer?.back ?? addresses.close()} />;
  }

  const position = live ? positionOf(activeView, nodeKey) : undefined;
  const changed = removed || layer?.before === undefined ? EMPTY_SECTIONS : changedSections(layer.before, view, nodeKey);
  const before = removed || layer?.before === undefined || beforeDetail === undefined ? undefined : { view: layer.before, detail: beforeDetail };
  const wasDescription = before !== undefined && changed.has("lead") ? (before.detail.node.description ?? "") : undefined;
  const panelClass = `${embedded ? "stack item-editor" : "detail-panel panel stack"}${removed ? " detail-removed" : ""}`;
  const Wrapper = embedded ? "div" : "aside";
  const authoredNode = !removed && authored !== undefined ? authored.tree.byKey.get(nodeKey) : undefined;

  return (
    <FoldedSections value={folded}>
      <Wrapper className={panelClass} aria-label={detail.node.title} data-testid="node-detail" data-node={nodeKey}>
        {layer?.back === undefined ? null : (
          <Link to={layer.back} data-testid="back-to-proposal">
            {"‹"} The proposal
          </Link>
        )}
        {layer?.items}
        <Header view={activeView} detail={detail} rename={rename} live={live} mark={layer?.mark} before={before?.detail} />
        {authored !== undefined && authoredNode !== undefined ? (
          <EditingBody view={activeView} detail={detail} live={live} position={position} row={row} changed={changed} before={before} wasDescription={wasDescription} rename={rename} authored={authored} authoredNode={authoredNode} layer={layer} onRemoved={onRemoved} />
        ) : (
          <ReadBody view={activeView} detail={detail} live={live} removed={removed} position={position} row={row} changed={changed} before={before} wasDescription={wasDescription} rename={rename} violations={layer?.violations} />
        )}
      </Wrapper>
    </FoldedSections>
  );
}
