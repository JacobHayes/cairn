// E8, C21: shared people picker pieces used across every journey, route, and proposal screen:
// grouped <optgroup> options (Users -> Shared -> Only in this journey), inline new-person fields
// with a plain scope toggle, and a compact chip-list multi-identity picker.
import { useState } from "react";
import { IDENTITY_COUNT_PER_FILL_MAX } from "@cairn/client";

import { useUsers } from "../data/react.ts";
import { Chip, Cross } from "../ui/Chip.tsx";
import { Input, Segmented } from "../ui/kit.tsx";
import { identityLabel } from "./label.ts";
import type { Deployment, Identity } from "./model.ts";
import { nameable, peopleGroups, type Naming } from "./scope.ts";

/** The select's value for naming a new person inline. */
export const NEW_PERSON = "__new";

const SCOPE_OPTIONS = [
  { value: "local", label: "Only in this journey" },
  { value: "shared", label: "Shared across journeys" },
] as const;

/**
 * E8, C21: `<optgroup>` options for every identity `naming` can refer to, grouped as
 * Users -> Shared -> Only in this journey.
 */
export function PeopleOptions({
  deployment,
  naming,
  users,
  exclude,
  labelOf,
}: {
  deployment: Deployment;
  naming: Naming;
  users: ReadonlySet<string> | undefined;
  exclude?: ReadonlySet<string> | undefined;
  labelOf?: ((identity: Identity) => string) | undefined;
}) {
  const allowed = nameable(deployment, naming);
  const filtered = exclude === undefined ? allowed : allowed.filter((each) => !exclude.has(each.key));
  const groups = peopleGroups(filtered, users);
  const label = labelOf ?? identityLabel;
  return groups.map((group) => (
    <optgroup key={group.kind} label={group.label}>
      {group.identities.map((each) => (
        <option key={each.key} value={each.key}>
          {label(each)}
        </option>
      ))}
    </optgroup>
  ));
}

/**
 * E8: inline fields for naming a brand-new person inside a journey: their name and whether they
 * belong only to this journey (the default) or are shared across journeys.
 */
export function NewPersonFields({
  name,
  share,
  onName,
  onShare,
  placeholder = "Their name",
  disabled = false,
}: {
  name: string;
  share: boolean;
  onName: (text: string) => void;
  onShare: (share: boolean) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <div className="stack" data-testid="new-person-fields">
      <Input
        aria-label="Name of someone new"
        placeholder={placeholder}
        value={name}
        disabled={disabled}
        onChange={(event) => {
          onName(event.target.value);
        }}
      />
      <Segmented
        label="Who can name this person"
        data-testid="new-person-scope"
        value={share ? "shared" : "local"}
        options={SCOPE_OPTIONS}
        onChange={(value) => {
          onShare(value === "shared");
        }}
      />
    </div>
  );
}

/** Optional inline new-person state for `IdentityChipsPicker`. */
export interface NewPersonDraft {
  name: string;
  share: boolean;
  onName: (text: string) => void;
  onShare: (share: boolean) => void;
}

function SelectedChips({ selected, nameOf, disabled, onRemove }: {
  selected: readonly string[];
  nameOf: (key: string) => string;
  disabled: boolean;
  onRemove: (key: string) => void;
}) {
  return selected.map((key) => {
    const name = nameOf(key);
    return (
      <Chip
        key={key}
        remove={
          <button type="button" aria-label={`Remove ${name}`} disabled={disabled} onClick={() => { onRemove(key); }}>
            <Cross />
          </button>
        }
      >
        {name}
      </Chip>
    );
  });
}

/**
 * E8: multi-identity picker in the shared `.chips-input` pattern: chosen identities as removable
 * chips, a grouped `<select>` to add another, and an optional "Someone new..." entry that reveals
 * `NewPersonFields`.
 */
export function IdentityChipsPicker({
  deployment, naming, selected, onChange, labelOf, ariaLabel = "Add a person", placeholder = "Add a person",
  groupLabelledBy, max = IDENTITY_COUNT_PER_FILL_MAX, disabled = false, newPerson, testId,
}: {
  deployment: Deployment;
  naming: Naming;
  selected: readonly string[];
  onChange: (next: string[]) => void;
  labelOf?: ((key: string) => string) | undefined;
  ariaLabel?: string;
  placeholder?: string;
  groupLabelledBy?: string;
  max?: number;
  disabled?: boolean;
  newPerson?: NewPersonDraft | undefined;
  testId?: string;
}) {
  const users = useUsers();
  const [creating, setCreating] = useState(false);
  const byKey = new Map((deployment.identities ?? []).map((each) => [each.key, each]));
  const nameOf = (key: string): string => {
    if (labelOf !== undefined) {
      return labelOf(key);
    }
    const found = byKey.get(key);
    return found === undefined ? key : identityLabel(found);
  };
  const chosenSet = new Set(selected);
  const offeredCount = nameable(deployment, naming).filter((each) => !chosenSet.has(each.key)).length;
  const full = selected.length >= max;
  const namingNew = newPerson !== undefined && (creating || newPerson.name !== "");
  const canPick = !disabled && !full && (offeredCount > 0 || newPerson !== undefined);
  return (
    <div className="stack">
      <div className="chips-input" role="group" {...(groupLabelledBy === undefined ? { "aria-label": ariaLabel } : { "aria-labelledby": groupLabelledBy })} data-testid={testId}>
        <SelectedChips selected={selected} nameOf={nameOf} disabled={disabled} onRemove={(key) => { onChange(selected.filter((each) => each !== key)); }} />
        <select
          aria-label={ariaLabel}
          value=""
          disabled={!canPick}
          onChange={(event) => {
            const next = event.target.value;
            if (next === NEW_PERSON && newPerson !== undefined) {
              setCreating(true);
            } else if (next !== "") {
              onChange([...selected, next]);
            }
          }}
        >
          <option value="">{full ? `${String(max)} at most` : placeholder}</option>
          <PeopleOptions deployment={deployment} naming={naming} users={users} exclude={chosenSet} labelOf={(identity) => nameOf(identity.key)} />
          {newPerson === undefined ? null : <option value={NEW_PERSON}>Someone new...</option>}
        </select>
      </div>
      {namingNew ? (
        <NewPersonFields
          name={newPerson.name}
          share={newPerson.share}
          onName={(text) => { newPerson.onName(text); if (text === "") { setCreating(false); } }}
          onShare={newPerson.onShare}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}
