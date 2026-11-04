// A13: importing a route file: a proposal that creates the route when no route has its id, or
// publishes its next version, built against the route's latest version. The file is read by the
// engine (YAML on disk, JSON on the wire) and imported as one write under a fresh patch id (H5).
// The reading and the importing are a workflow (import.ts) over the edit manager's writes: the
// control reads its write by its edit key, so a refusal stays with its file across leaving the
// screen.
import { useActorRef, useSelector } from "@xstate/react";
import type { ActorRefFrom } from "xstate";
import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router";

import { proposalAddress } from "../address.ts";
import type { RouteFile } from "../data/host.ts";
import type { Answer } from "../data/edit-command.ts";
import { useEdit, useSession, useSkew } from "../data/react.ts";
import { RejectionView } from "../screens/RejectionView.tsx";
import { WriteStatus } from "../screens/WriteStatus.tsx";
import { routePath } from "./address.ts";
import { importFlow } from "./import.ts";

/** What a screen does once a file is imported, in place of opening the proposal. */
export type ImportedHandler = (file: RouteFile, answer: Answer) => void;

/** Where an imported file lands: its proposal's review, whether the answer is the proposal or, for a resubmission, its receipt, which names it. */
export function importedAddress(file: RouteFile, answer: Answer): string {
  if (!("proposal" in answer)) {
    return routePath(file.route); // an import is always answered with its proposal; this answer is a patch's
  }
  return proposalAddress({ route: file.route }, typeof answer.proposal === "string" ? answer.proposal : answer.proposal.id);
}

/** The import workflow, owned by whoever calls this: keep it above anything that remounts while an import is under way. */
export type ImportFlow = ActorRefFrom<typeof importFlow>;

/** An import workflow. `edit` is its own key (never a sibling control's): its import write is kept under it. */
export function useImportFlow(edit: string): ImportFlow {
  const session = useSession();
  return useActorRef(importFlow, {
    input: {
      edits: session.edits,
      key: edit,
      read: (text) => session.deriver.readRouteFile(text),
    },
  });
}

/** Told of a landing only while the caller is on screen: a person who left is not taken anywhere. */
export function useOnImported(flow: ImportFlow, onImported: ImportedHandler): void {
  useEffect(() => {
    const subscription = flow.on("imported", ({ file, answer }) => {
      onImported(file, answer);
    });
    return () => {
      subscription.unsubscribe();
    };
  }, [flow, onImported]);
}

/** An import control with its own workflow: on a landing it opens the proposal's review, or tells `onImported`. */
export function ImportFile({ edit, label = "Import a route file", onImported }: { edit: string; label?: string; onImported?: ImportedHandler }) {
  const navigate = useNavigate();
  const flow = useImportFlow(edit);
  useOnImported(
    flow,
    useCallback(
      (file, answer) => {
        if (onImported === undefined) {
          void navigate(importedAddress(file, answer));
        } else {
          onImported(file, answer);
        }
      },
      [navigate, onImported],
    ),
  );
  return <ImportControl flow={flow} edit={edit} label={label} />;
}

/** The control over `flow`: the file chooser, the refusal that stays with its file; `menu` draws the chooser as one of a menu's items. */
export function ImportControl({ flow, edit, label = "Import a route file", menu = false }: { flow: ImportFlow; edit: string; label?: string; menu?: boolean }) {
  const skew = useSkew();
  const working = useSelector(flow, (snapshot) => snapshot.hasTag("busy"));
  const unreadable = useSelector(flow, (snapshot) => snapshot.context.unreadable);
  const importing = useEdit(edit);
  const chooser = useRef<HTMLInputElement>(null);
  return (
    <div className="stack" data-testid="import">
      {menu ? (
        <button type="button" role="menuitem" className="menu-item" disabled={working || importing.busy || skew} onClick={() => chooser.current?.click()}>
          {label}
        </button>
      ) : null}
      <label className={menu ? "visually-hidden" : "button import-button"} aria-hidden={menu ? "true" : undefined}>
        {menu ? null : label}
        <input
          ref={chooser}
          className="visually-hidden"
          type="file"
          accept=".yaml,.yml,.json"
          aria-label={label}
          tabIndex={menu ? -1 : undefined}
          disabled={working || importing.busy || skew}
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            if (chosen !== undefined) {
              flow.send({ type: "choose", file: chosen });
            }
          }}
        />
      </label>
      {unreadable === undefined ? null : <p className="callout callout-bad" role="alert">{unreadable}</p>}
      {importing.rejection === undefined ? (
        <WriteStatus view={importing.status} />
      ) : (
        <RejectionView rejection={importing.rejection} onDismiss={importing.dismiss} />
      )}
    </div>
  );
}
