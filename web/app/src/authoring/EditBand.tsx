// Edit mode (B4, A12: a journey or a route may add, edit, move, and remove nodes, edges, roles,
// conditions, weights, and resources): one band under the header on both pages, kept in the
// address with what the canvas shows (`?edit=on`). It says where the edits land, holds the
// palette that adds a node to the container drilled into, the roles and participation kinds,
// the name and description, and Done, and shows the edge being drawn. On a journey the edits
// save as you go; on a route they collect in a proposal until it is published.
import "./authoring.css";

import type { ReactNode } from "react";
import { Link, useLocation, useParams } from "react-router";

import { graphPath, type GraphView } from "../canvas/settings.ts";
import { DrawingBanner, type EdgeDrawing } from "./connect.tsx";
import { StructureTools } from "./StructureTools.tsx";
import { editAddress } from "../routes/edit.ts";
import type { Authored } from "./target.ts";

/** Where `Done` goes: the page with edit mode off. */
function doneAddress(authored: Authored, view: GraphView, search: string, node: string | undefined): string {
  if ("journey" in authored.target) {
    return graphPath(authored.target.journey, { ...view, edit: false }, authored.proposal === undefined ? {} : { node, proposal: authored.proposal.id }, search);
  }
  // The same address the header's Done editing goes to: the node stays open.
  return editAddress(authored.target.route, search, false, node, authored.proposal?.id);
}

/** What the edits are, said for the page they land on. */
function Line({ authored }: { authored: Authored }) {
  if (authored.proposal !== undefined) {
    return (
      <span data-testid="edit-line">
        <strong>Editing</strong> &quot;{authored.proposal.title}&quot;. Changes save into the proposal.
      </span>
    );
  }
  if ("journey" in authored.target) {
    return (
      <span data-testid="edit-line">
        <strong>Editing</strong> this journey. Changes save as you go.
      </span>
    );
  }
  const name = authored.route?.header.name ?? authored.target.route;
  return (
    <span data-testid="edit-line">
      <strong>Editing</strong> {name}. Your changes collect in a proposal until you publish them.
    </span>
  );
}

/** Edit mode's band under the header: what the edits are, the palette and the roles, Done; then the name and description and the edge being drawn. */
export function EditBand({ authored, view, drawing, header, publish, onAdded }: { authored: Authored; view: GraphView; drawing: EdgeDrawing; header: ReactNode; publish?: ReactNode; onAdded: (node: { key: string }) => void }) {
  const { search } = useLocation();
  const node = useParams()["key"];
  return (
    <section className="stack author-bar" aria-label="Edit the structure" data-testid="authoring-bar">
      {/* Under a proposal this is the one band, so it is also the layer's band that the page and its checks look for. */}
      <div className="row" {...(publish === undefined ? {} : { "data-testid": "layer-band", "data-mode": "reviewing" })}>
        <Line authored={authored} />
        <div className="row author-actions">
          <StructureTools authored={authored} container={undefined} align="end" onAdded={(node) => { onAdded(node); }} />
          {publish}
          <Link to={doneAddress(authored, view, search, node)} className="button" data-testid="edit-done">
            Done
          </Link>
        </div>
      </div>
      {header}
      <DrawingBanner drawing={drawing} />
    </section>
  );
}
