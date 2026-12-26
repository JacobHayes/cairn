// Authoring's write path: every edit is previewed with the wasm engine before it is sent
// (ARCHITECTURE, Web UI: Previews), so a rejection shows at the field without a round trip,
// then sent through the edit manager (H5's safe retry, D7's notice, nothing sent under version
// skew). The preview is the write's first phase: a refusal is a rejected write like the
// server's, kept in the manager and counted on the chip, and nothing is sent. A journey's patch
// is applied to the document the derive worker holds; a route's to the route as read, with its latest version. Committed
// state always comes from the host. The preview of what a form would send also runs as the
// author types, so its fields show what the engine would say before Save.
import type { Schema } from "@cairn/client";
import { HostFailure } from "@cairn/wasm";
import { useSelector } from "@xstate/react";
import { useNavigate } from "react-router";
import { proposalAddress, routePageAt } from "../address.ts";

import type { PatchCommand } from "../data/edit-command.ts";
import { moveDrafts } from "../data/drafts.ts";
import { startingProposalOf, unansweredOf } from "../data/edit-manager.ts";
import type { Deriver, Host } from "../data/host.ts";
import { loadPatchReads } from "../insert/read.ts";
import { beforeWork, DERIVE, previewPolicy, type ReadKey, type ReadPolicy, type ReadSource } from "../data/keyed-read.ts";
import { currentAddress } from "../data/session.ts";
import { useKeyedRead, useSession, useCaller, useWrite } from "../data/react.ts";
import type { WriteView } from "../data/write-machine.ts";
import type { ReceiptState } from "../ui/receipt.ts";
import { newProposalId, titled } from "../data/proposals.ts";
import { newPatchId, type Rejection } from "../data/writes.ts";
import type { Mutation } from "./graph.ts";
import { basisOf, domainOf, type Authored, type Basis } from "./target.ts";
import { placesOf, type Place } from "./violations.ts";

/** What the engine says of a patch before it is sent. */
export type Preview =
  | { outcome: "accepted"; consequences: Schema<"Consequences"> | undefined }
  | { outcome: "rejected"; rejection: Rejection }
  | { outcome: "unavailable"; message: string };

/** A patch and the form places its mutations came from, by position (A15). */
export interface Sent {
  mutations: Mutation[];
  places: (Place | undefined)[];
}

export interface AuthorWrite {
  /**
   * Previews `mutations` on the graph as held, then sends them drafted against `base` (what
   * their author saw when they started, H5; what is held by default) unless the preview
   * rejects them; true when they landed. With `propose` (a title) they are written to a new
   * proposal of the graph instead of applied, and the review opens once it is saved (I6).
   */
  run: (mutations: Mutation[], base?: Basis, propose?: string) => Promise<boolean>;
  pending: boolean;
  /** Version skew or a write in flight: no new write starts. */
  disabled: boolean;
  /** The last attempt's rejection (the preview's or the host's), until dismissed or a later attempt. */
  failed: { sent: Sent; rejection: Rejection } | undefined;
  /**
   * The last attempt got no answer (`failed`: it may or may not have been saved), was not sent
   * (`stopped`: the app was updated), or found what it names removed (`gone`), until a later attempt.
   */
  unanswered: "failed" | "stopped" | "gone" | undefined;
  /** What the write is doing when it is not rejected: still resending, not sent, or its subject gone. */
  status: WriteView | undefined;
  dismiss: () => void;
  /** What the last landed write leaves under the form, for a few seconds. */
  receipt: ReceiptState | undefined;
}

/** The proposal a route's first edit starts: none for a journey's graph, or when the edit is added to the proposal the page already holds. */
export function startingProposal(authored: Authored): { id: string; title: string } | undefined {
  return authored.proposal === undefined && "route" in authored.target ? { id: newProposalId(), title: `Edit ${authored.route?.header.name ?? authored.target.route}` } : undefined;
}

/** Whether a first edit of the route `authored` is being made by another control: the proposal it starts is the one every later edit adds to, so none starts until the page holds it. */
export function startedElsewhere(writes: Parameters<typeof startingProposalOf>[0], authored: Authored): boolean {
  return authored.proposal === undefined && "route" in authored.target && startingProposalOf(writes, authored.target.route);
}

/** Hands the input a person left unsent in a route's editor to the proposal its first edit started, so the proposal's editor shows it and its Publish waits for it. */
export function carryDrafts(target: Authored["target"], proposal: string): void {
  if ("route" in target) {
    moveDrafts(`route:${target.route}`, `proposal:${proposal}`);
  }
}

/** Where the page at the current address moves when `route`'s first edit has started `proposal`, or none when the person has left the route's page: its view and edit mode stay, on the node `added` (a node the edit added) or else the one open. */
export function startedFrom(target: Authored["target"], proposal: string, added: string | undefined): string | undefined {
  const here = currentAddress();
  if (here === undefined || !("route" in target)) {
    return undefined;
  }
  const [pathname = "", query = ""] = here.split("?");
  const open = routePageAt(pathname);
  if (open?.route !== target.route) {
    return undefined;
  }
  return startedAddress(target, proposal, added ?? open.node, query === "" ? "" : `?${query}`);
}

/** Where a route's first edit moves the page: its new proposal, keeping the view, the edit mode and `node`. */
export function startedAddress(target: Authored["target"], proposal: string, node: string | undefined, search: string): string {
  return `${proposalAddress(target, proposal, node)}${editSearch(search)}`;
}

/** The query a page keeps when its route's first edit moves it to the proposal: the view and the edit mode, never a version (a proposal reads the route as it stands). */
function editSearch(search: string): string {
  const kept = new URLSearchParams(search);
  kept.delete("version");
  kept.set("edit", "on");
  return `?${kept.toString()}`;
}

/** Who a preview is made as when the caller is not known yet. */
export const LOCAL_USER = "u_local";

/**
 * The patch `mutations` make of `authored`'s graph, drafted against `base` and named `id`. A
 * journey's patch names the deployment revision it saw (E6): the service holds the patch that
 * leaves an identity reference to it, so the page does not decide which writes do.
 */
export function authoredPatchOf(authored: Authored, mutations: Mutation[], base = authored.revision, id = newPatchId(), deployment = authored.deploymentRevision): Schema<"Patch"> {
  const patch: Schema<"Patch"> = { id, target: authored.target, base_revision: base, mutations };
  return "journey" in authored.target ? { ...patch, deployment_revision: deployment } : patch;
}

/** A local apply's failure as a preview: the engine's rejection, or why there is no preview. */
function failedPreview(thrown: unknown): Preview {
  if (thrown instanceof HostFailure && thrown.reason.error === "rejected") {
    return { outcome: "rejected", rejection: thrown.reason.rejection };
  }
  return { outcome: "unavailable", message: thrown instanceof Error ? thrown.message : String(thrown) };
}

/** What a preview is made from: the derive worker, optional host for transitive reads, the author, and what is previewed. */
interface PreviewArgs {
  deriver: Deriver;
  host?: Host | undefined;
  user: string;
  authored: Authored;
  mutations: Mutation[];
}

/** The preview of `mutations` against `authored`, applied locally by the derive worker. */
export async function previewOf({ deriver, host, user, authored, mutations }: PreviewArgs): Promise<Preview> {
  // A route's patch is applied to the route as read, at its revision: a proposal that creates the route is drafted against 0, and the route it leaves has the revision of its creation.
  // A journey proposal's patch is applied to the derived journey held under its slot, at its revision.
  const patch = authoredPatchOf(authored, mutations, authored.route?.revision ?? authored.previewRevision ?? authored.revision);
  const actor = { user };
  const at = new Date().toISOString();
  try {
    if ("journey" in authored.target) {
      const applied = await deriver.apply(authored.slot ?? authored.target.journey, { patch, at, actor });
      return { outcome: "accepted", consequences: applied.consequences };
    }
    const initialRoutes = authored.route === undefined ? [] : [authored.route];
    const loaded =
      host === undefined
        ? { routes: initialRoutes, versions: authored.versions }
        : await loadPatchReads(host, deriver, { routes: initialRoutes, versions: authored.versions }, patch);
    const request = { patch, at, actor, today: authored.today, deployment: authored.deployment, routes: loaded.routes, versions: loaded.versions };
    await deriver.applyRoute(authored.route === undefined ? request : { ...request, route: authored.route });
    return { outcome: "accepted", consequences: undefined };
  } catch (thrown) {
    return failedPreview(thrown);
  }
}

/** The edit an authoring control's writes are, as the `scope` it names (the control and its node): stable, so a remounted control finds its write. */
export function authorEdit(authored: Authored, scope: string): string {
  return `author:${domainOf(authored)}:${scope}`;
}

/**
 * The patch authoring sends for `mutations`, drafted against `base` under the patch id `id`.
 * With `proposal` it lands in a new proposal of that id, titled by `title`: the proposal
 * records one revision, so the patch names no deployment revision. A route's edit is always a
 * proposal's: it is added to the one `authored` holds, or starts the one `minted` names (the
 * first edit of a route, which `titled` titles).
 */
export function authorCommand(authored: Authored, mutations: Mutation[], base: Basis, id: string = newPatchId(), proposal?: { id: string; title: string }): PatchCommand {
  if (proposal !== undefined) {
    return { kind: "patch", patch: { id, target: authored.target, base_revision: base.revision, mutations }, note: titled(proposal.title), proposal: proposal.id };
  }
  if (authored.proposal !== undefined) {
    return { kind: "patch", patch: { id, target: authored.target, base_revision: base.revision, mutations }, proposal: authored.proposal.id, proposalRevision: base.proposal ?? authored.proposal.revision };
  }
  return { kind: "patch", patch: authoredPatchOf(authored, mutations, base.revision, id, base.deployment) };
}

/** The write's first phase: what the engine says of `mutations`, as the rejection that stops it, or none. */
async function checkOf(args: PreviewArgs): Promise<Rejection | undefined> {
  const previewed = await previewOf(args);
  return previewed.outcome === "rejected" ? previewed.rejection : undefined;
}

/**
 * Authoring's write path for `authored`'s graph, as the edit `scope` names within it. The
 * write is the manager's: the control reads its rejection (the engine's preview or the host's)
 * and its status from the manager, so one view answers for both.
 */
export function useAuthorWrite(authored: Authored, scope: string, label?: string): AuthorWrite {
  const { deriver, host } = useSession();
  const { caller } = useCaller();
  const write = useWrite(authorEdit(authored, scope), label);
  const navigate = useNavigate();
  const { edits } = useSession();
  const waiting = useSelector(edits, (held) => startedElsewhere(held.context.writes, authored));
  const sent = write.write?.command.kind === "patch" ? write.write.command.patch.mutations : undefined;
  return {
    run: async (mutations, base = basisOf(authored), propose) => {
      // Read now, not as of the last render: two saves in one tick are still one first edit.
      if (startedElsewhere(edits.getSnapshot().context.writes, authored)) {
        return false;
      }
      const check = () => checkOf({ deriver, host, user: caller?.user ?? LOCAL_USER, authored, mutations });
      // A route's first edit starts its proposal: the title is the route's name, and the page follows it.
      const starting = startingProposal(authored);
      const proposal = propose === undefined ? starting : { id: newProposalId(), title: propose };
      const landed = (await write.submit(authorCommand(authored, mutations, base, newPatchId(), proposal), check)) !== undefined;
      if (landed && starting !== undefined) {
        // After the form that sent this has cleared its own draft (it does so as soon as this answers), so only the input still unsent moves. The page follows whether or not that form is still on it: the editing session belongs to the page.
        const added = mutations.find((mutation) => mutation.op === "add_node");
        setTimeout(() => {
          const address = startedFrom(authored.target, starting.id, added?.op === "add_node" ? added.node.key : undefined);
          if (address !== undefined) {
            carryDrafts(authored.target, starting.id);
            void navigate(address, { replace: true });
          }
        }, 0);
      } else if (landed && proposal !== undefined && write.mounted()) {
        void navigate(proposalAddress(authored.target, proposal.id));
      }
      return landed;
    },
    pending: write.busy,
    disabled: write.disabled || waiting,
    failed: write.rejection === undefined || sent === undefined ? undefined : { sent: { mutations: sent, places: placesOf(sent) }, rejection: write.rejection },
    unanswered: unansweredOf(write.write),
    status: write.status,
    dismiss: write.dismiss,
    receipt: write.receipt,
  };
}

/** How long typing settles before a form's preview runs. */
export const PREVIEW_SETTLE_MS = 250;

/** A preview of what a form would send, read once its settle has passed (or at once). */
const previewSource = (policy: ReadPolicy): ReadSource<PreviewArgs, Preview> => ({
  policy,
  read: (args, at) => {
    beforeWork(at);
    return previewOf(args);
  },
});

export const LIVE_PREVIEW = previewSource(previewPolicy(PREVIEW_SETTLE_MS));
const AT_ONCE_PREVIEW = previewSource(DERIVE);

/** The key of a preview: the target is what it is of; the revisions it is read against, the day, the viewer and the mutations are what it is read from. */
export function previewKey(deriver: Deriver, user: string, authored: Authored, mutations: Mutation[], host?: Host): ReadKey<PreviewArgs> {
  const { target, revision, previewRevision, slot, deploymentRevision, today, route } = authored;
  return { of: [JSON.stringify(target), slot ?? ""], freshness: [revision, previewRevision, deploymentRevision, today, route?.revision, authored.graph, user, JSON.stringify(mutations)], args: { deriver, host, user, authored, mutations } };
}

function usePreviewRead(source: ReadSource<PreviewArgs, Preview>, authored: Authored, mutations: Mutation[] | undefined): Preview | undefined {
  const { deriver, host } = useSession();
  const { caller } = useCaller();
  const asked = mutations === undefined || mutations.length === 0 ? undefined : mutations;
  const { view } = useKeyedRead(source, asked === undefined ? undefined : previewKey(deriver, caller?.user ?? LOCAL_USER, authored, asked, host));
  return view.status === "current" ? view.value : undefined;
}

/** The preview of what a form would send now, once typing settles; none while there is nothing to send. */
export function useLivePreview(authored: Authored, mutations: Mutation[] | undefined): Preview | undefined {
  return usePreviewRead(LIVE_PREVIEW, authored, mutations);
}

/** The preview of a patch a dialog proposes, at once: it is not being typed. */
export function useDialogPreview(authored: Authored, mutations: Mutation[]): Preview | undefined {
  return usePreviewRead(AT_ONCE_PREVIEW, authored, mutations);
}
