// A route's page: one page per route, the same shape as a journey's. The header
// names the route and the version its views show (the draft, or a published version, picked in
// the header: routes/VersionSelect.tsx), with the View picker, the primary and the `⋯`. The
// views are the Graph, the List and the Timeline (the View picker), which share the journey's
// view state and controls: a route offers Depth (with Fade), the Filter's Show conditional and
// the search, and has no state, owner or relevance to filter by (journeys/view.ts, ROUTE_OFFERS).
// The inspector holds the route's card while no node is open (the draft card, or a version's
// card) and the open node once one is: a draft node's form, a version node's read-only panel.
// Selecting a node traces it on the canvas, as on a journey. A draft is authored by hand here
// (the palette above the views, edges drawn between cards); a version is read only. The
// address says which (routes/address.ts) and the page follows the route live (H6). The shown graph
// is derived once (route-reads.ts) and every view draws from that derivation. The assistant panel
// talks about the route's draft.
import type { RouteSchedule } from "@cairn/wasm";
import "./screens.css";

import { use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";

import { required } from "../address.ts";
import { ConnectContext, DrawingBanner, useEdgeDrawing } from "../authoring/connect.tsx";
import { RouteNodePanel } from "../authoring/RouteAuthoring.tsx";
import { focusForm, openMenu } from "../ui/reveal.ts";
import { useUnsavedForms, type UnsavedForm } from "../authoring/unsaved.ts";
import { blockedWords, DraftCard, ResultBand, RouteHeader, unsavedWords, useDraftViolations } from "../authoring/RouteDraft.tsx";
import { DeletingRoute } from "../routes/DeleteRoute.tsx";
import { StructureTools } from "../authoring/StructureTools.tsx";
import { routeAuthored, type Authored } from "../authoring/target.ts";
import { RouteCanvas } from "../canvas/RouteCanvas.tsx";
import { stepsFor } from "../canvas/ladder.ts";
import { graphViewFrom } from "../canvas/settings.ts";
import type { Route } from "../data/host.ts";
import { valueOf, type ReadView } from "../data/keyed-read.ts";
import type { Held } from "../canvas/hooks.ts";
import { useDeployment, useKeyedRead, useSession, useToday } from "../data/react.ts";
import { useNodeAddresses, type Screen } from "../journeys/address.ts";
import { ROUTE_OFFERS, useViewState, ViewStateContext, viewStateFrom } from "../journeys/view.ts";
import { Band, ProposalHeading } from "../proposals/Band.tsx";
import { DestinationProposals } from "../proposals/DestinationProposals.tsx";
import { RouteLayerHost } from "../proposals/Hosts.tsx";
import { useLayer } from "../proposals/layer.ts";
import { LineSlotHost } from "../proposals/lineSlot.tsx";
import { Rail } from "../proposals/Rail.tsx";
import { useImportFlow, useOnImported, type ImportFlow } from "../routes/ImportFile.tsx";
import { ROUTES_INDEX_PATH, routePath, routeScreenOf, routeSwitched, versionIn } from "../routes/address.ts";
import { openDraft } from "../routes/model.ts";
import { useRouteRead, VersionCard } from "../routes/RouteCard.tsx";
import { RouteStages } from "../routes/RouteStages.tsx";
import { Inspector, useFrameActions, useFrameState, usePageKeys } from "../shell/frame.tsx";
import { useEscapeTo } from "../shell/useEscapeTo.ts";
import { treeOf } from "../authoring/graph.ts";
import { RouteTimeline } from "../timeline/RouteTimeline.tsx";
import { Button } from "../ui/kit.tsx";
import { KeySheet } from "./KeySheet.tsx";
import { keyBindingsFor, useViewKeys } from "./keys.ts";
import { nodesOf, ROUTE_GRAPH, routeGraphKey, type Derived, type Shown } from "./route-reads.ts";
import { useRouteDerived, useRouteSchedule } from "./route-views.ts";
import { RouteList } from "./RouteList.tsx";
import { useViewStateValue } from "./useViewStateValue.ts";
import { withViewState } from "../journeys/view.ts";
import { useScreenWrite, type ScreenWrite } from "./write.ts";

import { Failed } from "../ui/Failed.tsx";
import { titleIn } from "../authoring/graph.ts";

/** What an import or a publish left, shown under the header until dismissed. */
interface Result {
  /** The route it is about, which is not always the page's (an import names its route). */
  route: string;
  words: string;
}

/** The body under the head: the view the address names, over the shown graph as derived. */
function RouteBody({ derived, schedule, screen, selected, edge, onPick }: { derived: ReadView<Derived<Shown>>; schedule: ReadView<RouteSchedule>; screen: Screen; selected: string | undefined; edge: string | undefined; onPick: ((key: string) => boolean) | undefined }) {
  const addresses = useNodeAddresses();
  const navigate = useNavigate();
  const frame = useFrameActions();
  const { state, picks } = useViewState();
  const view = graphViewFrom(new URLSearchParams(useLocation().search), ROUTE_OFFERS);
  const shown = valueOf(derived);
  if (shown === undefined) {
    return derived.status === "failed" ? <p className="callout callout-bad"><Failed what="The route" error={derived.error} /></p> : <p className="muted small">Reading the route...</p>;
  }
  // A node opens beside the view (a draft's form, a version's panel), or ends an edge being drawn; opening the node already open brings a hidden inspector back.
  const onOpen = (key: string) => {
    if (onPick?.(key) !== true) {
      frame?.show("inspector");
      void navigate(addresses.open(key));
    }
  };
  switch (screen) {
    case "list":
      return <RouteList shown={shown} state={state} picks={picks} selected={selected} onOpen={onOpen} />;
    case "timeline":
      return <RouteTimeline shown={shown} schedule={schedule} state={state} picks={picks} selected={selected} onOpen={onOpen} />;
    default:
      return <RouteCanvas shown={shown} view={view} selected={selected} edge={edge} onPick={onPick} />;
  }
}

/** What the header keeps under it: the result of an import or a publish, until dismissed. */
function ResultOf({ result, setResult }: { result: Result | undefined; setResult: (result: Result | undefined) => void }) {
  return result === undefined ? null : (
    <ResultBand
      words={result.words}
      onDismiss={() => {
        setResult(undefined);
      }}
    />
  );
}

/** The one frame of a route's page: the head, the view's body and the inspector. */
function Workspace({ head, body, inspector, fills }: { head: ReactNode; body: ReactNode; inspector: ReactNode; fills: boolean }) {
  const { screen } = useScreen();
  return (
    <>
      <div className="ws-fill journey-frame route-frame" data-testid="route-frame" data-screen={screen}>
        <div className="ws-head stack journey-head">{head}</div>
        <div className={fills ? "ws-canvas journey-body" : "journey-body journey-scroll stack"}>{body}</div>
      </div>
      {inspector}
    </>
  );
}

/** The view the address names: the Graph for a line, whatever `view=` says. */
function useScreen() {
  const { search } = useLocation();
  const edge = useParams()["edge"];
  return { screen: edge === undefined ? routeScreenOf(new URLSearchParams(search)) : "graph" as const };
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
  result: Result | undefined;
  setResult: (result: Result | undefined) => void;
  imports: ImportFlow;
}

/** What a draft's inspector holds: the draft card (where the inspector has a column) or the open node's form. */
function DraftInspector({ authored, held, selected, card, close }: { authored: Authored; held: Held | undefined; selected: string | undefined; card: ReactNode; close: string }) {
  const navigate = useNavigate();
  const id = "route" in authored.target ? authored.target.route : "";
  if (selected === undefined) {
    return card === undefined ? null : (
      <Inspector focus={`${id}:draft`} reveal={false}>
        {card}
      </Inspector>
    );
  }
  return (
    <Inspector focus={`${id}:${selected}`}>
      <RouteNodePanel tree={authored.tree} held={held} authored={authored} nodeKey={selected} close={close} onRemoved={() => void navigate(close)} />
    </Inspector>
  );
}

/** How the held Publish and the draft card point at an unfinished form: its popover opens, or its node's panel (on the inspector's tab), and its field takes the focus. */
function useShowUnsaved(unsaved: readonly UnsavedForm[], selected: string | undefined, here: (node: string | undefined) => string) {
  const navigate = useNavigate();
  const frame = useFrameActions();
  const showing = useFrameState()?.inspectorShowing ?? true;
  const show = (form: UnsavedForm) => {
    if (form.menu !== undefined) {
      openMenu(form.menu);
    } else if (form.node !== undefined) {
      // A sheet at its peek shows no pane: showing it brings it up before the field can take the focus.
      if (!showing) {
        frame?.show("inspector");
      }
      if (form.node !== selected) {
        void navigate(here(form.node));
      }
    }
    focusForm(form.field);
  };
  const first = unsaved[0];
  return { show, onBlocked: first === undefined ? undefined : () => { show(first); } };
}

/** A draft: the palette, the cards' forms, and the draft card in the inspector. */
function DraftFrame({ shown, derived, schedule, authored, selected, edge, write, result, setResult, imports }: FrameProps & { authored: Authored }) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const { screen } = useScreen();
  const id = shown.route.header.id;
  const drawing = useEdgeDrawing(authored);
  const violations = useDraftViolations(authored);
  const unsaved = useUnsavedForms(authored);
  const here = (node: string | undefined) => routePath(id, { screen, node }, search);
  const hrefOf = (key: string) => here(key);
  const titleOf = (key: string) => titleIn(authored.tree, key);
  const blocked = unsavedWords(unsaved.map((form) => form.label)) ?? blockedWords(violations);
  const { show, onBlocked } = useShowUnsaved(unsaved, selected, here);
  const target = { route: id };
  const publish = () =>
    void write.run({ target, baseRevision: shown.route.revision, mutations: [{ op: "publish_draft" }] }, () => {
      setResult({ route: id, words: "Published." });
      void navigate(here(undefined));
    });
  const discard = () => void write.run({ target, baseRevision: shown.route.revision, mutations: [{ op: "discard_draft" }] }, () => { void navigate(here(undefined)); });
  const card = <DraftCard route={id} violations={violations} hrefOf={hrefOf} write={write} blocked={blocked} unsaved={unsaved} onShow={show} titleOf={titleOf} onPublish={publish} onDiscard={discard} stages={<RouteStages shown={valueOf(derived)} schedule={schedule} />} />;
  const close = here(undefined);
  // The line's card is the inspector's only while no node is open.
  const line = selected === undefined ? edge : undefined;
  useEscapeTo(selected === undefined && line === undefined ? undefined : close);
  const fills = screen === "graph";
  const head = (
    <>
      <RouteHeader route={shown.route} of="draft" screen={screen} node={selected} write={write} blocked={blocked} onBlocked={onBlocked} onPublish={publish} imports={imports} />
      <ResultOf result={result} setResult={setResult} />
      <div className="row route-tools">
        <StructureTools authored={authored} container={undefined} onAdded={(node) => void navigate(here(node.key))} />
      </div>
      <DrawingBanner drawing={drawing} />
    </>
  );
  const body = <RouteBody derived={derived} schedule={schedule} screen={screen} selected={selected} edge={line} onPick={drawing.pick} />;
  return (
    <ConnectContext value={drawing}>
      <Workspace head={head} body={body} fills={fills} inspector={<DraftInspector authored={authored} held={valueOf(derived)} selected={selected} card={line === undefined ? card : undefined} close={close} />} />
    </ConnectContext>
  );
}

/** A published version: read only, with its card in the inspector, or the open node's read-only panel. */
function VersionFrame({ shown, derived, schedule, selected, edge, write, result, setResult, imports }: FrameProps) {
  const { screen } = useScreen();
  const id = shown.route.header.id;
  const read = useRouteRead(id);
  const tree = useMemo(() => treeOf(shown.graph), [shown.graph]);
  const version = shown.of === "draft" ? 0 : shown.of;
  const fills = screen === "graph";
  // The same address the canvas's background goes to: a bare address stays bare, a named version stays named.
  const close = useNodeAddresses().close();
  useEscapeTo(selected === undefined && edge === undefined ? undefined : close);
  const card = read === undefined ? null : <VersionCard read={read} version={version} stages={<RouteStages shown={valueOf(derived)} schedule={schedule} />} />;
  const head = (
    <>
      <RouteHeader route={shown.route} of={shown.of} screen={screen} node={selected} write={write} blocked={undefined} onPublish={undefined} imports={imports} />
      <ResultOf result={result} setResult={setResult} />
    </>
  );
  const body = <RouteBody derived={derived} schedule={schedule} screen={screen} selected={selected} edge={edge} onPick={undefined} />;
  const inspector =
    selected !== undefined ? (
      <Inspector focus={`${id}:${selected}`}>
        <RouteNodePanel tree={tree} held={valueOf(derived)} authored={undefined} nodeKey={selected} close={close} onRemoved={() => undefined} />
      </Inspector>
    ) : edge === undefined && card !== null ? (
      <Inspector focus={`${id}:v${String(version)}`} reveal={false}>
        {card}
      </Inspector>
    ) : null;
  return <Workspace head={head} body={body} fills={fills} inspector={inspector} />;
}

/** A route with no draft and no version (its first draft was discarded): the one thing to do is open a draft; the header keeps the route's other actions. */
function EmptyRoute({ route, write, imports }: { route: Route; write: ScreenWrite; imports: ImportFlow }) {
  const id = route.header.id;
  const navigate = useNavigate();
  const { asking } = use(DeletingRoute);
  return (
    <div className="ws-fill journey-frame route-frame" data-testid="route-frame" data-screen="empty">
      <div className="ws-head stack journey-head">
        <RouteHeader route={route} of={undefined} screen={undefined} node={undefined} write={write} blocked={undefined} onPublish={undefined} imports={imports} />
      </div>
      <div className="journey-body journey-scroll stack">
        <div className="callout stack" data-testid="route-empty">
          <p>
            <strong>{route.header.name}</strong> has no draft and no published version.
          </p>
          {asking ? null : (
            <span className="row">
              <Button primary disabled={write.disabled} onClick={() => void write.run({ target: { route: id }, baseRevision: route.revision, mutations: [openDraft()] }, () => { void navigate(routePath(id)); })}>
                Open a draft
              </Button>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** C14: the route with a proposal's layer on: the header, the band, the views over the graph after, and the rail in the inspector. No write, no edge drawn, no palette. */
function LayerFrame({ shown, route, selected, edge, imports, write }: { shown: Shown; route: Route; selected: string | undefined; edge: string | undefined; imports: ImportFlow; write: ScreenWrite }) {
  const layer = useLayer();
  const { search } = useLocation();
  const { screen } = useScreen();
  const id = route.header.id;
  const head = (
    <>
      <RouteHeader route={route} of={shown.of} screen={screen} node={selected} write={write} blocked={undefined} onPublish={undefined} imports={imports} />
      <Band />
    </>
  );
  useEscapeTo(selected === undefined && edge === undefined ? undefined : routePath(id, { screen, proposal: layer?.id }, search));
  const fills = screen === "graph";
  const derived = useRouteDerived(shown);
  const schedule = useRouteSchedule(valueOf(derived));
  const body = <RouteBody derived={derived} schedule={schedule} screen={screen} selected={selected} edge={selected === undefined ? edge : undefined} onPick={undefined} />;
  const tree = useMemo(() => treeOf(shown.graph), [shown.graph]);
  const close = useNodeAddresses().close();
  return (
    <>
      <div className="ws-fill journey-frame route-frame" data-testid="route-frame" data-screen={screen} data-layer={layer?.mode}>
        <div className="ws-head stack journey-head">{head}</div>
        <div className={fills ? "ws-canvas journey-body" : "journey-body journey-scroll stack"}>{body}</div>
      </div>
      {/* A proposal that is over leaves the node's ordinary inspector: the rail's closed card is for no node. */}
      {layer?.mode !== "reviewing" && selected !== undefined ? (
        <Inspector focus={`${id}:${selected}`}>
          <RouteNodePanel tree={tree} held={valueOf(derived)} authored={undefined} nodeKey={selected} close={close} onRemoved={() => undefined} />
        </Inspector>
      ) : null}
    </>
  );
}

/** The page with the layer on: its host reads the proposal and the route, and gives the views the graph after. */
function LayerPage({ id, proposal, selected, edge, write, imports }: { id: string; proposal: string; selected: string | undefined; edge: string | undefined; write: ScreenWrite; imports: ImportFlow }) {
  const { search } = useLocation();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const viewState = useMemo(() => viewStateFrom(params, ROUTE_OFFERS), [params]);
  const value = useViewStateValue(viewState);
  const [sheetOpen, setSheetOpen] = useState(false);
  const screen = routeScreenOf(params);
  const bindings = useMemo(() => keyBindingsFor(ROUTE_OFFERS, { screen, acts: false }), [screen]);
  usePageKeys(bindings, setSheetOpen);
  return (
    <RouteLayerHost id={id} proposal={proposal} selected={selected}>
      {(shown, route) => (
        <ViewStateContext value={value}>
          <LayerViewKeys id={id} proposal={proposal} shown={shown} screen={screen} state={viewState} onState={value.onState} sheetOpen={sheetOpen} setSheetOpen={setSheetOpen} />
          <LayerBody shown={shown} route={route} selected={selected} edge={edge} write={write} imports={imports} />
          {sheetOpen ? <KeySheet bindings={bindings} onClose={() => { setSheetOpen(false); }} /> : null}
        </ViewStateContext>
      )}
    </RouteLayerHost>
  );
}

function LayerViewKeys({ id, proposal, shown, screen, state, onState, sheetOpen, setSheetOpen }: { id: string; proposal: string; shown: Shown | undefined; screen: Screen; state: ReturnType<typeof viewStateFrom>; onState: ReturnType<typeof useViewStateValue>["onState"]; sheetOpen: boolean; setSheetOpen: (open: boolean) => void }) {
  const { search } = useLocation();
  const steps = useMemo(() => (shown === undefined ? [] : stepsFor(nodesOf(shown))), [shown?.graph]);
  useViewKeys({ screen, selected: undefined, sheetOpen, setSheetOpen, state, steps, onState, offers: ROUTE_OFFERS, unavailable: {}, viewAddress: (to) => routeSwitched(id, search, to, undefined, proposal) });
  return null;
}

/** What the layer's page draws under the host: the frame and the rail, or the band alone when there is nothing to draw. */
function LayerBody({ shown, route, selected, edge, write, imports }: { shown: Shown | undefined; route: Route | undefined; selected: string | undefined; edge: string | undefined; write: ScreenWrite; imports: ImportFlow }) {
  const layer = useLayer();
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
        {layer?.review === undefined ? null : <Rail selected={selected} />}
      </>
    );
  }
  return (
    <LineSlotHost>
      <LayerFrame shown={shown} route={route} selected={selected} edge={edge} write={write} imports={imports} />
      {layer?.review === undefined || (layer.mode !== "reviewing" && (selected !== undefined || edge !== undefined)) ? null : <Rail selected={selected} edge={edge} />}
    </LineSlotHost>
  );
}

/** What the page is once the route is read: its frame, the keys and the view state every view shares. */
function Loaded({ shown, selected, edge, write, imports, result, setResult }: { shown: Shown; selected: string | undefined; edge: string | undefined; write: ScreenWrite; imports: ImportFlow; result: Result | undefined; setResult: (result: Result | undefined) => void }) {
  const location = useLocation();
  const { pathname, search } = location;
  const navigate = useNavigate();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const id = shown.route.header.id;
  const { screen } = useScreen();
  const draft = shown.of === "draft";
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
  });
  const frame = { selected, edge, derived, schedule, write, result, setResult, imports };
  const bindings = useMemo(() => keyBindingsFor(ROUTE_OFFERS, { screen, acts: false }), [screen]);
  usePageKeys(bindings, setSheetOpen);
  const authored = useAuthored(shown);
  return (
    <ViewStateContext value={value}>
      {draft ? authored === undefined ? <p className="muted small">Reading the route...</p> : <DraftFrame {...frame} shown={shown} authored={authored} /> : <VersionFrame {...frame} shown={shown} />}
      {sheetOpen ? <KeySheet bindings={bindings} onClose={() => { setSheetOpen(false); }} /> : null}
    </ViewStateContext>
  );
}

/** The draft as the authoring surfaces edit it; none for a version. */
function useAuthored(shown: Shown): Authored | undefined {
  const deployment = useDeployment();
  const today = useToday();
  return useMemo(() => (shown.of !== "draft" || deployment === undefined ? undefined : routeAuthored(shown.route, deployment, today)), [shown, deployment, today]);
}

/** A route's page, and its open proposals in the inspector's Proposals tab (C14). */
export function RoutePage() {
  // Above the page's key, so a result about another route (an import that names it) is there when that route opens.
  const [result, setResult] = useState<Result | undefined>(undefined);
  return <RouteContent key={required(useParams(), "route")} result={result} setResult={setResult} />;
}

/** One route's page: it owns the import workflow and its result, which outlive the frame a discard or an import swaps. */
function RouteContent({ result: kept, setResult }: { result: Result | undefined; setResult: (result: Result | undefined) => void }) {
  const at = useParams();
  const id = required(at, "route");
  const proposal = at["proposal"];
  const { search } = useLocation();
  const version = versionIn(new URLSearchParams(search));
  const { host } = useSession();
  const read = useKeyedRead(ROUTE_GRAPH, routeGraphKey(host, id, version)).view;
  const found = valueOf(read);
  const write = useScreenWrite(`route-draft:${id}`);
  const navigate = useNavigate();
  const imports = useImportFlow(`import:draft:${id}`);
  const result = kept?.route === id ? kept : undefined;
  const [asking, ask] = useState(false);
  const deleting = useMemo(() => ({ asking, ask }), [asking]);
  const drafting = found !== undefined && "shown" in found && found.shown.of === "draft";
  // The file names its route: when that is not this one, or a version is shown, its draft is where the result belongs.
  useOnImported(
    imports,
    useCallback(
      (file) => {
        setResult({ route: file.route, words: `Imported ${file.name} into the draft of ${file.route}.` });
        if (file.route !== id || !drafting) {
          void navigate(routePath(file.route));
        }
      },
      [id, drafting, navigate, setResult],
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
  } else if ("empty" in found) {
    body = <EmptyRoute route={found.empty} write={write} imports={imports} />;
  } else {
    body = <Loaded shown={found.shown} selected={at.key} edge={at.edge} write={write} imports={imports} result={result} setResult={setResult} />;
  }
  return (
    <DeletingRoute value={deleting}>
      {body}
      <DestinationProposals destination={{ route: id }} />
    </DeletingRoute>
  );
}
