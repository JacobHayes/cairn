// A route's header, one line: its name, the version its views show (the version selector), a
// Retired chip, and on the right the View picker, the primary and the `⋯`. The primary is Edit on
// the latest version, or Continue editing when the viewer has an open proposal of their own that
// no agent drafted; an older version has none (its card says why). Deleting the route asks under
// the header.
import { use } from "react";
import { Link, useLocation } from "react-router";

import { AssistantDock } from "../assistant/AssistantPanel.tsx";
import type { Route } from "../data/host.ts";
import type { Schema } from "@cairn/client";
import type { Screen } from "../journeys/address.ts";
import { ROUTE_OFFERS } from "../journeys/view.ts";
import { OpenProposalsItem } from "../proposals/DestinationProposals.tsx";
import { useLayer } from "../proposals/layer.ts";
import { Menu } from "../screens/Menu.tsx";
import { RejectionView } from "../screens/RejectionView.tsx";
import { ROUTE_VIEW_TIP, ViewPicker } from "../screens/ViewPicker.tsx";
import { useWritable } from "../screens/writable.ts";
import { WriteStatus } from "../screens/WriteStatus.tsx";
import type { ScreenWrite } from "../screens/write.ts";
import { Tip } from "../ui/Tip.tsx";
import { routeSwitched } from "./address.ts";
import { DELETE_ROUTE_LABEL, DeleteRoute, DeletingRoute } from "./DeleteRoute.tsx";
import { useExport } from "./exporting.ts";
import { ImportControl, useOnImported, type ImportFlow } from "./ImportFile.tsx";
import { useRouteEdit, type RouteEdit } from "./edit.ts";
import { latestVersion, startsJourneys } from "./model.ts";
import { useRouteRead } from "./RouteCard.tsx";
import { RetiredBadge } from "./RetiredBadge.tsx";
import { VersionSelect } from "./VersionSelect.tsx";

export interface RouteHeaderProps {
  route: Route;
  /** The version the views show. */
  of: number;
  /** The view open, for the View picker. */
  screen: Screen;
  /** The node open, kept when the view changes. */
  node: string | undefined;
  write: ScreenWrite;
  /** The import workflow, owned above the frames so a frame that swaps does not end it. */
  imports: ImportFlow;
}

/** The import control in the `⋯`: the menu closes once the file has landed. */
function ImportItem({ flow, edit, close }: { flow: ImportFlow; edit: string; close: () => void }) {
  useOnImported(flow, close);
  return <ImportControl flow={flow} edit={edit} label="Import a file..." menu />;
}

/** The route's `⋯`: Edit, export this version, import a file, its proposals, retiring, and deleting the route once nothing uses it. */
function RouteMenu({ route, of, edit, imports, send, onDelete }: { route: Route; of: number; edit: RouteEdit; imports: ImportFlow; send: (mutation: Schema<"Mutation">) => void; onDelete: () => void }) {
  const id = route.header.id;
  const exporting = useExport(id);
  const writable = useWritable();
  const unused = useRouteRead(id)?.detail.in_use === false;
  const layer = useLayer();
  const published = route.versions ?? [];
  return (
    <Menu label="Route actions" testId="route-menu" className="route-menu" align="end" trigger={<span aria-hidden="true">⋯</span>}>
      {(close) => (
        <>
          {!edit.offered ? null : (
            <Link role="menuitem" className="menu-item" data-testid="menu-edit" to={edit.to} onClick={close}>
              {edit.label}
            </Link>
          )}
          {layer !== undefined || !published.includes(of) ? null : (
            <button type="button" role="menuitem" className="menu-item" data-testid="menu-export" onClick={() => { close(); void exporting(of); }}>
              Export this version
            </button>
          )}
          {!writable ? null : <ImportItem flow={imports} edit={`import:route:${id}`} close={close} />}
          <OpenProposalsItem destination={{ route: id }} close={close} />
          {!writable || layer !== undefined ? null : <hr />}
          {!writable ? null : (
            <button type="button" role="menuitem" className="menu-item" data-testid="menu-retire" onClick={() => { close(); send({ op: "set_route_retired", retired: startsJourneys(route.header) }); }}>
              {startsJourneys(route.header) ? "Retire the route" : "Bring it back"}
            </button>
          )}
          {!writable || !unused ? null : <hr />}
          {!writable || !unused ? null : (
            <button type="button" role="menuitem" className="menu-item" data-testid="menu-delete-route" onClick={() => { close(); onDelete(); }}>
              {DELETE_ROUTE_LABEL}
            </button>
          )}
        </>
      )}
    </Menu>
  );
}

export function RouteHeader({ route, of, screen, node, write, imports }: RouteHeaderProps) {
  const id = route.header.id;
  const { search } = useLocation();
  const deleting = use(DeletingRoute);
  // Under a proposal's layer the page offers no live write (screens/writable.ts), and the version is the one the proposal leaves.
  const layer = useLayer();
  const proposal = layer?.id;
  const edit = useRouteEdit(id, of === latestVersion(route), node);
  const send = (mutation: Schema<"Mutation">) => void write.run({ target: { route: id }, baseRevision: route.revision, mutations: [mutation] });
  // Under a proposal the band holds Edit and Done; the primary is the version's.
  const primary = layer !== undefined || !edit.offered || deleting.asking || edit.on ? null : (
    <Link className="button primary" to={edit.to} data-testid={edit.label === "Edit" ? "edit-route" : "continue-editing"}>
      {edit.label}
    </Link>
  );
  return (
    <section className="stack route-header" aria-label={route.header.name} data-testid="route-header">
      <div className="row">
        <Tip tip={route.header.name} kind="cut" tap>
          <h1 data-testid="route-name">{route.header.name}</h1>
        </Tip>
        {layer !== undefined ? null : <VersionSelect route={route} of={of} />}
        {route.header.retired === true ? <RetiredBadge /> : null}
        <span className="spacer" />
        <AssistantDock target={{ route: id }} />
        <ViewPicker screen={screen} screens={ROUTE_OFFERS.screens} to={(to) => routeSwitched(id, search, to, node, proposal)} tip={ROUTE_VIEW_TIP} />
        {primary}
        <RouteMenu route={route} of={of} edit={edit} imports={imports} send={send} onDelete={() => { deleting.ask(true); }} />
      </div>
      {write.rejection === undefined ? <WriteStatus view={write.status} /> : <RejectionView rejection={write.rejection} onDismiss={write.dismiss} />}
      {deleting.asking ? <DeleteRoute route={route} onCancel={() => { deleting.ask(false); }} /> : null}
    </section>
  );
}
