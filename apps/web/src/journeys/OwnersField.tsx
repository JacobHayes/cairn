// C16, E8: the owners field of the journey forms: the identities chosen as chips (the viewer's own
// reads "You"), each removable, and a grouped select that adds one more from the identities this
// context can name. Owners are existing identities only; the field stops at the shared limit.
import { IDENTITY_COUNT_PER_FILL_MAX } from "@cairn/client";

import { useCaller, useDeployment } from "../data/react.ts";
import { resolveAlias } from "../detail/sections.tsx";
import { identityLabel } from "../people/label.ts";
import { IdentityChipsPicker } from "../people/PeoplePicker.tsx";

/** The keys of `owners` once each, through any merge. */
export function distinctOwners(owners: readonly string[], resolve: (key: string) => string): string[] {
  return [...new Set(owners.map(resolve))];
}

/** `label` is the label's class: the editor's mono label above the box, or none beside a form grid's plain labels. */
export function OwnersField({
  owners,
  onChange,
  naming,
  label,
}: {
  owners: readonly string[];
  onChange: (owners: string[]) => void;
  naming: { journey: string } | "route";
  label?: string;
}) {
  const deployment = useDeployment();
  const { caller } = useCaller();
  if (deployment === undefined) {
    return null;
  }
  const identities = deployment.identities ?? [];
  // The viewer's own identity reads "You"; any other identity of theirs is chosen by its name.
  const own = (caller?.identities ?? [])[0] === undefined ? undefined : resolveAlias(deployment, (caller?.identities ?? [])[0] ?? "");
  const nameOf = (key: string) => {
    const identity = identities.find((each) => each.key === key);
    return key === own ? "You" : identity === undefined ? key : identityLabel(identity);
  };
  const chosen = distinctOwners(owners, (key) => resolveAlias(deployment, key));
  return (
    <>
      <span className={label} id="owners-label">Owners</span>
      <IdentityChipsPicker
        deployment={deployment}
        naming={naming}
        selected={chosen}
        onChange={onChange}
        labelOf={nameOf}
        ariaLabel="Add an owner"
        placeholder="Add an owner"
        groupLabelledBy="owners-label"
        max={IDENTITY_COUNT_PER_FILL_MAX}
        testId="owners-field"
      />
    </>
  );
}
