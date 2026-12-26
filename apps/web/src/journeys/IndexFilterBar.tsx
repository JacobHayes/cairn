// C16's filters over the journey index: status, lineage route and version, owner, and "mine".
// Every filter holds at once; each change is a new address.
import { JOURNEY_STATUSES } from "@cairn/client";

import { Check } from "../acting/Controls.tsx";
import { useCaller, useDeployment, useUsers } from "../data/react.ts";
import type { RouteSummary } from "../data/reads.ts";
import { identityLabel } from "../people/label.ts";
import { PeopleOptions } from "../people/PeoplePicker.tsx";
import { nameable } from "../people/scope.ts";
import { FilterSelect } from "../ui/IndexHead.tsx";
import type { IndexFilters } from "./address.ts";
import { STATUS_WORDS } from "./StatusBadge.tsx";

/** The journey index's filters, as the toolbar's controls: every one holds at once; each change is a new address. */
export function IndexFilterBar({ filters, routes, onChange }: { filters: IndexFilters; routes: readonly RouteSummary[]; onChange: (filters: IndexFilters) => void }) {
  const route = routes.find((each) => each.header.id === filters.route);
  const deployment = useDeployment();
  const users = useUsers();
  const { caller } = useCaller();
  const shared = deployment === undefined ? [] : nameable(deployment, "route");
  const [own] = caller?.identities ?? [];
  const versions = Array.from({ length: route?.latest_version ?? 0 }, (_, at) => at + 1);
  return (
    <>
      <FilterSelect
        label="Status"
        value={filters.status}
        options={[...JOURNEY_STATUSES, "any" as const].map((status) => ({ value: status, label: status === "any" ? "Any status" : STATUS_WORDS[status] }))}
        onChange={(value) => { onChange({ ...filters, status: [...JOURNEY_STATUSES, "any" as const].find((each) => each === value) ?? "active" }); }}
      />
      <FilterSelect
        label="Route"
        value={filters.route ?? ""}
        options={[{ value: "", label: "Any route" }, ...routes.map((each) => ({ value: each.header.id, label: each.header.name }))]}
        onChange={(value) => { onChange({ ...filters, route: value === "" ? undefined : value, version: undefined }); }}
      />
      {filters.route === undefined ? null : (
        <FilterSelect
          label="Version"
          value={filters.version === undefined ? "" : String(filters.version)}
          options={[{ value: "", label: "Any version" }, ...versions.map((version) => ({ value: String(version), label: String(version) }))]}
          onChange={(value) => { onChange({ ...filters, version: value === "" ? undefined : Number(value) }); }}
        />
      )}
      {deployment === undefined || shared.length === 0 ? null : (
        <label className="row">
          <span className="filter-label">Owner</span>
          <select
            aria-label="Owner"
            value={filters.owner ?? ""}
            onChange={(event) => { onChange({ ...filters, owner: event.target.value === "" ? undefined : event.target.value }); }}
          >
            <option value="">Any owner</option>
            <PeopleOptions
              deployment={deployment}
              naming="route"
              users={users}
              labelOf={(identity) => (identity.key === own ? "You" : identityLabel(identity))}
            />
          </select>
        </label>
      )}
      <Check label="Mine" checked={filters.mine} testId="filter-mine" onChange={(mine) => { onChange({ ...filters, mine }); }} />
    </>
  );
}
