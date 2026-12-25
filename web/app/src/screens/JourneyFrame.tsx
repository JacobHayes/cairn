// A journey's page: the header (title, status, the View picker, `⋯`), the active
// filters, and the view the address names (the graph first), with the inspector column beside
// it: the open node's detail, or the journey card when nothing is selected. The Summary is the
// journey's front page. The head stays put and the projection and the inspector scroll on
// their own (screens.css; the frame's slots are shell/frame.tsx). The journey is read and derived in the tab and kept current (H6); what it
// shows is in the address (journeys/address.ts, canvas/settings.ts), so every link keeps it: the
// view state every view shares is parsed here once (journeys/view.ts) and handed to the views.
// Edit mode adds the structure's editors: the node's structure in its detail, and
// drawing a requirement between two cards.
import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { usePage } from "../address.ts";

import { ConnectContext, useEdgeDrawing } from "../authoring/connect.tsx";
import { AuthoringPanel } from "../authoring/AuthoringPanel.tsx";
import { EditBand } from "../authoring/EditBand.tsx";
import { HeaderEditor } from "../journeys/HeaderEditor.tsx";
import { domainOf, journeyAuthored } from "../authoring/target.ts";
import { stepsFor } from "../canvas/ladder.ts";
import { useSelection, type Selection } from "../canvas/selection.ts";
import { graphPath, graphViewFrom, type GraphView } from "../canvas/settings.ts";
import { useIsJourneyId, useJourney } from "../data/react.ts";
import type { Ready } from "../detail/model.ts";
import { NodePanel } from "../detail/NodeDetail.tsx";
import { SelectionPanel } from "../detail/SelectionPanel.tsx";
import { indexPath, unavailableScreens, useNodeAddresses, type Screen } from "../journeys/address.ts";
import { JourneyCard } from "../journeys/JourneyCard.tsx";
import { JourneyPeoplePanel } from "../journeys/JourneyPeople.tsx";
import { SummaryPage } from "../summary/SummaryPage.tsx";
import { useJourneyTarget } from "../journeys/useJourneyTarget.ts";
import { isStock, JOURNEY_OFFERS, useViewState, ViewStateContext } from "../journeys/view.ts";
import { ApplyButton, Band, ProposalHeading } from "../proposals/Band.tsx";
import { DestinationProposals } from "../proposals/DestinationProposals.tsx";
import { JourneyLayerHost } from "../proposals/Hosts.tsx";
import { useLayer, useReviewing } from "../proposals/layer.ts";
import { LineSlotHost } from "../proposals/lineSlot.tsx";
import { Rail } from "../proposals/Rail.tsx";
import { Inspector, usePageKeys } from "../shell/frame.tsx";
import { InsertEntryContext, useInserting } from "../insert/entry.ts";
import { InsertStepper, type InsertPreview } from "../insert/Stepper.tsx";
import { JourneyHeader } from "./JourneyHeader.tsx";
import { KeySheet } from "./KeySheet.tsx";
import { useEscapeTo } from "../shell/useEscapeTo.ts";
import { keyBindingsFor, useJourneyKeys } from "./keys.ts";
import { useViewStateValue } from "./useViewStateValue.ts";
import { useWritable } from "./writable.ts";
import { ProjectionBody, type ProjectionProps } from "./Projections.tsx";
import "./screens.css";
import { Failed } from "../ui/Failed.tsx";
import { Pending } from "../ui/Pending.tsx";

const InsertionCanvas = lazy(() => import("../insert/Preview.tsx").then((module) => ({ default: module.InsertionCanvas })));

export interface FrameProps {
  id: string;
  screen: Screen;
  /** The node whose detail is open. */
  selected: string | undefined;
  /** The line whose card is open, `<from>~<to>`, when no node is; the canvas draws its card in the inspector. */
  edge?: string | undefined;
  /** The proposal whose layer is on (C14). */
  proposal?: string | undefined;
}

/**
 * What to show while journey `id` is not derived (or not there), and `children` once it is.
 * The page is keyed by the journey by its caller, so going to another journey starts every
 * row afresh: its drafts and rejections are that journey's, even where two journeys from
 * one route share node keys.
 */
export function JourneyGate({ id, children }: { id: string; children: (ready: Ready) => ReactNode }) {
  const journey = useJourney(id);
  switch (journey.status) {
    case "loading":
      return <p className="muted small">Deriving the journey...</p>;
    case "missing":
      return <JourneyMissing />;
    case "failed":
      return <p className="callout callout-bad"><Failed what="The journey" error={journey.message} /></p>;
    case "skew":
      return <p className="callout">This journey comes from a newer Cairn; reload to see it.</p>;
    case "ready":
      return children(journey);
  }
}

function JourneyMissing() {
  return <p className="callout" data-testid="journey-missing">This journey does not exist. <Link to={indexPath()}>All journeys</Link></p>;
}

/** Back from a node opened off the pass to the pass rail, which the cards put in the inspector's place. */
function BackToPass() {
  const addresses = useNodeAddresses();
  return (
    <Link className="back-to-pass" to={addresses.close()} data-testid="back-to-pass">
      ‹ Back to pass
    </Link>
  );
}

interface InspectorSlotProps {
  ready: Ready;
  screen: Screen;
  selected: string | undefined;
  /** The line whose card is open: under the layer's review it is the rail's body, else the canvas draws it. */
  edge: string | undefined;
  /** The walk's current card: its own panel is the node's editor, so the address naming it opens nothing beside it. */
  walkCard: string | undefined;
  structure: ReactNode;
  card: boolean;
  inserting: ReturnType<typeof useInserting>;
  selection: Selection;
  authored: ProjectionProps["authored"];
}

/** What goes in the frame's inspector column: the open node's detail, or the journey card when nothing is open (the cards' pass rail is theirs). */
function InspectorSlot({ ready, screen, selected, edge, structure, card, inserting, selection, authored, walkCard }: InspectorSlotProps) {
  const journey = ready.journey.header.id;
  const page = usePage();
  const inPeople = page?.name === "journeyPeople" || page?.name === "journeyPerson";
  const personKey = page?.name === "journeyPerson" ? page.params["key"] : undefined;
  const layer = useLayer();
  const insertable = useMemo(() => (inserting.at === undefined ? undefined : journeyAuthored(ready)), [ready, inserting.at]);
  // The layer: the proposal is what is being inspected while it is under review (unless editing a selected node); one that is over shows its rail until a node is opened.
  if (layer?.review !== undefined && ((layer.mode === "reviewing" && !(authored !== undefined && selected !== undefined)) || (selected === undefined && edge === undefined))) {
    return <Rail selected={selected} edge={edge} view={ready} />;
  }
  if (inserting.at !== undefined && insertable !== undefined) {
    return (
      <Inspector focus="insert-route">
        <InsertStepper key={`${domainOf(insertable)}:${inserting.at.parent ?? ""}`} authored={insertable} parent={inserting.at.parent} onClose={inserting.close} onPreview={inserting.setPreview} />
      </Inspector>
    );
  }
  if ((screen === "graph" || screen === "list") && selection.members.length >= 2) {
    return (
      <Inspector focus={`${journey}:selection`}>
        <SelectionPanel ready={ready} selection={selection} authored={authored} />
      </Inspector>
    );
  }
  if (screen === "walk" && selected !== undefined && selected === walkCard) {
    return null;
  }
  if (inPeople) {
    return (
      <Inspector focus={personKey === undefined ? `${journey}:people` : `${journey}:person:${personKey}`}>
        <JourneyPeoplePanel ready={ready} personKey={personKey} />
      </Inspector>
    );
  }
  if (selected !== undefined) {
    const scope = authored === undefined ? journey : domainOf(authored);
    return (
      <Inspector focus={`${scope}:${selected}`}>
        {screen === "walk" ? <BackToPass /> : null}
        {/* Keyed by target (or proposal) and node, so every form and rejection in it is that node's. */}
        <NodePanel key={`${scope}:${selected}`} view={ready} nodeKey={selected} live={layer?.mode !== "reviewing"} extra={structure} />
      </Inspector>
    );
  }
  return !card || screen === "summary" ? null : (
    <Inspector focus={journey} reveal={false}>
      <JourneyCard ready={ready} />
    </Inspector>
  );
}

/** The page's body: the route being placed, drawn as review will draw it, while the stepper has a preview; else the page's own. */
function Workspace({ ready, view, screen, selected, edge, authored, drawing, selection, preview, onCard }: Pick<FrameProps, "screen" | "selected" | "edge"> & { onCard: ProjectionProps["onCard"]; ready: Ready; view: GraphView; authored: ProjectionProps["authored"]; drawing: ProjectionProps["drawing"]; selection: Selection; preview: InsertPreview | undefined }) {
  if (preview !== undefined) {
    return (
      <Suspense fallback={<Pending>Drawing the preview...</Pending>}>
        <InsertionCanvas preview={preview} domain={ready.journey.header.id} />
      </Suspense>
    );
  }
  if (screen === "summary") {
    return <SummaryPage ready={ready} note={<SummaryNote />} />;
  }
  return <ProjectionBody ready={ready} view={view} screen={screen} selected={selected} edge={edge} authored={authored} drawing={drawing} selection={selection} onCard={onCard} />;
}

/** C1, C2: off the stock view, the Summary says the view state is not its to apply. */
function SummaryNote() {
  const { state } = useViewState();
  return isStock(state) ? null : (
    <p className="muted small" data-testid="summary-whole">
      The summary counts the whole journey. Depth, Filter and search apply to the other views.
    </p>
  );
}

function useJourneyAuthored(ready: Ready, planned: boolean, edit: boolean, writable: boolean, layer: ReturnType<typeof useLayer>) {
  const proposal = layer?.review?.proposal;
  // Only attach authoring when `ready` is the derived preview of `proposal.revision`, never a stale preview or the before-graph.
  const editingLayer =
    planned &&
    edit &&
    layer?.mode === "reviewing" &&
    layer.drawnAs === "after" &&
    layer.model?.checking === false &&
    proposal !== undefined &&
    proposal.status === "open" &&
    layer.review?.stale == null
      ? layer
      : undefined;
  const authored = useMemo(
    () =>
      editingLayer !== undefined && proposal !== undefined
        ? journeyAuthored(ready, { id: proposal.id, title: proposal.draft.title, revision: proposal.revision, baseRevision: proposal.draft.destination_revision })
        : planned && edit && writable && layer === undefined
          ? journeyAuthored(ready)
          : undefined,
    [ready, planned, edit, writable, layer, editingLayer, proposal],
  );
  return { editingLayer, authored };
}

function ReadyFrame({ ready, screen, selected, edge }: { ready: Ready } & Omit<FrameProps, "id">) {
  const { search } = useLocation();
  const addresses = useNodeAddresses();
  const navigate = useNavigate();
  const journey = ready.journey.header.id;
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const view = useMemo(() => graphViewFrom(params), [params]);
  const [walkCard, setWalkCard] = useState<string | undefined>(undefined);
  const viewState = useViewStateValue(view.state);
  const { onState } = viewState;
  const steps = useMemo(() => stepsFor(ready.journey.graph.nodes ?? []), [ready]);
  const layer = useLayer();
  // Under a proposal's review the inspector is the proposal's rail: nothing is selected in several there.
  const reviewing = useReviewing() !== undefined;
  // The structure is edited only where the page offers writes to the journey.
  const writable = useWritable(ready);
  const target = useJourneyTarget();
  const planned = screen === "graph";
  const { editingLayer, authored } = useJourneyAuthored(ready, planned, view.edit, writable, layer);
  const drawing = useEdgeDrawing(authored);
  // The set is the frame's, so it survives a switch between the graph and the list; each opens a node on its own screen.
  const selection = useSelection(selected, (node) => void navigate(node === undefined ? addresses.close() : addresses.open(node)));
  const inserting = useInserting(`journey:${journey}`);
  // The line's card is the inspector's only when nothing else is: no node, no stepper.
  const line = selected === undefined && inserting.at === undefined && selection.members.length < 2 ? edge : undefined;
  const [sheetOpen, setSheetOpen] = useState(false);
  // Escape closes the line's card, as it closes a route's (under a proposal's layer it returns to the proposal's body).
  useEscapeTo(line === undefined ? undefined : addresses.close());
  useJourneyKeys({ screen, selected: reviewing ? undefined : selected, sheetOpen, setSheetOpen, state: view.state, steps, onState });
  const bindings = useMemo(() => keyBindingsFor(JOURNEY_OFFERS, { screen, unavailable: unavailableScreens(target), acts: writable }), [screen, target, writable]);
  usePageKeys(bindings, setSheetOpen);
  const node = authored === undefined || selected === undefined ? undefined : authored.tree.byKey.get(selected);
  const structure = authored === undefined || node === undefined ? undefined : <AuthoringPanel authored={authored} node={node} onRemoved={() => void navigate(addresses.close())} />;
  // The graph is a gesture surface that fills the workspace under the head; the rest scroll.
  const fills = planned || inserting.preview !== undefined;
  const page = usePage();
  const card = !(reviewing || selected !== undefined || edge !== undefined || page?.name === "journeyPeople" || page?.name === "journeyPerson" || screen === "summary" || screen === "walk");
  return (
    <ViewStateContext value={viewState}>
    <ConnectContext value={authored === undefined ? undefined : drawing}>
      <InsertEntryContext value={inserting.start}>
      <LineSlotHost>
      <div className="ws-fill journey-frame" data-testid="journey-frame" data-screen={screen} data-layer={layer?.mode}>
        <div className="ws-head stack journey-head">
          <JourneyHeader ready={ready} view={authored === undefined ? { ...view, edit: false } : view} screen={screen} selected={selected} />
          {editingLayer === undefined ? <Band /> : null}
          {authored === undefined ? null : (
            <EditBand
              authored={authored}
              view={view}
              drawing={drawing}
              header={<HeaderEditor ready={ready} authored={authored} />}
              publish={editingLayer === undefined ? undefined : <ApplyButton layer={editingLayer} />}
              onAdded={(added) => { void navigate(graphPath(ready.journey.header.id, view, { node: added.key, proposal: authored.proposal?.id }, search)); }}
            />
          )}
        </div>
        <div className={fills ? "ws-canvas journey-body" : "journey-body journey-scroll stack"}>
          <Workspace ready={ready} view={view} screen={screen} selected={selected} edge={line} authored={authored} drawing={drawing} selection={selection} preview={inserting.preview} onCard={setWalkCard} />
        </div>
        {sheetOpen ? <KeySheet bindings={bindings} onClose={() => { setSheetOpen(false); }} /> : null}
      </div>
      {/* After the head: a node opened from the assistant brings its detail forward last. */}
      <InspectorSlot ready={ready} screen={screen} selected={selected} edge={edge} structure={structure} card={card} inserting={inserting} selection={selection} authored={authored} walkCard={walkCard} />
      </LineSlotHost>
      </InsertEntryContext>
    </ConnectContext>
    </ViewStateContext>
  );
}

/**
 * C14: a journey with nothing to draw: the band and the rail, no frame. A proposal under review that
 * creates the journey and breaks a rule leads with what is wrong; one that is over and never made
 * the journey (discarded) shows its band and its closed card.
 */
function NothingToDraw({ selected }: { selected: string | undefined }) {
  const layer = useLayer();
  return (
    <>
      <div className="ws-fill journey-frame" data-testid="journey-frame" data-layer={layer?.mode}>
        <div className="ws-head stack journey-head">
          <ProposalHeading />
          <Band />
        </div>
        <div className="journey-body journey-scroll stack">
          {layer?.mode === "reviewing" ? <p className="callout" data-testid="nothing-to-draw">Nothing to draw until the proposal no longer breaks a rule: see the rail.</p> : null}
        </div>
      </div>
      <Rail selected={selected} />
    </>
  );
}

/** A journey's page, and its open proposals in the inspector's Proposals tab (C14), also while it is read or before a proposal creates it. */
export function JourneyFrame({ id, screen, selected, edge, proposal }: FrameProps) {
  // An address that is not a journey id names nothing to read or to watch: no part of the page asks for it.
  const shaped = useIsJourneyId(id);
  if (shaped !== true) {
    return shaped === false ? <JourneyMissing /> : null;
  }
  return (
    <>
      {proposal === undefined ? (
        <JourneyGate id={id}>{(ready) => <ReadyFrame ready={ready} screen={screen} selected={selected} edge={edge} />}</JourneyGate>
      ) : (
        <JourneyLayerHost id={id} proposal={proposal} selected={selected}>
          {(ready) => (ready === undefined ? <NothingToDraw selected={selected} /> : <ReadyFrame ready={ready} screen={screen} selected={selected} edge={edge} />)}
        </JourneyLayerHost>
      )}
      <DestinationProposals destination={{ journey: id }} />
    </>
  );
}
