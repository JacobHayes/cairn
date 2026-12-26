// C14: the review rail, in the inspector column while a proposal's layer is on: the one component
// every destination and every view shares. A fixed top (the proposal's head, its outline in one
// sentence, and what holds Apply or qualifies the preview), a body that is either the proposal's
// folds or the item editor of the node picked, and a foot with Discard. The holds and errors never
// live in the replaceable body, so a held Apply always has its line to focus whatever the body
// shows. Reading the proposal is here; acting on it is the band's Apply and this rail's editors.
import type { Schema } from "@cairn/client";
import { useMemo, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";

import type { Authored } from "../authoring/target.ts";
import { forgetRemoved } from "../authoring/unsaved.ts";
import type { Kind, Role } from "../authoring/graph.ts";
import { firstViolatedInTree, violationsByNode } from "../canvas/model.ts";
import { valueOf } from "../data/keyed-read.ts";
import { useJourney, useUserWords } from "../data/react.ts";
import type { Ready } from "../detail/model.ts";
import { NodePanel, type NodeLayer } from "../detail/NodeDetail.tsx";
import { Section } from "../detail/parts.tsx";
import { ShortfallView } from "../detail/ShortfallView.tsx";
import { useNodeAddresses } from "../journeys/address.ts";
import { routeReady } from "../screens/route-reads.ts";
import { useRouteDerived } from "../screens/route-views.ts";
import { Inspector } from "../shell/frame.tsx";
import { FindingIcon } from "../ui/Finding.tsx";
import { Badge, Button } from "../ui/kit.tsx";
import { namedList, plural } from "../ui/words.ts";
import { Markdown } from "../ui/markdown.tsx";
import { Receipt } from "../ui/Receipt.tsx";
import { ChangeList } from "./Changes.tsx";
import { Problem } from "./Entries.tsx";
import type { DrawnLine } from "../canvas/tiles.ts";
import { RailLine, useLineOf, type LineOf } from "./lineSlot.tsx";
import { MarkWord } from "./MarkWord.tsx";
import { ItemList } from "./Items.tsx";
import { useLand } from "./landing.ts";
import { identityDiff, useLayer, type Layer, type LayerModel, type Reviewing } from "./layer.ts";
import { AUTHORING_EDITOR, DIFF_LABELS, itemNode, withMutationsAdded, withoutNodeMutations, type Blocker, type DiffKind, type Proposal } from "./model.ts";
import { rolesAddedBy } from "./review.ts";
import { StalePanel } from "./Stale.tsx";
import { subjectOf, violationNode } from "../data/writes.ts";
import { itemHeading, mutationWords, outlineWords } from "./words.ts";
import { fieldWords } from "../status/words.ts";
import { unsavedLabel } from "../authoring/unsaved.ts";
import "./proposals.css";

/** What each thing that stops an apply says, in the rail's "Apply waits for" line and on Apply's hover. */
const BLOCKER_WORDS: Record<Exclude<Blocker, "editing">, string> = {
  not_open: "it is no longer open",
  stale: "a refresh",
  unresolved: "the choices below",
  invalid: "the proposal to be valid",
  no_preview: "its preview",
};

/** What an editor still holding something is waiting on, said for what it holds: input typed in a form and not saved (`unsent` names the forms), or an edit with a problem. */
function editingWords(invalid: ReadonlySet<string>, unsent: readonly string[]): string[] {
  return [
    ...(invalid.has(AUTHORING_EDITOR) ? [`what you typed in ${namedList(unsent)} to be saved or cleared`] : []),
    ...([...invalid].some((editor) => editor !== AUTHORING_EDITOR) ? ["an edit with a problem to be fixed or dropped"] : []),
  ];
}

/** What the layer's Apply is called: a route's is Publish, which makes its next version. */
export function holdVerb(layer: Layer): string {
  return layer.kind === "route" ? "publishing it" : "applying it";
}

/** "Apply waits for a refresh and the choices below": the holds in words, without counts; none when nothing holds. `invalid` names the editors holding something. */
export function holdsWords(blockers: readonly Blocker[], invalid: ReadonlySet<string>, verb = "Apply", unsent: readonly string[] = []): string | undefined {
  const words = blockers.flatMap((blocker) => (blocker === "not_open" ? [] : blocker === "editing" ? editingWords(invalid, unsent) : [BLOCKER_WORDS[blocker]]));
  if (words.length === 0) {
    return undefined;
  }
  const last = words.at(-1) ?? "";
  return `${verb} waits for ${words.length === 1 ? last : `${words.slice(0, -1).join(", ")} and ${last}`}.`;
}

/** What holds the layer's Apply (Publish for a route), in words; none when nothing does. */
export function layerHolds(layer: Layer, reviewing: Reviewing, blockers: readonly Blocker[] = reviewing.blockers): string | undefined {
  const titleOf = (key: string) => layer.model?.names.node(key) ?? key;
  return holdsWords(blockers, reviewing.invalid, layer.kind === "route" ? "Publish" : "Apply", reviewing.unsent.map((form) => unsavedLabel(form, titleOf)));
}

/** A15, F5: the candidate's violations; node-scoped violations on rendered nodes are marked on their cards and summarised with one jump button, while graph-level and unrendered-node violations remain listed here. */
export function Violations({ layer, model, onPick }: { layer: Layer; model: LayerModel; onPick: (key: string) => void }) {
  const violations = model.preview.violations ?? [];
  if (violations.length === 0) {
    return null;
  }
  const displayed = model.after ?? model.before;
  const byNode = violationsByNode(violations, displayed?.nodes ?? []);
  const railViolations = violations.filter((violation) => {
    const node = violationNode(violation);
    return node === undefined || !byNode.has(node);
  });
  const onNodes = violations.length - railViolations.length;
  const firstMarked = onNodes === 0 || displayed === undefined ? undefined : firstViolatedInTree(displayed.nodes ?? [], byNode);
  const chains = violations.flatMap((violation) => violation.chains?.chains ?? []);
  const before = layer.before;
  const reviewing = layer.reviewing;
  const move = model.editable && reviewing !== undefined ? (next: Schema<"Mutation">) => { reviewing.edit(withMutationsAdded(model.draft, [next])); } : undefined;
  return (
    <div className="callout callout-bad stack" role="alert" data-testid="proposal-violations">
      <strong>As it stands, {holdVerb(layer)} would be refused:</strong>
      {firstMarked === undefined ? null : (
        <button
          type="button"
          className="link rail-violations-jump"
          data-testid="violations-on-nodes"
          data-node={firstMarked}
          onClick={() => { onPick(firstMarked); }}
        >
          <FindingIcon />
          <span>{`${plural(onNodes, "problem")} on its nodes`}</span>
        </button>
      )}
      {railViolations.length === 0 ? null : (
        <ul className="detail-list">
          {railViolations.map((violation, at) => {
            const node = violationNode(violation);
            return (
              <li key={at} data-testid="violation" data-code={violation.code} data-node={node}>
                {node === undefined ? null : <strong>{model.names.node(node)}: </strong>}
                {violation.message}
              </li>
            );
          })}
        </ul>
      )}
      {before === undefined ? null : chains.map((short, at) => <ShortfallView key={at} view={before} short={short} disabled={move === undefined} onMove={move} />)}
    </div>
  );
}

/** C14: a journey's frontier after, in rank order, what joins it marked, and what leaves it. */
function FrontierAfter({ layer, model }: { layer: Layer; model: LayerModel }) {
  const after = model.preview.frontier ?? [];
  const before = new Set(layer.before?.derived.frontier ?? []);
  const leaving = [...before].filter((key) => !after.includes(key));
  return (
    <div className="stack" aria-label="The frontier after" data-testid="frontier-after">
      {after.length === 0 ? <span className="muted">Nothing could be acted on after it.</span> : null}
      <ol className="detail-list">
        {after.map((key) => (
          <li key={key} data-testid="frontier-node" data-node={key} data-status={before.has(key) ? "kept" : "new"}>
            {model.names.node(key)} {before.has(key) || layer.before === undefined ? null : <Badge tone="good">new</Badge>}
          </li>
        ))}
      </ol>
      {leaving.length === 0 ? null : <span className="muted small" data-testid="frontier-leaving">No longer on it: {leaving.map((key) => model.names.node(key)).join(", ")}</span>}
    </div>
  );
}

/** What the rail says when the preview is not the whole story: the engine's refusal, or a destination with no "after". */
function PreviewNotes({ layer, model }: { layer: Layer; model: LayerModel }) {
  return (
    <>
      {model.previewError === undefined ? null : <p className="callout callout-bad">No preview: {model.previewError}</p>}
      {model.known || layer.kind === "deployment" || (model.preview.violations ?? []).length === 0 ? null : (
        <p className="muted small" data-testid="no-graph-after">As it stands it breaks a rule, so the views show the destination as it is, with the changes it names marked.</p>
      )}
    </>
  );
}

/** Who proposed it, and with which agent: where "Proposed by you" lives now (the rows say what it changes). */
function Origin({ proposal }: { proposal: Proposal }) {
  const userWords = useUserWords();
  const from = (proposal.draft.items ?? []).find((item) => item.item === "saved_from");
  return (
    <p className="meta muted" data-testid="proposal-origin">
      Proposed by {userWords(proposal.created_by)}
      {proposal.proposing_agent == null ? "" : " with an agent"}
      {from === undefined ? "" : <>, saved from <SavedFromName journey={from.journey} /></>}.
    </p>
  );
}

/** The journey a saved route came from, by name. */
function SavedFromName({ journey }: { journey: string }) {
  const view = useJourney(journey);
  return <>{view.status === "ready" ? view.journey.header.name : "a journey"}</>;
}

/** The contexts the item and change lists read, over the proposal as saved. */
function useContexts(layer: Layer, model: LayerModel) {
  const structure = model.after ?? model.before ?? { nodes: [] };
  const roles: readonly Role[] = structure.roles ?? [];
  const kinds: readonly Kind[] = structure.participation_kinds ?? [];
  const reviewing = layer.reviewing;
  const edit = reviewing?.edit ?? (() => undefined);
  return {
    items: { draft: model.draft, edit, names: model.names, roles, kinds, unresolved: model.unresolved, checking: model.checking, editable: model.editable },
    changes: { draft: model.draft, edit, names: model.names, editable: model.editable },
  };
}

/** The key beside the Changes fold's head: each kind of change with a swatch of its fill and its count. */
function ChangeKey({ counts }: { counts: Record<DiffKind, number> }) {
  return (
    <span className="layer-key" data-testid="changes-key">
      {(["added", "changed", "removed"] as const).filter((kind) => counts[kind] > 0).map((kind) => (
        <span key={kind} className="layer-key-item" data-kind={kind}>
          <span className={`layer-swatch layer-swatch-${kind}`} aria-hidden="true" />
          {DIFF_LABELS[kind]} {counts[kind]}
        </span>
      ))}
    </span>
  );
}

/** The marked nodes, grouped by what the proposal does to them, then the requirements and the header and other changes in words. */
export function ChangesFold({ model, lineOf, onPick, onLine }: { model: Pick<LayerModel, "marks" | "diff" | "entries" | "names" | "draft">; lineOf: LineOf; onPick: (key: string) => void; onLine: (from: string, to: string) => void }) {
  const counts = { added: 0, changed: 0, removed: 0 };
  for (const mark of Object.values(model.marks)) {
    counts[mark.kind] += 1;
  }
  // A deployment proposal marks identities, not nodes; the key counts those the same way.
  const deployment = useLayer()?.deployment;
  for (const row of deployment === undefined ? [] : identityDiff(deployment.before, deployment.after)) {
    if (row.mark !== undefined) {
      counts[row.mark.kind] += 1;
    }
  }
  const { diff, entries, names } = model;
  const others = (model.draft.mutations ?? []).filter((mutation) => subjectOf(mutation) === undefined);
  const edges = [...diff.edgesAdded.map((edge) => ({ edge, kind: "added" as const })), ...diff.edgesRemoved.map((edge) => ({ edge, kind: "removed" as const }))];
  const total = entries.length + edges.length + others.length;
  return (
    <Section title="Changes" summary={<ChangeKey counts={counts} />} testId="changes-fold">
      {total === 0 ? <p className="muted">It changes nothing in the graph.</p> : null}
      <ul className="plain-list route-list diff-list" data-testid="diff-list">
        {entries.map((entry) => {
          const note = [entry.mark.note, entry.cause === undefined ? undefined : `with ${names.node(entry.cause)}`, entry.fields.length === 0 ? undefined : entry.fields.map(fieldWords).join(", ")].filter((part) => part !== undefined).join(" · ");
          return (
            <li key={entry.key} className="route-list-row" data-testid="diff-node" data-node={entry.key} data-status={entry.mark.kind} data-caused={entry.cause === undefined ? undefined : ""}>
              <MarkWord mark={entry.mark} />
              <button type="button" className="link route-list-title" onClick={() => { onPick(entry.key); }}>
                {names.node(entry.key)}
              </button>
              {note === "" ? null : <span className="muted small">{note}</span>}
            </li>
          );
        })}
        {edges.map(({ edge, kind }) => {
          const words = `${names.node(edge.node)} ${kind === "added" ? "now requires" : "no longer requires"} ${names.node(edge.requires)}`;
          const drawn = lineOf(edge.requires, edge.node);
          return (
            <li key={`${kind}:${edge.node}>${edge.requires}`} className="route-list-row" data-testid="diff-edge" data-status={kind}>
              <MarkWord mark={{ kind }} />
              {drawn.kind === "line" ? (
                <button type="button" className="link route-list-title" onClick={() => { onLine(drawn.from, drawn.to); }}>
                  {words}
                </button>
              ) : (
                <>
                  <span className="route-list-title">{words}</span>
                  <span className="muted small" data-testid="diff-edge-inside">{noLineWords(drawn, names)}</span>
                </>
              )}
            </li>
          );
        })}
        {others.map((mutation, at) => (
          <li key={at} className="route-list-row" data-testid="diff-other">
            <span className="route-list-title">{mutationWords(mutation, names)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Why the view draws no line for a requirement, said in its row instead of opening a view that says "no line". */
function noLineWords(drawn: Exclude<DrawnLine, { kind: "line" }>, names: LayerModel["names"]): string {
  return drawn.kind === "inside" ? `Both are inside ${names.node(drawn.card)}, so no line is drawn.` : "No line is drawn for it in this view.";
}

/** The fold of what still needs a choice: each item about a node picks it, the others are edited here. */
function ChoicesFold({ model, contexts, onPick }: { model: LayerModel; contexts: ReturnType<typeof useContexts>; onPick: (key: string) => void }) {
  const items = model.draft.items ?? [];
  const waiting = items.flatMap((item, index) => (contexts.items.unresolved.has(index) ? [{ item, index }] : []));
  const loose = (key: string | undefined) => key === undefined;
  const general = items.some((item) => loose(itemNode(item)));
  if (waiting.length === 0 && !general) {
    return null;
  }
  // The items about no node have no card to pick, so they stay here, resolved or not, to be read and changed.
  return (
    <Section title={waiting.length === 0 ? "Other choices" : "Needs a choice"} summary={waiting.length === 0 ? undefined : <Badge tone="warn">{waiting.length}</Badge>} open={waiting.length > 0} testId="to-decide">
      {waiting.length === 0 ? null : <ul className="plain-list route-list">
        {waiting.map(({ item, index }) => {
          const node = itemNode(item);
          return node === undefined ? null : (
            <li key={index} className="route-list-row" data-testid="to-decide-item">
              <button type="button" className="link route-list-title" onClick={() => { onPick(node); }}>
                {model.names.node(node)}
              </button>
              <span className="muted small">{itemHeading(item, model.names)}</span>
            </li>
          );
        })}
      </ul>}
      <ItemList context={contexts.items} itemNode={itemNode} only={loose} />
    </Section>
  );
}

/** Builds the `NodeLayer` overlay for `node` under an open proposal layer (both review rail and edit mode). */
export function useProposalNodeLayer(
  layer: Layer | undefined,
  node: string | undefined,
  back: string,
  options: { embedded?: boolean; authored?: Authored | undefined } = {},
): NodeLayer | undefined {
  const model = layer?.model;
  const beforeRoute = valueOf(useRouteDerived(layer?.kind === "route" ? layer.beforeShown : undefined));
  const beforeView = useMemo(
    () => (layer === undefined ? undefined : layer.kind === "route" ? (beforeRoute === undefined ? undefined : routeReady(beforeRoute)) : layer.before),
    [layer, beforeRoute],
  );
  if (layer === undefined || model === undefined || node === undefined) {
    return undefined;
  }
  const structure = model.after ?? model.before ?? { nodes: [] };
  const roles: readonly Role[] = structure.roles ?? [];
  const kinds: readonly Kind[] = structure.participation_kinds ?? [];
  const edit = layer.reviewing?.edit ?? (() => undefined);
  const itemsContext = { draft: model.draft, edit, names: model.names, roles, kinds, unresolved: model.unresolved, checking: model.checking, editable: model.editable };
  const own = (key: string | undefined) => key === node;
  const itemsOf = (model.draft.items ?? []).filter((item) => itemNode(item) === node);
  const hasItems = itemsOf.length > 0;
  // A choice is owed; leaving a node out is optional and says so, so ticking it never reads as progress.
  const owes = itemsOf.some((item) => item.item !== "exclusion");
  const mark = model.marks[node];
  const hasChanges = (model.draft.mutations ?? []).some((mutation) => subjectOf(mutation) === node);
  const itemsPanel = hasItems ? (
    <Section title={owes ? "To decide" : "In the route"} open testId="item-decide">
      <ItemList context={itemsContext} itemNode={itemNode} only={own} />
    </Section>
  ) : undefined;
  const canUndo = options.authored !== undefined && model.editable && layer.reviewing !== undefined && hasChanges && (mark?.kind === "added" || mark?.kind === "changed");
  const undo = canUndo
    ? () => {
        if (options.authored !== undefined) {
          forgetRemoved(options.authored, [{ key: node }]);
        }
        layer.reviewing?.edit(withoutNodeMutations(model.draft, node));
      }
    : undefined;
  const nodeViolations = violationsByNode(model.preview.violations, structure.nodes).get(node);
  return {
    mark,
    before: beforeView,
    back,
    embedded: options.embedded,
    items: itemsPanel,
    undo,
    undoDisabled: layer.reviewing?.write.disabled,
    violations: nodeViolations,
  };
}

/** C14: the node picked under a proposal layer, rendered with the unified `NodePanel` over the proposal's after graph (or before graph for a removed node). */
function ProposalNode({ layer, model, node, back, view }: { layer: Layer; model: LayerModel; node: string; back: string; view: Ready | undefined }) {
  const nodeLayer = useProposalNodeLayer(layer, node, back, { embedded: true });
  const activeView = view ?? nodeLayer?.before;
  if (activeView === undefined) {
    return (
      <div className="stack item-editor" data-testid="node-detail" data-node={node} aria-label={model.names.node(node)}>
        <Link to={back} data-testid="back-to-proposal">
          {"‹"} The proposal
        </Link>
        {nodeLayer?.items}
        <p className="muted small">Reading the node...</p>
      </div>
    );
  }
  return <NodePanel key={`${layer.id}:${node}`} view={activeView} nodeKey={node} live={layer.kind === "journey"} layer={nodeLayer} />;
}

/** The line picked: its card, which the canvas draws in the slot, read only, under the way back to the proposal. */
function LineBody({ back }: { back: string }) {
  return (
    <div className="stack item-editor" data-testid="line-editor">
      <Link to={back} data-testid="back-to-proposal">
        {"‹"} The proposal
      </Link>
      <RailLine />
    </div>
  );
}

/** What the rail holds while no node is picked: the description, what still needs a choice, the changes, what can be acted on after, and every change. */
function ProposalBody({ layer, model, lineOf, onPick, onLine }: { layer: Layer; model: LayerModel; lineOf: LineOf; onPick: (key: string) => void; onLine: (from: string, to: string) => void }) {
  const contexts = useContexts(layer, model);
  const proposal = layer.review?.proposal;
  const added = rolesAddedBy(model);
  return (
    <>
      {proposal?.draft.description == null ? null : <Markdown text={proposal.draft.description} />}
      {added.length === 0 ? null : (
        <p className="muted small" data-testid="roles-added">
          It adds {added.length === 1 ? "the role" : "the roles"} {added.map((role) => role.title ?? role.id).join(", ")}.
        </p>
      )}
      <div className="detail-folds">
        <ChoicesFold model={model} contexts={contexts} onPick={onPick} />
        <ChangesFold model={model} lineOf={lineOf} onPick={onPick} onLine={onLine} />
        {layer.kind !== "journey" || model.preview.frontier === undefined || !model.known ? null : (
          <Section title="What can be acted on after" testId="frontier-section">
            <FrontierAfter layer={layer} model={model} />
          </Section>
        )}
        <Section title="All its changes" testId="all-changes">
          <ChangeList context={contexts.changes} />
        </Section>
      </div>
    </>
  );
}

/** The head: the proposal's title, then `notes` (what holds Apply comes before the attribution, so a sheet at its peek says what is to be done), then who proposed it. */
function Head({ proposal, notes }: { proposal: Proposal; notes?: ReactNode }) {
  return (
    <header className="stack layer-head detail-head" data-testid="rail-head">
      <span className="row">
        <h2 data-testid="proposal-title">{proposal.draft.title}</h2>
      </span>
      {notes}
      <Origin proposal={proposal} />
    </header>
  );
}

/** The rail's body for a proposal that is not under review: its title, proposer and changes in words, read only. */
function Closed({ layer }: { layer: Layer }) {
  const proposal = layer.review?.proposal;
  if (proposal === undefined) {
    return null;
  }
  return (
    <aside className="detail-panel panel stack" aria-label="The proposal" data-testid="proposal-rail" data-mode={layer.mode}>
      {/* The band says which proposal and how it ended; the card keeps who proposed it and what it did. */}
      <Origin proposal={proposal} />
      {/* What it did, or for a discarded one what it would have done: the band says which. */}
      <p data-testid="rail-outline">{outlineWords(layer.review?.preview.outline ?? {}, proposal.status === "applied" ? "done" : "undone")}</p>
      {proposal.draft.description == null ? null : <Markdown text={proposal.draft.description} />}
    </aside>
  );
}

/** What holds Apply, in words; at a phone's peek the short line. */
function HoldsLine({ holds, blockers }: { holds: string | undefined; blockers: readonly Blocker[] }) {
  if (holds === undefined) {
    return null;
  }
  return (
    <p tabIndex={-1} className="rail-holds" role="status" data-testid="apply-waits" data-blockers={blockers.join(" ")}>
      {blockers.includes("unresolved") ? (
        <>
          <span className="rail-holds-full">{holds}</span>
          <span className="rail-holds-peek" aria-hidden="true">
            Choices needed. Apply shows them.
          </span>
        </>
      ) : (
        holds
      )}
    </p>
  );
}

/** C14: the review rail of the layer on the page; `selected` is the node picked, if any, whose `NodePanel` replaces the proposal's folds, and `edge` the line picked (`<from>~<to>`), whose card does. */
export function Rail({ selected, edge, view }: { selected: string | undefined; edge?: string | undefined; view?: Ready | undefined }) {
  const layer = useLayer();
  const addresses = useNodeAddresses();
  const navigate = useNavigate();
  const lineOf = useLineOf();
  const land = useLand(layer);
  if (layer === undefined || layer.review === undefined) {
    return null;
  }
  const { model, reviewing, review } = layer;
  const proposal = review.proposal;
  if (layer.mode !== "reviewing" || model === undefined || reviewing === undefined) {
    return (
      <Inspector focus={`proposal:${layer.id}`} reveal={false}>
        <Closed layer={layer} />
      </Inspector>
    );
  }
  const onPick = (key: string) => void navigate(addresses.open(key), { state: { reveal: { key, how: "centre" } } });
  // A requirement the proposal adds or removes opens the line the view draws for it.
  const onLine = (from: string, to: string) => void navigate(addresses.line(from, to));
  const lined = selected === undefined && edge !== undefined && layer.kind !== "deployment";
  const holds = layerHolds(layer, reviewing, reviewing.blockers.filter((blocker) => blocker !== "stale")); // the out-of-date panel says the refresh
  const body: ReactNode =
    selected !== undefined && layer.kind !== "deployment" ? <ProposalNode layer={layer} model={model} node={selected} back={addresses.close()} view={view} /> : lined ? <LineBody back={addresses.close()} /> : <ProposalBody layer={layer} model={model} lineOf={lineOf} onPick={onPick} onLine={onLine} />;
  return (
    <Inspector focus={`proposal:${layer.id}:${selected ?? edge ?? ""}`} reveal={selected !== undefined || lined || reviewing.blockers.some((blocker) => blocker !== "editing")}>
      <aside className="detail-panel panel stack rail" aria-label="The proposal" data-testid="proposal-rail" data-mode={layer.mode} data-revision={proposal.revision}>
        <div className="stack rail-lead">
          <Head
            proposal={proposal}
            notes={
              <div className="stack rail-notes" data-testid="rail-notes">
                <HoldsLine holds={holds} blockers={reviewing.blockers} />
                <StalePanel review={review} disabled={!model.editable} onRefresh={reviewing.refresh} />
                <Problem write={reviewing.write} onDismiss={reviewing.write.dismiss} />
                <Receipt receipt={reviewing.write.receipt} />
                <PreviewNotes layer={layer} model={model} />
                <Violations layer={layer} model={model} onPick={onPick} />
              </div>
            }
          />
          <p data-testid="rail-outline">{outlineWords(model.outline)}</p>
        </div>
        {body}
        {proposal.status !== "open" ? null : (
          <footer className="layer-foot">
            <Button disabled={reviewing.write.disabled} onClick={() => { reviewing.discard(land); }} data-testid="discard-proposal">
              Discard the proposal
            </Button>
          </footer>
        )}
      </aside>
    </Inspector>
  );
}
