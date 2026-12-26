// A form that holds input not yet sent (a node's fields, the add-node palette, a resource, a role,
// a kind, the name and description) is a draft this tab keeps (data/drafts.ts). Applying a route's
// proposal would leave it out, so the proposal's Apply waits for each to be saved or discarded.
import { useDraftHolding, useDraftKeysHolding, writeDraft } from "../data/drafts.ts";
import type { Kept as NodeKept } from "./NodeForm.tsx";
import { unsent, type Editing } from "./editing.ts";
import type { ResourceForm } from "./ResourceEditor.tsx";
import type { Slot } from "./RolesAndKindsPanel.tsx";
import { ADD_MENU, ROLES_MENU } from "./StructureTools.tsx";
import { domainOf, type Authored } from "./target.ts";

/** What is typed in the add-node palette. */
interface PaletteDraft {
  title: string;
}

/** An unfinished form of a route proposal's editor: what it is, and where to find it again. */
export interface UnsavedForm {
  /** What holds the input: a node's fields, a node's resource, a role, a kind, the node being added, the name and description. */
  what: "node" | "resource" | "role" | "kind" | "added" | "header";
  /** The node whose panel holds it; none for a form in a popover or the band. */
  node?: string;
  /** The button of the popover holding it. */
  menu?: string;
  /** The selector of the field that takes the focus. */
  field: string;
}

/** The input a route proposal's editor keeps: the nodes with changed fields, the nodes with an unsaved resource, and whether a role, a kind, the palette and the name and description hold any. */
export interface Kept {
  nodes: readonly string[];
  resources: readonly string[];
  role: boolean;
  kind: boolean;
  palette: boolean;
  header: boolean;
}

/**
 * The unfinished forms of a route proposal's editor, in the order the words list them: a node's
 * changed fields, a resource, a role or kind not yet saved, the node being added, the name and
 * description being edited. A node's form counts only while the proposal's graph (`present`, when
 * known) still holds the node: one another editor removed has no form left to save or discard.
 */
export function unsavedForms(kept: Kept, present: ReadonlySet<string> | undefined): UnsavedForm[] {
  const held = (key: string) => present === undefined || present.has(key);
  return [
    ...kept.nodes.filter(held).map((key): UnsavedForm => ({ what: "node", node: key, field: `[data-testid="node-form"][data-node="${key}"] :is(input:not([type=hidden]), textarea)` })),
    ...kept.resources.filter(held).map((key): UnsavedForm => ({ what: "resource", node: key, field: `[data-testid="node-detail"][data-node="${key}"] [data-testid="resource-form"] input[aria-label="Resource title"]` })),
    ...(kept.role ? [{ what: "role" as const, menu: ROLES_MENU, field: '[data-testid="role-form"] input' }] : []),
    ...(kept.kind ? [{ what: "kind" as const, menu: ROLES_MENU, field: '[data-testid="kind-form"] input' }] : []),
    ...(kept.palette ? [{ what: "added" as const, menu: ADD_MENU, field: '[data-testid="add-node"] input[aria-label="New node title"]' }] : []),
    ...(kept.header ? [{ what: "header" as const, field: "#header-name" }] : []),
  ];
}

/** The unfinished forms of route proposal `proposal`'s editor (`unsavedForms`), over the nodes its graph holds (`present`, when known). Each is input the proposal does not hold. */
export function useUnsavedForms(proposal: string | undefined, present?: ReadonlySet<string>): UnsavedForm[] {
  const domain = `proposal:${proposal ?? ""}`;
  const nodes = useDraftKeysHolding<NodeKept>(`node-form:${domain}:`, () => true);
  const resources = useDraftKeysHolding<Editing<ResourceForm>>(`resource-form:${domain}:`, unsent);
  const role = useDraftHolding<Editing<Slot>>(`slot-form:${domain}:role`, unsent);
  const kind = useDraftHolding<Editing<Slot>>(`slot-form:${domain}:kind`, unsent);
  const palette = useDraftHolding<PaletteDraft>(`add-node:${domain}`, (draft) => draft.title.trim() !== "");
  const routeHeader = useDraftHolding<unknown>(`header:${domain}:route`, () => true);
  const journeyHeader = useDraftHolding<unknown>(`header:${domain}:journey`, () => true);
  if (proposal === undefined) {
    return [];
  }
  return unsavedForms({ nodes, resources, role, kind, palette, header: routeHeader || journeyHeader }, present);
}

/** A form as the held Publish names it: the node's title, a resource of it, a role, a kind, the node being added, the name and description. */
export function unsavedLabel(form: UnsavedForm, titleOf: (node: string) => string): string {
  switch (form.what) {
    case "node":
      return titleOf(form.node ?? "");
    case "resource":
      return `a resource of ${titleOf(form.node ?? "")}`;
    case "role":
      return "a role";
    case "kind":
      return "a participation kind";
    case "added":
      return "the node being added";
    case "header":
      return "the name and description";
  }
}

/** Forgets the input kept for nodes just removed (each node of the removed subtree: its fields, resource form, proposing choice and breakdown): their editors are gone, so nothing is left unsent and Apply is not held for it. */
export function forgetRemoved(authored: Authored, nodes: readonly { key: string }[]): void {
  const domain = domainOf(authored);
  for (const { key } of nodes) {
    for (const form of ["node-form", "resource-form", "propose", "breakdown"]) {
      writeDraft(`${form}:${domain}:${key}`, undefined);
    }
  }
}
