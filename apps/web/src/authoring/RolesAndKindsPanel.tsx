// A6, A7: `RolesAndKindsPanel` declares a graph's roles (single or multi valued) and its
// participation kinds beyond the built-in owner, edits and removes them, and names the
// `default_owner` role (single valued only, since an owner is one identity). Removing a role or
// a kind shows its cascade first (A18): every participation, filling decision, default owner,
// and message draft placeholder naming it is rewritten in the same patch. Limits are checked
// before sending.
import { OWNER_KIND } from "@cairn/client";
import type { CountLimit } from "@cairn/wasm";
import { useId, useState } from "react";

import { ENGINE_CHECK } from "../data/checks.ts";
import { useDraft } from "../data/drafts.ts";
import { Button, Input } from "../ui/kit.tsx";
import { Chip, Cross } from "../ui/Chip.tsx";
import { unsent, type Editing } from "./editing.ts";
import { CascadeDialog } from "./CascadeDialog.tsx";
import { useRemovalPlan } from "./removal.ts";
import { rolesForSlot, type Kind, type Mutation, type Role } from "./graph.ts";
import { countCheck, useValueProblems } from "./form-problems.ts";
import { mintKey, slugOf, uniqueId } from "./keys.ts";
import { CheckFailed, invalidAttrs, Labelled, Picker, Problem } from "./parts.tsx";
import { Refusal } from "./StructureEditors.tsx";
import { basisOf, domainOf, named, sameBasis, type Authored, type Basis } from "./target.ts";
import { useAuthorWrite, useDialogPreview, type AuthorWrite } from "./write.ts";

/** A role or a kind: the same shape, a slot with an id, a label, and a cardinality. */
export type Slot = Role | Kind;

interface SlotKind {
  /** "role" or "kind", for test ids and words. */
  name: "role" | "kind";
  words: string;
  /** The limit on how many a graph holds, and what they are called in its message. */
  limit: CountLimit;
  plural: string;
  add: (slot: Slot) => Mutation;
  edit: (slot: Slot) => Mutation;
  remove: (key: string) => Mutation;
  prefix: "r_" | "k_";
}

const ROLES: SlotKind = {
  name: "role",
  words: "role",
  limit: "role_count_max",
  plural: "roles",
  add: (role) => ({ op: "add_role", role }),
  edit: (role) => ({ op: "edit_role", role }),
  remove: (role) => ({ op: "remove_role", role }),
  prefix: "r_",
};

const KINDS: SlotKind = {
  name: "kind",
  words: "participation kind",
  limit: "kind_count_max",
  plural: "participation kinds",
  add: (kind) => ({ op: "add_participation_kind", kind: kind }),
  edit: (kind) => ({ op: "edit_participation_kind", kind: kind }),
  remove: (kind) => ({ op: "remove_participation_kind", kind }),
  prefix: "k_",
};

function includesOf(slot: Slot): readonly string[] {
  return "includes" in slot ? (slot.includes ?? []) : [];
}

function RoleIncludesField({
  includes,
  includable,
  slots,
  problem,
  messageId,
  onChange,
}: {
  includes: readonly string[];
  includable: readonly Slot[];
  slots: readonly Slot[];
  problem: string | undefined;
  messageId: string;
  onChange: (next: string[]) => void;
}) {
  return (
    <div className="stack" data-testid="role-includes">
      <span className="small muted">Includes</span>
      <span className="row chips-row">
        {includes.map((key) => {
          const found = slots.find((each) => each.key === key);
          const label = found === undefined ? key : named(found);
          return (
            <Chip
              key={key}
              remove={
                <button type="button" aria-label={`Remove ${label}`} onClick={() => { onChange(includes.filter((each) => each !== key)); }}>
                  <Cross />
                </button>
              }
            >
              {label}
            </Chip>
          );
        })}
        <select
          aria-label="Include a role"
          value=""
          {...invalidAttrs(messageId, problem)}
          onChange={(event) => {
            if (event.target.value !== "") {
              onChange([...includes, event.target.value]);
            }
          }}
        >
          <option value="">{includable.length === 0 ? "No roles to include" : "Include a role..."}</option>
          {includable.map((each) => (
            <option key={each.key} value={each.key}>
              {named(each)}
            </option>
          ))}
        </select>
      </span>
      {problem === undefined ? null : <Problem id={messageId}>{problem}</Problem>}
    </div>
  );
}

function includesViolation(preview: ReturnType<typeof useDialogPreview>): string | undefined {
  if (preview?.outcome !== "rejected" || preview.rejection.rejection !== "invalid") {
    return undefined;
  }
  return preview.rejection.violations.find(
    (v) =>
      v.at.field === "includes" ||
      v.code === "role_includes_needs_multi" ||
      v.code === "role_includes_itself" ||
      v.code === "role_includes_nested",
  )?.message;
}

function normalizeSlot(slot: Slot, isRole: boolean, includes: readonly string[]): Slot {
  // A label left blank is none: the engine reads a label as a title, which is never blank.
  const { title, ...unlabelled } = slot;
  const baseSlot: Slot = (title ?? "").trim() === "" ? unlabelled : slot;
  if (isRole && includes.length === 0 && "includes" in baseSlot) {
    return {
      key: baseSlot.key,
      id: baseSlot.id,
      ...(baseSlot.title === undefined ? {} : { title: baseSlot.title }),
      ...(baseSlot.multi === undefined ? {} : { multi: baseSlot.multi }),
    };
  }
  return baseSlot;
}

function SlotForm({ authored, editing, setEditing, kind, slots, write, basis }: { authored: Authored; editing: Editing<Slot>; setEditing: (next: Editing<Slot> | undefined) => void; kind: SlotKind; slots: readonly Slot[]; write: AuthorWrite; basis: Basis }) {
  const { value: slot, base, opened } = editing;
  const setSlot = (next: Slot) => { setEditing({ value: next, base, opened }); };
  const onClose = () => { setEditing(undefined); };
  const isNew = !slots.some((each) => each.key === slot.key);
  const taken = new Set(slots.filter((each) => each.key !== slot.key).map((each) => each.id));
  const checks = useValueProblems([
    { field: "id", kind: "id", what: "An id", value: slot.id, taken: [...taken] },
    { field: "label", kind: "title", what: "The label", value: slot.title ?? "", optional: true },
    ...(isNew ? [countCheck("count", kind.limit, kind.plural, slots.length + 1)] : []),
  ]);
  // The id follows the label while it is the one the label suggests; typed over, it is the author's and stays.
  const suggested = (label: string) => uniqueId(slugOf(label, kind.name), taken);
  const [idTyped, setIdTyped] = useState(false);
  const follows = isNew && !idTyped && (slot.id === "" || slot.id === suggested(slot.title ?? ""));
  const idProblem = checks.problems.id ?? checks.problems.count;
  const labelProblem = checks.problems.label;
  const [idMessage, labelMessage, includesMessage] = [useId(), useId(), useId()];
  const sendable = checks.checked && idProblem === undefined && labelProblem === undefined;
  const includes = kind.name === "role" ? includesOf(slot) : [];
  const sent = normalizeSlot(slot, kind.name === "role", includes);
  const previewMutations: Mutation[] =
    kind.name === "role" && sendable && (includes.length > 0 || includesOf(opened).length > 0)
      ? [isNew ? kind.add(sent) : kind.edit(sent)]
      : [];
  const includesProblem = includesViolation(useDialogPreview(authored, previewMutations));
  const includable =
    kind.name === "role"
      ? slots.filter((each) => each.key !== slot.key && !includes.includes(each.key) && includesOf(each).length === 0)
      : [];
  const setIncludes = (next: string[]) => {
    setSlot({ ...slot, includes: [...new Set(next)].sort() });
  };
  const save = (from = base) => {
    if (!sameBasis(from, base)) {
      setEditing({ value: slot, base: from, opened });
    }
    void write.run([isNew ? kind.add(sent) : kind.edit(sent)], from).then((landed) => {
      if (landed) {
        onClose();
      }
    });
  };
  return (
    <span className="stack" data-testid={`${kind.name}-form`}>
      <span className="row">
        <Labelled label="Label (optional)"><Input aria-label={`${kind.words} label`} placeholder="Label" {...invalidAttrs(labelMessage, labelProblem)} value={slot.title ?? ""} onChange={(event) => { setSlot({ ...slot, title: event.target.value, ...(follows ? { id: suggested(event.target.value) } : {}) }); }} /></Labelled>
        <Labelled label="Id"><Input aria-label={`${kind.words} id`} {...invalidAttrs(idMessage, idProblem)} value={slot.id} onChange={(event) => { setIdTyped(true); setSlot({ ...slot, id: event.target.value }); }} /></Labelled>
        <label className="row">
          <input type="checkbox" checked={slot.multi ?? false} onChange={(event) => { setSlot({ ...slot, multi: event.target.checked }); }} />
          Several at once
        </label>
      </span>
      {kind.name === "role" && (slot.multi === true || includes.length > 0) ? (
        <RoleIncludesField includes={includes} includable={includable} slots={slots} problem={includesProblem} messageId={includesMessage} onChange={setIncludes} />
      ) : null}
      {idProblem === undefined ? null : <Problem id={idMessage}>{idProblem}</Problem>}
      {labelProblem === undefined ? null : <Problem id={labelMessage}>{labelProblem}</Problem>}
      <CheckFailed failure={checks.failure} retry={checks.retry} />
      <span className="row">
        <Button primary disabled={write.disabled || !sendable || includesProblem !== undefined} onClick={() => { save(); }}>
          {isNew ? `Add the ${kind.words}` : "Save"}
        </Button>
        <Button onClick={onClose}>Cancel</Button>
      </span>
      <Refusal write={write} onRetry={() => { save(basis); }} />
    </span>
  );
}

function SlotList({ authored, kind, slots }: { authored: Authored; kind: SlotKind; slots: readonly Slot[] }) {
  const write = useAuthorWrite(authored, `slots:${kind.name}`);
  const room = useValueProblems([countCheck("count", kind.limit, kind.plural, slots.length + 1)], ENGINE_CHECK);
  const [editing, setEditing] = useDraft<Editing<Slot>>(`slot-form:${domainOf(authored)}:${kind.name}`);
  const [removing, setRemoving] = useState<Slot | undefined>(undefined);
  const plan = useRemovalPlan(authored.graph, authored.tree, removing === undefined ? undefined : kind.name === "role" ? { role: removing.key } : { kind: removing.key });
  return (
    <div className="stack" data-testid={`${kind.name}s`}>
      <ul className="detail-list">
        {slots.map((slot) => (
          <li key={slot.key} className="row" data-testid={kind.name} data-key={slot.key}>
            <strong>{named(slot)}</strong> <span className="muted mono">{slot.id}</span>
            {slot.multi === true ? <span className="badge">several</span> : <span className="badge">one</span>}
            {kind.name === "role" && includesOf(slot).length > 0 ? (
              <span className="muted small">
                includes{" "}
                {includesOf(slot)
                  .map((key) => {
                    const found = slots.find((each) => each.key === key);
                    return found === undefined ? key : named(found);
                  })
                  .join(", ")}
              </span>
            ) : null}
            <Button held={editing !== undefined && unsent(editing) ? "Save or cancel the form below first, or its changes are lost" : undefined} onClick={() => { setEditing({ value: slot, base: basisOf(authored), opened: slot }); }}>Edit</Button>
            <Button aria-label={`Remove the ${kind.words} ${named(slot)}`} onClick={() => { setRemoving(slot); }}>Remove</Button>
          </li>
        ))}
      </ul>
      {removing === undefined ? null : plan === undefined ? (
        <span className="muted small">Working out what else changes...</span>
      ) : (
        <CascadeDialog
          authored={authored}
          scope={`remove-${kind.name}`}
          title={`Remove the ${kind.words} ${named(removing)}`}
          dangling={plan.dangling}
          mutations={[...plan.dangling.map((each) => each.mutation), kind.remove(removing.key)]}
          onDone={() => {
            // A form open on the removed one has nothing left to save to.
            if (editing?.value.key === removing.key) {
              setEditing(undefined);
            }
            setRemoving(undefined);
          }}
          onCancel={() => { setRemoving(undefined); }}
        />
      )}
      {editing === undefined ? (
        <span className="row">
          <Button disabled={room.problems.count !== undefined} onClick={() => { const blank: Slot = { key: mintKey(kind.prefix), id: "", title: "", multi: false }; setEditing({ value: blank, base: basisOf(authored), opened: blank }); }}>
            Add a {kind.words}
          </Button>
          {room.problems.count === undefined ? null : <span className="muted small">{room.problems.count}</span>}
        </span>
      ) : (
        <SlotForm authored={authored} editing={editing} setEditing={setEditing} kind={kind} slots={slots} write={write} basis={basisOf(authored)} />
      )}
    </div>
  );
}

/** A6: the role that owns nodes no ancestor gives an owner; the owner kind takes the roles that fit it. */
function DefaultOwner({ authored }: { authored: Authored }) {
  const write = useAuthorWrite(authored, "default-owner");
  const single = rolesForSlot(authored.graph.roles ?? [], OWNER_KIND.multi);
  return (
    <span className="row" data-testid="default-owner">
      <span>Default owner</span>
      <Picker
        aria-label="Default owner"
        value={authored.graph.default_owner ?? ""}
        none="No default owner"
        options={single.map((role) => ({ value: role.key, label: named(role) }))}
        disabled={write.disabled}
        onChange={(event) => void write.run([{ op: "set_default_owner", role: event.target.value === "" ? null : event.target.value }])}
      />
      <Refusal write={write} />
    </span>
  );
}

export function RolesAndKindsPanel({ authored }: { authored: Authored }) {
  return (
    <div className="stack" data-testid="roles-and-kinds">
      <strong className="label">Roles</strong>
      <SlotList authored={authored} kind={ROLES} slots={authored.graph.roles ?? []} />
      <DefaultOwner authored={authored} />
      <strong className="label">Participation kinds</strong>
      <span className="muted small">Owner is built in; these are informational.</span>
      <SlotList authored={authored} kind={KINDS} slots={authored.graph.participation_kinds ?? []} />
    </div>
  );
}
