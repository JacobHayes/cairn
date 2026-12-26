// E6, B3, H3: the form that makes an identity (Add, at `/identities/new`) or changes one (Edit, in
// the identity's own inspector): a name and emails, either of which may be left out but not both.
// Both stand in the inspector, never on the page. A new identity is made with a random key; an
// edit is drafted against the deployment revision its author saw, and both drafts survive a reload.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { pathTo } from "../address.ts";
import type { Deployment } from "../data/host.ts";
import { useDraft } from "../data/drafts.ts";
import type { Rejection } from "../data/writes.ts";
import { RejectionView } from "../screens/RejectionView.tsx";
import { WriteStatus } from "../screens/WriteStatus.tsx";
import { useScreenWrite, type ScreenWrite } from "../screens/write.ts";
import { ChipsInput } from "../ui/ChipsInput.tsx";
import { Button, Input } from "../ui/kit.tsx";
import { CheckFailed, invalidAttrs, Problem } from "../authoring/parts.tsx";
import { useSession } from "../data/react.ts";
import type { Checked } from "../data/react.ts";
import { useValueProblems } from "../authoring/form-problems.ts";
import { emailRules, identityOf, newIdentityKey, type Identity } from "./model.ts";

/** What is typed in the form, and the email typed and not yet taken as a chip. */
interface Typed {
  name: string;
  emails: string[];
  emailText: string;
}

/** An identity's edit as typed, and the deployment revision its author saw when they opened it (H5). */
export interface IdentityDraft extends Typed {
  base: number;
}

/**
 * The deployment revision an author who keeps their edit after a conflict drafts it against:
 * the one the rejection reports (H5: only that was compared), or the one the tab holds if it
 * has moved further, so the retry works before the tick arrives.
 */
export function deploymentRebase(rejection: Rejection, held: number): number {
  if (rejection.rejection !== "stale") {
    return held;
  }
  const reported = rejection.conflicts.map((conflict) => ("domain" in conflict.of && conflict.of.domain === "deployment" ? conflict.current : 0));
  return Math.max(held, ...reported);
}

/** Whether the typed identity may be sent: it names someone (a name, an email, or both) and holds no email still being typed. */
export function sendable(typed: Typed): boolean {
  return (typed.name.trim() !== "" || typed.emails.length > 0) && typed.emailText.trim() === "";
}

/** The engine's reading of the typed name (it may be left out, but not be too long), which the form waits for before it sends. */
function useNameChecks(typed: Typed): Checked<Record<string, string | undefined>> {
  return useValueProblems([{ field: "name", kind: "title", what: "The name", value: typed.name.trim(), optional: true }]);
}

/** Whether the form may send: the typed identity is sendable, and the engine has read its name and found it fine. */
function mayBeSent(typed: Typed, checks: Checked<Record<string, string | undefined>>): boolean {
  return sendable(typed) && checks.checked && checks.problems.name === undefined;
}

/** The name and emails fields, stacked so their labels and boxes share an edge. */
function Fields({ typed, change, checks }: { typed: Typed; change: (next: Typed) => void; checks: Checked<Record<string, string | undefined>> }) {
  const problem = checks.problems.name;
  const message = useId();
  const session = useSession();
  const rules = useMemo(() => emailRules(session), [session]);
  // The engine's answer to an email arrives later: it joins the form as it is then, not as it was when the email was taken.
  const latest = useRef(typed);
  latest.current = typed;
  return (
    <>
      <Input label="Name" {...invalidAttrs(message, problem)} value={typed.name} onChange={(event) => { change({ ...typed, name: event.target.value }); }} />
      <ChipsInput label="Emails" placeholder="Add an email" inputMode="email" rules={rules} values={typed.emails} text={typed.emailText} onChange={(emails, emailText) => { change({ ...latest.current, emails, emailText }); }} />
      {problem === undefined ? null : <Problem id={message}>{problem}</Problem>}
      <CheckFailed failure={checks.failure} retry={checks.retry} />
    </>
  );
}

/** What a form's write says under its buttons: its progress, or its rejection with the way on. */
function Outcome({ write, onRebase }: { write: ScreenWrite; onRebase?: (rejection: Rejection) => void }) {
  if (write.rejection === undefined) {
    return <WriteStatus view={write.status} />;
  }
  const { rejection } = write;
  return (
    <RejectionView
      rejection={rejection}
      onDismiss={write.dismiss}
      {...(onRebase === undefined ? {} : { onRebase: () => { onRebase(rejection); write.dismiss(); } })}
    />
  );
}

/** Add: a new identity (shared, or scoped to `journey`), made with a random key, then opened once the deployment holds it. */
export function NewIdentity({ deployment, journey, onCreated, onCancel }: { deployment: Deployment; journey?: string; onCreated?: (key: string) => void; onCancel?: () => void }) {
  const navigate = useNavigate();
  const write = useScreenWrite(journey === undefined ? "new-identity" : `new-identity:${journey}`);
  const [draft, setDraft] = useDraft<Typed>(journey === undefined ? "identity-new" : `identity-new:${journey}`);
  const typed = draft ?? { name: "", emails: [], emailText: "" };
  const checks = useNameChecks(typed);
  const [made, setMade] = useState<string>();
  // The identity is opened when the deployment shows it, not when the write lands, so the inspector never looks for one that has not arrived.
  const arrived = made !== undefined && (deployment.identities ?? []).some((identity) => identity.key === made);
  useEffect(() => {
    if (made !== undefined && arrived) {
      if (onCreated !== undefined) {
        onCreated(made);
      } else {
        void navigate(pathTo("identity", { key: made }), { replace: true });
      }
    }
  }, [made, arrived, navigate, onCreated]);
  const add = async () => {
    const key = newIdentityKey();
    const base = journey === undefined ? { key } : { key, journey };
    if (await write.run({ target: "deployment", baseRevision: deployment.revision, mutations: [{ op: "create_identity", identity: identityOf(base, typed.name, typed.emails) }] })) {
      setDraft(undefined);
      setMade(key);
    }
  };
  const cancel = () => {
    setDraft(undefined);
    write.dismiss();
    if (onCancel !== undefined) {
      onCancel();
    } else {
      void navigate(pathTo("identities"));
    }
  };
  return (
    <div className="detail-panel panel stack" data-testid="create-identity">
      <div className="stack detail-head">
        <span className="label">{journey === undefined ? "Identity" : "Person"}</span>
        <h2>{journey === undefined ? "Add an identity" : "Add a person"}</h2>
        <p className="muted">
          {journey === undefined ? "A shared person or team that any journey or route can name. Give a name, an email, or both." : "Only in this journey. Give a name, an email, or both."}
        </p>
      </div>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <Fields typed={typed} change={setDraft} checks={checks} />
        <span className="row">
          <Button primary type="submit" disabled={write.disabled || made !== undefined || !mayBeSent(typed, checks)}>{journey === undefined ? "Add identity" : "Add person"}</Button>
          <Button onClick={cancel}>Cancel</Button>
        </span>
      </form>
      <Outcome write={write} />
    </div>
  );
}

/** Edit: the identity's name and emails, drafted against the deployment revision seen; the draft and the write are the panel's (so a save still out holds Edit shut), and Save or Cancel ends the draft. */
export function EditIdentity({ identity, deployment, draft, setDraft, write }: { identity: Identity; deployment: Deployment; draft: IdentityDraft; setDraft: (draft: IdentityDraft | undefined) => void; write: ScreenWrite }) {
  const checks = useNameChecks(draft);
  const save = async () => {
    if (await write.run({ target: "deployment", baseRevision: draft.base, mutations: [{ op: "edit_identity", identity: identityOf(identity, draft.name, draft.emails) }] })) {
      setDraft(undefined);
    }
  };
  return (
    <>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Fields typed={draft} change={(next) => { setDraft({ ...draft, ...next }); }} checks={checks} />
        <span className="row">
          <Button primary type="submit" disabled={write.disabled || !mayBeSent(draft, checks)}>Save</Button>
          <Button onClick={() => { setDraft(undefined); write.dismiss(); }}>Cancel</Button>
        </span>
      </form>
      <Outcome write={write} onRebase={(rejection) => { setDraft({ ...draft, base: deploymentRebase(rejection, deployment.revision) }); }} />
    </>
  );
}

/** The draft an Edit opens with: the identity as it is, against the deployment revision seen now. */
export function editOf(identity: Identity, deployment: Deployment): IdentityDraft {
  return { name: identity.name ?? "", emails: [...(identity.emails ?? [])], emailText: "", base: deployment.revision };
}
