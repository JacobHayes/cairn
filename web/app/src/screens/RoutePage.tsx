// A route's page: one page per route, the same shape as a journey's. The header names the route
// and the version its views show (picked in the header: routes/VersionSelect.tsx), with the View
// picker, the primary (Edit) and the `⋯`. The views are the Graph, the List and the Timeline (the
// View picker), which share the journey's view state and controls: a route offers Depth (with
// Fade), the Filter's Show conditional and the search, and has no state, owner or relevance to
// filter by (journeys/view.ts, ROUTE_OFFERS). The inspector holds the version's card while no node
// is open and the open node once one is. There are two frames: a published version (VersionFrame),
// read only until Edit is pressed on the latest, and a proposal's layer (LayerFrame), reviewed or,
// with edit mode on, edited. Edit mode shows the edit band under the header and draws the
// graph's edges and cards as forms; the first edit starts a proposal and the page moves to it, and
// the proposal publishes the next version when it is applied. The address says which
// (routes/address.ts) and the page follows the route live (H6). The shown graph is derived once
// (route-reads.ts) and every view draws from that derivation.
import type { RouteSchedule } from "@cairn/wasm";
import "./screens.css";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import { listSettingsFrom } from "../acting/address.ts";
import { ListBody } from "../acting/ListScreen.tsx";
import { required } from "../address.ts";
import { AuthoringPanel } from "../authoring/AuthoringPanel.tsx";
import { ConnectContext, useEdgeDrawing } from "../authoring/connect.tsx";
import { EditBand } from "../authoring/EditBand.tsx";
import { routeAuthored, type Authored } from "../authoring/target.ts";
import { NodePanel } from "../detail/NodeDetail.tsx";
import { RouteCanvas } from "../canvas/RouteCanvas.tsx";
import { stepsFor } from "../canvas/ladder.ts";
import { graphViewFrom } from "../canvas/settings.ts";
import type { Route } from "../data/host.ts";
import { valueOf, type ReadView } from "../data/keyed-read.ts";
import { useDeployment, useKeyedRead, useSession, useToday } from "../data/react.ts";
import { RouteHeaderEditor } from "../journeys/HeaderEditor.tsx";
import { useNodeAddresses, type Screen } from "../journeys/address.ts";
import { ROUTE_OFFERS, useViewState, ViewStateContext, viewStateFrom, withViewState } from "../journeys/view.ts";
import { ApplyButton, Band, ProposalHeading } from "../proposals/Band.tsx";
import { DestinationProposals } from "../proposals/DestinationProposals.tsx";
import { RouteLayerHost } from "../proposals/Hosts.tsx";
import { useLayer } from "../proposals/layer.ts";
import { LineSlotHost } from "../proposals/lineSlot.tsx";
import { Rail } from "../proposals/Rail.tsx";
import { DeletingRoute } from "../routes/DeleteRoute.tsx";
import { latestVersion } from "../routes/model.ts";
import { importedAddress, useImportFlow, useOnImported, type ImportFlow } from "../routes/ImportFile.tsx";
import { ROUTES_INDEX_PATH, routePath, routeSwitched, versionIn } from "../routes/address.ts";
import { useRouteEdit, useRouteScreen } from "../routes/edit.ts";
import { RouteHeader } from "../routes/RouteHeader.tsx";
import { useRouteRead, VersionCard } from "../routes/RouteCard.tsx";
import { RouteStages } from "../routes/RouteStages.tsx";
import { Inspector, useFrameActions, usePageKeys } from "../shell/frame.tsx";
import { useEscapeTo } from "../shell/useEscapeTo.ts";
import { RouteTimeline } from "../timeline/RouteTimeline.tsx";
import { Failed } from "../ui/Failed.tsx";
import { KeySheet } from "./KeySheet.tsx";
import { keyBindingsFor, useViewKeys } from "./keys.ts";
import { nodesOf, ROUTE_GRAPH, routeGraphKey, routeReady, type Derived, type Shown } from "./route-reads.ts";
import { useRouteDerived, useRouteSchedule } from "./route-views.ts";
import { useViewStateValue } from "./useViewStateValue.ts";
import { useScreenWrite, type ScreenWrite } from "./write.ts";

/** The body under the head: the view the address names, over the shown graph as derived. */
function RouteBody({ derived, schedule, screen, selected, edge, onPick }: { derived: ReadView<Derived<Shown>>; schedule: ReadView<RouteSchedule>; screen: Screen; selected: string | undefined; edge: string | undefined; onPick: ((key: string) => boolean) | undefined }) {
  const addresses = useNodeAddresses();
  const navigate = useNavigate();
  const frame = useFrameActions();
  const { state, picks } = useViewState();
  const { search } = useLocation();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const view = graphViewFrom(params, ROUTE_OFFERS);
  const shown = valueOf(derived);
  const ready = useMemo(() => (shown === undefined ? undefined : routeReady(shown)), [shown]);
  if (shown === undefined || ready === undefined) {
    return derived.status === "failed" ? <p className="callout callout-bad"><Failed what="The route" error={derived.error} /></p> : <p className="muted small">Reading the route...</p>;
  }
  // A node opens beside the view (its form in edit mode, a read-only panel otherwise), or ends an edge being drawn; opening the node already open brings a hidden inspector back.
  const onOpen = (key: string) => {
    if (onPick?.(key) !== true) {
      frame?.show("inspector");
      void navigate(addresses.open(key));
    }
  };
  switch (screen) {
    case "list":
      return <ListBody view={ready} live={false} state={state} picks={picks} list={listSettingsFrom(params, false)} selected={selected} onPick={onPick} />;
    case "timeline":
      return <RouteTimeline shown={shown} schedule={schedule} state={state} picks={picks} selected={selected} onOpen={onOpen} />;
    default:
      return <RouteCanvas shown={shown} view={view} selected={selected} edge={edge} onPick={onPick} />;
  }
}

/** The one frame of a route's page: the head, the view's body and the inspector. */
function Workspace({ head, body, inspector, fills, layer }: { head: ReactNode; body: ReactNode; inspector: ReactNode; fills: boolean; layer?: { mode: string | undefined } }) {
  const { screen } = useScreen();
  return (
    <>
      <div className="ws-fill journey-frame route-frame" data-testid="route-frame" data-screen={screen} data-layer={layer?.mode}>
        <div className="ws-head stack journey-head">{head}</div>
        <div className={fills ? "ws-canvas journey-body" : "journey-body journey-scroll stack"}>{body}</div>
      </div>
      {inspector}
    </>
  );
}

/** The view the address names. */
function useScreen() {
  return { screen: useRouteScreen() };
}

/** The edit band of a route being edited: the palette, the name and description, and Done. */
function RouteEditBand({ authored, drawing, publish, onAdded }: { authored: Authored; drawing: ReturnType<typeof useEdgeDrawing>; publish?: ReactNode; onAdded: (node: { key: string }) => void }) {
  const view = graphViewFrom(new URLSearchParams(useLocation().search));
  return <EditBand authored={authored} view={view} drawing={drawing} header={<RouteHeaderEditor authored={authored} />} publish={publish} onAdded={onAdded} />;
}

interface FrameProps {
  shown: Shown;
  derived: ReadView<Derived<Shown>>;
  /** The derived graph's schedule, read once for the timeline and the card's Stages. */
  schedule: ReadView<RouteSchedule>;
  selected: string | undefined;
  /** The line whose card is open, `<from>~<to>`, when no node is; the canvas draws it in the inspector. */
  edge: string | undefined;
  write: ScreenWrite;
  imports: ImportFlow;
}

/** A published version: read only, with its card in the inspector, or the open node's read-only panel. On the latest, edit mode draws the forms and the first edit starts a proposal. */
function VersionFrame({ shown, derived, schedule, selected, edge, write, imports }: FrameProps) {
  const { screen } = useScreen();
  const navigate = useNavigate();
  const id = shown.route.header.id;
  const read = useRouteRead(id);
  const deployment = useDeployment();
  const today = useToday();
  const version = shown.of;
  const editing = useRouteEdit(id, version === latestVersion(shown.route), selected).on;
  const authored = useMemo(() => (editing && deployment !== undefined ? routeAuthored(shown.route, shown.graph, version, deployment, today, undefined) : undefined), [editing, shown, version, deployment, today]);
  const drawing = useEdgeDrawing(authored);
  const fills = screen === "graph";
  // The same address the canvas's background goes to: a bare address stays bare, a named version stays named.
  const close = useNodeAddresses().close();
  useEscapeTo(selected === undefined && edge === undefined ? undefined : close);
  const held = valueOf(derived);
  const ready = useMemo(() => (held === undefined ? undefined : routeReady(held)), [held]);
  const authoredNode = authored === undefined || selected === undefined ? undefined : authored.tree.byKey.get(selected);
  const structure = authored === undefined || authoredNode === undefined ? undefined : <AuthoringPanel authored={authored} node={authoredNode} onRemoved={() => void navigate(close)} />;
  const card = read === undefined ? null : <VersionCard read={read} version={version} stages={<RouteStages shown={held} schedule={schedule} />} />;
  const head = (
    <>
      <RouteHeader route={shown.route} of={version} screen={screen} node={selected} write={write} imports={imports} />
      {authored === undefined ? null : <RouteEditBand authored={authored} drawing={drawing} onAdded={() => undefined} />}
    </>
  );
  const body = <RouteBody derived={derived} schedule={schedule} screen={screen} selected={selected} edge={edge} onPick={authored === undefined ? undefined : drawing.pick} />;
  const inspector =
    selected !== undefined ? (
      <Inspector focus={`${id}:${selected}`}>
        {ready === undefined ? (
          <p className="muted small">Reading the route...</p>
        ) : (
          <NodePanel key={`${id}:${selected}`} view={ready} nodeKey={selected} live={false} extra={structure} />
        )}
      </Inspector>
    ) : edge === undefined && card !== null ? (
      <Inspector focus={`${id}:v${String(version)}`} reveal={false}>
        {card}
      </Inspector>
    ) : null;
  return (
    <ConnectContext value={authored === undefined ? undefined : drawing}>
      <Workspace head={head} body={body} fills={fills} inspector={inspector} />
    </ConnectContext>
  );
}

/** C14: the route with a proposal's layer on: the header, the band, the views over the graph after, and the rail in the inspector. With edit mode on, the edit band below the proposal band edits the proposal itself. */
function LayerFrame({ shown, derived, route, selected, edge, imports, write }: { shown: Shown; derived: ReadView<Derived<Shown>>; route: Route; selected: string | undefined; edge: string | undefined; imports: ImportFlow; write: ScreenWrite }) {
  const layer = useLayer();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { screen } = useScreen();
  const deployment = useDeployment();
  const today = useToday();
  const id = route.header.id;
  const proposal = layer?.review?.proposal;
  const editing = useRouteEdit(id, false, selected).on && proposal !== undefined;
  const authored = useMemo(
    () =>
      editing && deployment !== undefined
        ? { ...routeAuthored(route, shown.graph, shown.of, deployment, today, { id: proposal.id, title: proposal.draft.title, revision: proposal.revision }), revision: proposal.draft.destination_revision }
        : undefined,
    [editing, proposal, deployment, route, shown, today],
  );
  const drawing = useEdgeDrawing(authored);
  const head = (
    <>
      <RouteHeader route={route} of={shown.of} screen={screen} node={selected} write={write} imports={imports} />
      {authored === undefined || layer === undefined ? <Band /> : null}
      {authored === undefined || layer === undefined ? null : <RouteEditBand authored={authored} drawing={drawing} publish={<ApplyButton layer={layer} />} onAdded={(node) => void navigate(routePath(id, { screen, node: node.key, proposal: authored.proposal?.id }, search))} />}
    </>
  );
  useEscapeTo(selected === undefined && edge === undefined ? undefined : routePath(id, { screen, proposal: layer?.id }, search));
  const fills = screen === "graph";
  const held = valueOf(derived);
  const ready = useMemo(() => (held === undefined ? undefined : routeReady(held)), [held]);
  const schedule = useRouteSchedule(held);
  const body = <RouteBody derived={derived} schedule={schedule} screen={screen} selected={selected} edge={selected === undefined ? edge : undefined} onPick={authored === undefined ? undefined : drawing.pick} />;
  const close = useNodeAddresses().close();
  const authoredNode = authored === undefined || selected === undefined ? undefined : authored.tree.byKey.get(selected);
  const structure = authored === undefined || authoredNode === undefined ? undefined : <AuthoringPanel authored={authored} node={authoredNode} onRemoved={() => void navigate(close)} />;
  return (
    <ConnectContext value={authored === undefined ? undefined : drawing}>
      <Workspace
        head={head}
        body={body}
        fills={fills}
        layer={{ mode: layer?.mode }}
        // A proposal that is over leaves the node's ordinary inspector: the rail's closed card is for no node.
        inspector={
          (layer?.mode !== "reviewing" || authored !== undefined) && selected !== undefined ? (
            <Inspector focus={`${id}:${selected}`}>
              {ready === undefined ? (
                <p className="muted small">Reading the route...</p>
              ) : (
                <NodePanel key={`${id}:${selected}`} view={ready} nodeKey={selected} live={false} extra={structure} />
              )}
            </Inspector>
          ) : null
        }
      />
    </ConnectContext>
  );
}

/** The page with the layer on: its host reads the proposal and the route, and gives the views the graph after. */
function LayerPage({ id, proposal, selected, edge, write, imports }: { id: string; proposal: string; selected: string | undefined; edge: string | undefined; write: ScreenWrite; imports: ImportFlow }) {
  const { search } = useLocation();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const viewState = useMemo(() => viewStateFrom(params, ROUTE_OFFERS), [params]);
  const value = useViewStateValue(viewState);
  return (
    <RouteLayerHost id={id} proposal={proposal} selected={selected}>
      {(shown, route) => (
        <ViewStateContext value={value}>
          <LayerViewKeys id={id} proposal={proposal} shown={shown} state={viewState} onState={value.onState} selected={selected} />
          <LayerBody id={id} shown={shown} route={route} selected={selected} edge={edge} write={write} imports={imports} />
        </ViewStateContext>
      )}
    </RouteLayerHost>
  );
}

/** The keys under a proposal's layer: the view's, and Edit while the layer offers it; the sheet that lists them. */
function LayerViewKeys({ id, proposal, shown, state, onState, selected }: { id: string; proposal: string; shown: Shown | undefined; state: ReturnType<typeof viewStateFrom>; onState: ReturnType<typeof useViewStateValue>["onState"]; selected: string | undefined }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const screen = useRouteScreen();
  const [sheetOpen, setSheetOpen] = useState(false);
  const steps = useMemo(() => (shown === undefined ? [] : stepsFor(nodesOf(shown))), [shown?.graph]);
  const edit = useRouteEdit(id, false, selected);
  const offered = edit.offered && shown !== undefined;
  const bindings = useMemo(() => keyBindingsFor(ROUTE_OFFERS, { screen, acts: false, edits: offered }), [screen, offered]);
  usePageKeys(bindings, setSheetOpen);
  useViewKeys({
    screen,
    selected: undefined,
    sheetOpen,
    setSheetOpen,
    state,
    steps,
    onState,
    offers: ROUTE_OFFERS,
    unavailable: {},
    viewAddress: (to) => routeSwitched(id, search, to, undefined, proposal),
    onEdit: offered ? () => void navigate(edit.to) : undefined,
  });
  return sheetOpen ? <KeySheet bindings={bindings} onClose={() => { setSheetOpen(false); }} /> : null;
}

/** What the layer's page draws under the host: the frame and the rail, or the band alone when there is nothing to draw. */
function LayerBody({ id, shown, route, selected, edge, write, imports }: { id: string; shown: Shown | undefined; route: Route | undefined; selected: string | undefined; edge: string | undefined; write: ScreenWrite; imports: ImportFlow }) {
  const layer = useLayer();
  const editing = useRouteEdit(id, false, selected).on;
  const derived = useRouteDerived(shown);
  const held = valueOf(derived);
  const ready = useMemo(() => (held === undefined ? undefined : routeReady(held)), [held]);
  if (shown === undefined || route === undefined) {
    return (
      <>
        <div className="ws-fill journey-frame route-frame" data-testid="route-frame" data-screen="layer" data-layer={layer?.mode}>
          <div className="ws-head stack journey-head">
            <ProposalHeading />
            <Band />
          </div>
          <div className="journey-body journey-scroll stack">
            {layer?.mode === "reviewing" ? <p className="callout" data-testid="nothing-to-draw">Nothing to draw until the proposal no longer breaks a rule: see the rail.</p> : null}
          </div>
        </div>
        {layer?.review === undefined ? null : <Rail selected={selected} view={ready} />}
      </>
    );
  }
  // While editing, a node's form takes the inspector; the rail comes back when no node is open.
  const rail = layer?.review === undefined || (layer.mode !== "reviewing" && (selected !== undefined || edge !== undefined)) || (editing && selected !== undefined);
  return (
    <LineSlotHost>
      <LayerFrame shown={shown} derived={derived} route={route} selected={selected} edge={edge} write={write} imports={imports} />
      {rail ? null : <Rail selected={selected} edge={edge} view={ready} />}
    </LineSlotHost>
  );
}

/** What the page is once the route is read: its frame, the keys and the view state every view shares. */
function Loaded({ shown, selected, edge, write, imports }: { shown: Shown; selected: string | undefined; edge: string | undefined; write: ScreenWrite; imports: ImportFlow }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const id = shown.route.header.id;
  const { screen } = useScreen();
  const viewState = useMemo(() => viewStateFrom(params, ROUTE_OFFERS), [params]);
  const value = useViewStateValue(viewState);
  const [sheetOpen, setSheetOpen] = useState(false);
  const steps = useMemo(() => stepsFor(nodesOf(shown)), [shown.graph]);
  // The shown graph is derived once, and every view draws from that derivation with the graph it was derived from.
  const derived = useRouteDerived(shown);
  const schedule = useRouteSchedule(valueOf(derived));
  // What a route does not offer (Only mine, an owner, flags, Frontier, not relevant) is not kept.
  const clean = withViewState(search, viewState);
  const dirty = new URLSearchParams(clean).toString() !== params.toString();
  useEffect(() => {
    if (dirty) {
      void navigate(`${pathname}${clean}`, { replace: true });
    }
  }, [dirty, navigate, clean, pathname]);
  const latest = shown.of === latestVersion(shown.route);
  const edit = useRouteEdit(id, latest, selected);
  useViewKeys({
    screen,
    selected,
    sheetOpen,
    setSheetOpen,
    state: viewState,
    steps,
    onState: value.onState,
    offers: ROUTE_OFFERS,
    unavailable: {},
    viewAddress: (to) => routeSwitched(id, search, to, selected),
    onEdit: edit.offered ? () => void navigate(edit.to) : undefined,
  });
  const frame = { selected, edge, derived, schedule, write, imports };
  const bindings = useMemo(() => keyBindingsFor(ROUTE_OFFERS, { screen, acts: false, edits: edit.offered }), [screen, edit.offered]);
  usePageKeys(bindings, setSheetOpen);
  return (
    <ViewStateContext value={value}>
      <VersionFrame {...frame} shown={shown} />
      {sheetOpen ? <KeySheet bindings={bindings} onClose={() => { setSheetOpen(false); }} /> : null}
    </ViewStateContext>
  );
}

/** A route's page, and its open proposals in the inspector's Proposals tab (C14). */
export function RoutePage() {
  return <RouteContent key={required(useParams(), "route")} />;
}

/** One route's page: it owns the import workflow, which outlives the frame a navigation swaps. */
function RouteContent() {
  const at = useParams();
  const id = required(at, "route");
  const proposal = at["proposal"];
  const { search } = useLocation();
  const version = versionIn(new URLSearchParams(search));
  const { host } = useSession();
  const read = useKeyedRead(ROUTE_GRAPH, routeGraphKey(host, id, version)).view;
  const found = valueOf(read);
  const write = useScreenWrite(`route:${id}`);
  const navigate = useNavigate();
  const imports = useImportFlow(`import:route:${id}`);
  const [asking, ask] = useState(false);
  const deleting = useMemo(() => ({ asking, ask }), [asking]);
  // The file names its route, and an import is a proposal: its review is where the result is.
  useOnImported(
    imports,
    useCallback(
      (file, answer) => {
        void navigate(importedAddress(file, answer));
      },
      [navigate],
    ),
  );
  let body: ReactNode;
  if (proposal !== undefined) {
    body = <LayerPage id={id} proposal={proposal} selected={at.key} edge={at.edge} write={write} imports={imports} />;
  } else if (found === undefined) {
    if (read.status === "gone") {
      body = <p className="callout">This route does not exist. <Link to={ROUTES_INDEX_PATH}>All routes</Link></p>;
    } else {
      body = read.status === "failed" ? <p className="callout callout-bad"><Failed what="The route" error={read.error} /></p> : <p className="muted small">Reading the route...</p>;
    }
  } else {
    body = <Loaded shown={found} selected={at.key} edge={at.edge} write={write} imports={imports} />;
  }
  return (
    <DeletingRoute value={deleting}>
      {body}
      <DestinationProposals destination={{ route: id }} />
    </DeletingRoute>
  );
}
