// E6, B3, H3, C21: the deployment's global identities (Users and Shared), as a grouped table in
// the index shape (the title with Add at its right end, one toolbar row under it). Journey-only
// people do not appear here, except in a third diff-only section under a deployment proposal layer
// that explicitly touches them. A row opens that identity alone in the inspector (`/identities/<key>`);
// the row checkboxes, and Shift- or Cmd-click, add and remove from one set (canvas/selection.ts)
// and several are merged or deleted from the inspector (IdentityPanels.tsx). Add opens its form in
// the inspector (`/identities/new`). Kept current (H6).
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { pathTo, usePage } from "../address.ts";
import { useSelection, type Selection } from "../canvas/selection.ts";
import type { Deployment } from "../data/host.ts";
import { valueOf } from "../data/keyed-read.ts";
import { useCaller, useDeployment, useLive, useSession, useUsers } from "../data/react.ts";
import { indexKey, journeyIndex } from "../data/reads.ts";
import { Band } from "../proposals/Band.tsx";
import { DestinationProposals } from "../proposals/DestinationProposals.tsx";
import { DeploymentLayerHost } from "../proposals/Hosts.tsx";
import { globalIdentityRows, identityDiff, useLayer, useReviewing, type IdentityRow } from "../proposals/layer.ts";
import { DIFF_LABELS } from "../proposals/model.ts";
import { Rail } from "../proposals/Rail.tsx";
import { useWritable } from "../screens/writable.ts";
import { Inspector } from "../shell/frame.tsx";
import { useEscapeTo } from "../shell/useEscapeTo.ts";
import { FilterSearch, IndexHead } from "../ui/IndexHead.tsx";
import { Badge, IndexState, PickBox } from "../ui/kit.tsx";
import { Receipt, useReceipt } from "../ui/Receipt.tsx";
import { plural } from "../ui/words.ts";
import { NewIdentity } from "./IdentityForm.tsx";
import { Emails, NoSuchIdentity, OneIdentity, SeveralIdentities, useMerge } from "./IdentityPanels.tsx";
import { identityLabel } from "./label.ts";
import { byName, type Identity } from "./model.ts";
import { useReferences } from "./references.ts";
import { nameable } from "./scope.ts";

/** Whether `identity` matches the search: its name or any of its emails contains the text, without regard to case. */
export function matches(identity: Identity, search: string): boolean {
  const wanted = search.trim().toLowerCase();
  return wanted === "" || [identity.name ?? "", ...(identity.emails ?? [])].some((text) => text.toLowerCase().includes(wanted));
}

/** The count line: the identities now, and under a proposal also how many it leaves; a search says how many of them it keeps. */
export function countWords(args: { total: number; shown: number; after: number | undefined }): string {
  const { total, shown, after } = args;
  const now = plural(total, "identity", "identities");
  if (after !== undefined) {
    return `${now} now, ${String(after)} after`;
  }
  return shown === total ? now : `${String(shown)} of ${now}`;
}

/** A click on the row itself, not on a control or link inside it. */
function onRow(event: MouseEvent): boolean {
  return !(event.target instanceof Element && event.target.closest("a, button, select, input, textarea, label"));
}

function rowSecondLine(identity: Identity, mark: IdentityRow["mark"], intoName: string | undefined, journeyName: string | undefined): { testId: string; text: string } | undefined {
  if (mark?.into !== undefined) {
    return { testId: "merged-into", text: `Into ${intoName ?? "another identity"}` };
  }
  if (identity.journey != null) {
    return { testId: "local-journey", text: journeyName === undefined ? "Only in one journey" : `Only in ${journeyName}` };
  }
  return undefined;
}

function RowBadge({ yours, isUser }: { yours: boolean; isUser: boolean }) {
  if (yours) {
    return <Badge tone="good" data-testid="yours">You</Badge>;
  }
  return isUser ? <Badge tone="plain" data-testid="user-badge">User</Badge> : null;
}

interface RowProps {
  row: IdentityRow;
  yours: boolean;
  isUser: boolean;
  chosen: boolean;
  intoName: string | undefined;
  journeyName: string | undefined;
  selection: Selection;
  selectable: boolean;
}

function Row({ row, yours, isUser, chosen, intoName, journeyName, selection, selectable }: RowProps) {
  const { identity, mark } = row;
  const label = identityLabel(identity);
  const named = identity.name !== undefined && identity.name !== null;
  const modified = (event: MouseEvent) => event.shiftKey || event.metaKey || event.ctrlKey;
  const pick = (event: MouseEvent) => {
    if (modified(event)) {
      selection.toggle(identity.key);
    } else {
      selection.pick(identity.key);
    }
  };
  const second = rowSecondLine(identity, mark, intoName, journeyName);
  return (
    <tr
      data-testid="identity"
      data-identity={identity.key}
      data-selected={chosen}
      data-diff={mark?.kind}
      onClick={(event) => {
        if (selectable && onRow(event)) {
          pick(event);
        }
      }}
    >
      <td className="pick">
        {selectable ? <PickBox className="pick-box" aria-label={`Select ${label}`} checked={chosen} onChange={() => { selection.toggle(identity.key); }} /> : null}
      </td>
      <td data-column="name">
        <span className="cell-first">
          {mark === undefined ? null : (
            <span className="layer-word" data-testid="row-diff" data-diff={mark.kind}>
              {mark.into === undefined ? DIFF_LABELS[mark.kind] : "Merged"}
            </span>
          )}
          {selectable ? (
            <Link
              to={pathTo("identity", { key: identity.key })}
              data-testid="identity-name"
              className={named ? undefined : "mono"}
              onClick={(event) => {
                // A modified click adds to the set, a plain one opens this identity alone; neither is left to the address, which may be this one already.
                event.preventDefault();
                event.stopPropagation();
                pick(event);
              }}
            >
              {label}
            </Link>
          ) : (
            <strong data-testid="identity-name" className={named ? undefined : "mono"}>{label}</strong>
          )}
          <RowBadge yours={yours} isUser={isUser} />
        </span>
        {second === undefined ? null : <span className="cell-second" data-testid={second.testId}>{second.text}</span>}
      </td>
      <td data-column="emails">
        <Emails identity={identity} />
      </td>
    </tr>
  );
}

/** What the inspector holds: Add's form, the one identity open, the several selected, or that the address names no identity. Nothing under a proposal's layer, whose rail is the inspector's. */
function InspectorOf({ deployment, selection, reviewing, adding, address }: { deployment: Deployment; selection: Selection; reviewing: boolean; adding: boolean; address: string | undefined }) {
  const { caller } = useCaller();
  const users = useUsers();
  const receipt = useReceipt();
  const merging = useMerge(receipt, selection);
  const yours = new Set(caller?.identities ?? []);
  const held = new Map(nameable(deployment, "global").map((identity) => [identity.key, identity]));
  const members = selection.members.map((key) => held.get(key)).filter((identity): identity is Identity => identity !== undefined);
  const references = useReferences(reviewing || adding ? [] : members.map((member) => member.key));
  const one = members.length === 1 ? members[0] : undefined;
  if (reviewing) {
    return null;
  }
  let focus = address;
  let panel: ReactNode = <NoSuchIdentity />;
  if (adding) {
    focus = "new-identity";
    panel = <NewIdentity deployment={deployment} />;
  } else if (one !== undefined) {
    focus = one.key;
    const isYours = yours.has(one.key);
    panel = (
      <OneIdentity
        identity={one}
        deployment={deployment}
        yours={isYours}
        isUser={isYours || users?.has(one.key) === true}
        reading={references.reading}
        held={references.held?.[one.key]}
        refresh={references.refresh}
        selection={selection}
      />
    );
  } else if (members.length > 1) {
    focus = members.map((member) => member.key).join(" ");
    panel = <SeveralIdentities members={members} deployment={deployment} yours={yours} reading={references.reading} refresh={references.refresh} selection={selection} receipt={receipt} merging={merging} />;
  }
  // The receipt is held here, not in the panel, so a merge's warnings outlive the panel it replaces.
  return focus === undefined ? null : (
    <Inspector focus={focus}>
      {panel}
      <Receipt receipt={receipt.receipt} />
    </Inspector>
  );
}

interface RowGroup {
  kind: "users" | "shared" | "local";
  label: string;
  rows: IdentityRow[];
}

/** C21: groups table rows into Users, Shared, and (only under a proposal layer) In one journey. */
function groupRows(rows: readonly IdentityRow[], users: ReadonlySet<string> | undefined, yours: ReadonlySet<string>): RowGroup[] {
  const userRows: IdentityRow[] = [];
  const sharedRows: IdentityRow[] = [];
  const localRows: IdentityRow[] = [];
  const byRowName = (left: IdentityRow, right: IdentityRow) =>
    identityLabel(left.identity).localeCompare(identityLabel(right.identity)) || left.identity.key.localeCompare(right.identity.key);
  for (const row of rows) {
    if (row.identity.journey != null) {
      localRows.push(row);
    } else if (yours.has(row.identity.key) || users?.has(row.identity.key) === true) {
      userRows.push(row);
    } else {
      sharedRows.push(row);
    }
  }
  const groups: RowGroup[] = [];
  if (userRows.length > 0) {
    groups.push({ kind: "users", label: "Users", rows: userRows.sort(byRowName) });
  }
  if (sharedRows.length > 0) {
    groups.push({ kind: "shared", label: "Shared", rows: sharedRows.sort(byRowName) });
  }
  if (localRows.length > 0) {
    groups.push({ kind: "local", label: "In one journey", rows: localRows.sort(byRowName) });
  }
  return groups;
}

/** The grouped table of `shown`, the identities the search keeps; under a layer its rows are marked and none can be selected. */
function IdentityTable({
  shown,
  names,
  journeyNames,
  selection,
  reviewing,
}: {
  shown: IdentityRow[];
  names: ReadonlyMap<string, string>;
  journeyNames: ReadonlyMap<string, string>;
  selection: Selection;
  reviewing: boolean;
}) {
  const { caller } = useCaller();
  const users = useUsers();
  const yours = new Set(caller?.identities ?? []);
  const groups = groupRows(shown, users, yours);
  return (
    <div className="index-table identities-table picks" data-testid="identity-list" data-selecting={selection.members.length > 0}>
      <table className="data" aria-label="Identities">
        <thead>
          <tr>
            <th scope="col" className="pick">
              <span className="visually-hidden">Select</span>
            </th>
            <th scope="col">Name</th>
            <th scope="col">Emails</th>
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.kind} data-testid={`identity-group-${group.kind}`}>
            <tr className="table-group-head">
              <th scope="rowgroup" colSpan={3}>
                <span className="label">{group.label}</span>{" "}
                <span className="mono muted small">{group.rows.length}</span>
              </th>
            </tr>
            {group.rows.map((row) => {
              const isYours = yours.has(row.identity.key);
              const isUser = row.identity.journey == null && (isYours || users?.has(row.identity.key) === true);
              const localJourney = row.identity.journey;
              return (
                <Row
                  key={row.identity.key}
                  row={row}
                  yours={isYours}
                  isUser={isUser}
                  chosen={selection.members.includes(row.identity.key)}
                  intoName={row.mark?.into === undefined ? undefined : names.get(row.mark.into)}
                  journeyName={localJourney == null ? undefined : journeyNames.get(localJourney)}
                  selection={selection}
                  selectable={!reviewing}
                />
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** The identities page: the global identities as they are, or, with a proposal's layer on, as it would leave them with every change marked. */
function IdentitiesPage({ deployment, rows }: { deployment: Deployment; rows: IdentityRow[] | undefined }) {
  const layer = useLayer();
  const reviewing = useReviewing() !== undefined;
  // Any proposal's layer leaves the page without a live write: the rail, not the inspector, speaks.
  const live = useWritable();
  const navigate = useNavigate();
  const adding = usePage()?.name === "newIdentity";
  const address = useParams()["key"];
  const local = live && address !== undefined ? (deployment.identities ?? []).find((each) => each.key === address && each.journey != null) : undefined;
  const effectiveAddress = local !== undefined ? undefined : address;
  useEffect(() => {
    if (local?.journey != null) {
      void navigate(pathTo("journeyPerson", { journey: local.journey, key: local.key }), { replace: true });
    }
  }, [local, navigate]);
  const selection = useSelection(live ? effectiveAddress : undefined, (key) => void navigate(key === undefined ? pathTo("identities") : pathTo("identity", { key })));
  const [search, setSearch] = useState("");
  useEscapeTo(!live || (effectiveAddress === undefined && !adding) ? undefined : pathTo("identities"));
  const global = nameable(deployment, "global");
  const listed: IdentityRow[] = rows === undefined ? byName(global).map((identity) => ({ identity, mark: undefined })) : globalIdentityRows(rows);
  const shown = listed.filter((row) => matches(row.identity, search));
  const after = reviewing ? listed.filter((row) => row.identity.journey == null && row.mark?.kind !== "removed").length : undefined;
  const hasLocal = listed.some((row) => row.identity.journey != null);
  const journeys = valueOf(useLive(hasLocal ? indexKey({}) : undefined, journeyIndex({})).view);
  const journeyNames = new Map((journeys ?? []).map((each) => [each.id, each.name]));
  const allNames = new Map((rows ?? listed).map((row) => [row.identity.key, identityLabel(row.identity)]));
  const add = (
    <Link className="button" to={pathTo("newIdentity")} data-testid="new-identity">
      Add
    </Link>
  );
  return (
    <section className="stack index-page" aria-label="Identities" data-testid="identities" data-revision={deployment.revision} data-layer={layer?.mode} data-rows-page tabIndex={-1}>
      <IndexHead title="Identities" action={live ? add : undefined}>
        <FilterSearch label="Search" placeholder="Name or email" value={search} onChange={setSearch} />
        <span className="index-count" data-testid="identities-count">{countWords({ total: global.length, shown: shown.length, after })}</span>
      </IndexHead>
      <Band />
      {listed.length === 0 ? (
        <IndexState kind="empty" action={!live ? undefined : <Link to={pathTo("newIdentity")}>Add an identity &rsaquo;</Link>} data-testid="identities-empty">
          No identities yet.
        </IndexState>
      ) : shown.length === 0 ? (
        <IndexState kind="empty" data-testid="identities-none-match">
          No identity matches that search.
        </IndexState>
      ) : (
        <IdentityTable shown={shown} names={allNames} journeyNames={journeyNames} selection={selection} reviewing={!live} />
      )}
      <InspectorOf deployment={deployment} selection={selection} reviewing={!live} adding={adding} address={effectiveAddress} />
    </section>
  );
}

/** Under the layer, the rows diffed (in the order the page lists them) and the rail beside them. */
function LayeredIdentities() {
  const layer = useLayer();
  const deployment = layer?.deployment;
  if (layer === undefined || deployment === undefined) {
    return null;
  }
  const rows = layer.mode === "reviewing" ? identityDiff(deployment.before, deployment.after) : undefined;
  return (
    <>
      <IdentitiesPage deployment={deployment.before} rows={rows} />
      {layer.review === undefined ? null : <Rail selected={undefined} />}
    </>
  );
}

export function Identities() {
  const { users } = useSession();
  const deployment = useDeployment();
  const proposal = useParams()["proposal"];
  useEffect(() => {
    users.send({ type: "refresh" });
  }, [users]);
  if (deployment === undefined) {
    return <p className="muted">Reading the identities...</p>;
  }
  return (
    <>
      {proposal === undefined ? <IdentitiesPage deployment={deployment} rows={undefined} /> : <DeploymentLayerHost proposal={proposal}>{() => <LayeredIdentities />}</DeploymentLayerHost>}
      <DestinationProposals destination="deployment" />
    </>
  );
}
