// C21, E8: a journey's own people (identities with `journey === this journey`), listed on the
// Journey Card and Summary's About card and managed in place inside the journey's inspector:
// add, edit, share across journeys, merge into any person this journey can name, and delete.
import { Link, useLocation, useNavigate } from "react-router";

import { RowsPanel, type PanelRow } from "../acting/RowsPanel.tsx";
import { pathTo } from "../address.ts";
import { useDraft } from "../data/drafts.ts";
import type { Deployment } from "../data/host.ts";
import { useSession } from "../data/react.ts";
import type { Ready } from "../detail/model.ts";
import { NodeLink, Section } from "../detail/parts.tsx";
import { kindTitle, resolveIdentity } from "../detail/sections.tsx";
import { editOf, NewIdentity, type IdentityDraft } from "../people/IdentityForm.tsx";
import { DeleteIdentities, EditIdentity, Emails, emailsShown, MergeInto, type Receipted } from "../people/IdentityPanels.tsx";
import { identityLabel } from "../people/label.ts";
import { aliasesOf, type Identity } from "../people/model.ts";
import { identityActions, useReferences } from "../people/references.ts";
import { journeyPeople } from "../people/scope.ts";
import { identityDiff, useLayer, type IdentityRow } from "../proposals/layer.ts";
import { DIFF_LABELS } from "../proposals/model.ts";
import { RejectionView } from "../screens/RejectionView.tsx";
import { useWritable } from "../screens/writable.ts";
import { useScreenWrite } from "../screens/write.ts";
import { WriteStatus } from "../screens/WriteStatus.tsx";
import { useEscapeTo } from "../shell/useEscapeTo.ts";
import { Button } from "../ui/kit.tsx";
import { Receipt, useReceipt } from "../ui/Receipt.tsx";
import { plural } from "../ui/words.ts";
import { journeyPeoplePath, useNodeAddresses } from "./address.ts";

/** Local people rows for a journey, including diff marks when a proposal layer is active. */
function localPeopleRows(ready: Ready, layer: ReturnType<typeof useLayer>): IdentityRow[] {
  const journey = ready.journey.header.id;
  if (layer?.deployment !== undefined) {
    return identityDiff(layer.deployment.before, layer.deployment.after).filter((row) => row.identity.journey === journey);
  }
  return journeyPeople(ready.inputs.deployment, journey).map((identity) => ({ identity, mark: undefined }));
}

function PersonRowText({ identity, link }: { identity: Identity; link: string | undefined }) {
  const label = identityLabel(identity);
  const firstEmail = emailsShown(identity)[0];
  return (
    <>
      {link === undefined ? (
        <span data-testid="journey-person-name" data-identity={identity.key}>{label}</span>
      ) : (
        <Link to={link} data-testid="journey-person-link" data-identity={identity.key}>{label}</Link>
      )}
      {firstEmail === undefined ? null : (
        <>
          {" "}
          <span className="mono muted small">{firstEmail}</span>
        </>
      )}
    </>
  );
}

/** C21: the "People in this journey" fold on JourneyCard; absent only when non-writable and empty. */
export function JourneyPeopleFold({ ready }: { ready: Ready }) {
  const { search } = useLocation();
  const layer = useLayer();
  const writable = useWritable(ready);
  const journey = ready.journey.header.id;
  const rows = localPeopleRows(ready, layer);
  if (!writable && rows.length === 0) {
    return null;
  }
  return (
    <Section title="People in this journey" summary={String(rows.length)} testId="card-people">
      {rows.length === 0 ? (
        <span className="muted">No people only in this journey.</span>
      ) : (
        <ul className="detail-list">
          {rows.map(({ identity, mark }) => (
            <li key={identity.key} data-testid="journey-person-row" data-identity={identity.key} data-diff={mark?.kind}>
              {mark === undefined ? null : (
                <>
                  <span className="layer-word" data-testid="row-diff" data-diff={mark.kind}>{DIFF_LABELS[mark.kind]}</span>{" "}
                </>
              )}
              <PersonRowText identity={identity} link={layer === undefined ? journeyPeoplePath(journey, identity.key, search) : undefined} />
            </li>
          ))}
        </ul>
      )}
      {writable ? (
        <span className="row">
          <Link className="button" to={journeyPeoplePath(journey, undefined, search)} data-testid="add-journey-person">
            Add person
          </Link>
        </span>
      ) : null}
    </Section>
  );
}

/** C21: compact "People only in this journey" list on Summary's About card; absent only when non-writable and empty. */
export function SummaryJourneyPeople({ ready }: { ready: Ready }) {
  const { search } = useLocation();
  const writable = useWritable(ready);
  const journey = ready.journey.header.id;
  const people = journeyPeople(ready.inputs.deployment, journey);
  if (!writable && people.length === 0) {
    return null;
  }
  return (
    <div className="stack" data-testid="summary-people">
      <div className="row">
        <span className="muted small">People only in this journey</span>
        <span className="spacer" />
        {writable ? (
          <Link to={journeyPeoplePath(journey, undefined, search)} data-testid="summary-add-person">
            Add person
          </Link>
        ) : null}
      </div>
      {people.length === 0 ? null : (
        <ul className="detail-list">
          {people.map((person) => (
            <li key={person.key} data-testid="summary-person-row" data-identity={person.key}>
              <PersonRowText identity={person} link={journeyPeoplePath(journey, person.key, search)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Nodes and roles in this journey that reference `identityKey`, derived locally from `ready`. */
function namedOnRows(ready: Ready, identityKey: string): { journeyOwner: boolean; nodes: { key: string; roles: string[] }[] } {
  const journeyOwner = (ready.journey.header.owners ?? []).some((id) => resolveIdentity(ready, id) === identityKey);
  const answers = ready.journey.graph.state?.answers;
  const nodes: { key: string; roles: string[] }[] = [];
  for (const node of ready.journey.graph.nodes ?? []) {
    const roles: string[] = [];
    const participations = ready.derived.nodes[node.key]?.participations ?? {};
    for (const [kind, part] of Object.entries(participations)) {
      if (part.identities.some((id) => resolveIdentity(ready, id) === identityKey)) {
        roles.push(kindTitle(ready, kind));
      }
    }
    const answer = answers?.[node.key];
    if (
      answer !== undefined &&
      (("identity" in answer && resolveIdentity(ready, answer.identity) === identityKey) ||
        ("identity_list" in answer && answer.identity_list.some((id) => resolveIdentity(ready, id) === identityKey)))
    ) {
      roles.push("Answer");
    }
    if (roles.length > 0) {
      nodes.push({ key: node.key, roles });
    }
  }
  return { journeyOwner, nodes };
}

function NamedOn({ ready, identityKey }: { ready: Ready; identityKey: string }) {
  const { journeyOwner, nodes } = namedOnRows(ready, identityKey);
  if (!journeyOwner && nodes.length === 0) {
    return null;
  }
  const rows: PanelRow[] = nodes.map(({ key, roles }) => ({
    key,
    render: () => (
      <li className="node-row" data-row data-testid="named-on-node" data-node={key}>
        <div className="node-row-main">
          <span className="node-row-text">
            <NodeLink view={ready} node={key} className="node-title" data-row-title />
            <span className="node-fact muted">{roles.join(", ")}</span>
          </span>
        </div>
      </li>
    ),
  }));
  return (
    <div className="stack" data-testid="person-named-on">
      {journeyOwner ? <span className="muted small">Journey owner</span> : null}
      {rows.length === 0 ? null : <RowsPanel title="Named on" testId="person-named-on-rows" rows={rows} />}
    </div>
  );
}

/** C21: promote a journey-only person to shared across all journeys. */
function ShareAcrossJourneys({ identity, deployment, onShared }: { identity: Identity; deployment: Deployment; onShared: () => void }) {
  const { toasts } = useSession();
  const label = identityLabel(identity);
  const shareWrite = useScreenWrite(`identity-share:${identity.key}`, label);
  const share = async () => {
    const shared: Identity = { ...identity };
    delete shared.journey;
    if (await shareWrite.run({ target: "deployment", baseRevision: deployment.revision, mutations: [{ op: "edit_identity", identity: shared }] })) {
      onShared();
      toasts.send({ type: "show", text: `Shared ${label} across journeys`, tone: "confirm" });
    }
  };
  return (
    <div className="stack">
      <span className="row">
        <Button data-testid="share-across-journeys" disabled={shareWrite.disabled} onClick={() => void share()}>
          Share across journeys
        </Button>
      </span>
      {shareWrite.rejection === undefined ? <WriteStatus view={shareWrite.status} /> : <RejectionView rejection={shareWrite.rejection} onDismiss={shareWrite.dismiss} />}
    </div>
  );
}

function JourneyPersonDetail({ ready, person, receipt }: { ready: Ready; person: Identity; receipt: Receipted }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const addresses = useNodeAddresses();
  const { toasts } = useSession();
  const writable = useWritable(ready);
  const deployment = ready.inputs.deployment;
  const journey = ready.journey.header.id;
  const [draft, setDraft] = useDraft<IdentityDraft>(`identity-edit:${person.key}`);
  const label = identityLabel(person);
  const write = useScreenWrite(`identity:${person.key}`, label);
  const aliases = aliasesOf(deployment, person.key);
  const references = useReferences(writable ? [person.key] : []);
  const actions = identityActions([person.key], references.reading);
  const close = () => { void navigate(addresses.close(), { replace: true }); };
  const handleMerged = (survivor: string) => {
    const kept = (deployment.identities ?? []).find((each) => each.key === survivor);
    toasts.send({ type: "show", text: `Merged ${label} into ${kept === undefined ? "another person" : identityLabel(kept)}`, tone: "confirm" });
    if (kept?.journey === journey) {
      void navigate(journeyPeoplePath(journey, survivor, search), { replace: true });
    } else {
      close();
    }
  };
  return (
    <div className="detail-panel panel stack" data-testid="journey-person-detail" data-identity={person.key}>
      <div className="stack detail-head">
        <div className="row detail-band">
          <span className="label">Person</span>
          <span className="spacer" />
          <Link to={addresses.close()} className="muted small" data-testid="close-person">Done</Link>
        </div>
        <h2 data-testid="detail-title" className={person.name === undefined || person.name === null ? "mono" : undefined}>{label}</h2>
        <span className="muted small" data-testid="identity-scope">Only in this journey</span>
        {draft === undefined ? (
          <>
            <Emails identity={person} />
            {aliases.length === 0 ? null : <span className="muted" data-testid="aliases">Merged from {plural(aliases.length, "other identity", "other identities")}</span>}
            {writable ? <span className="row"><Button disabled={write.disabled} onClick={() => { setDraft(editOf(person, deployment)); }}>Edit</Button></span> : null}
          </>
        ) : (
          <EditIdentity identity={person} deployment={deployment} draft={draft} setDraft={setDraft} write={write} />
        )}
      </div>
      {writable ? <ShareAcrossJourneys identity={person} deployment={deployment} onShared={close} /> : null}
      <NamedOn ready={ready} identityKey={person.key} />
      {writable ? <MergeInto identity={person} deployment={deployment} naming={{ journey }} receipt={receipt} onMerged={handleMerged} /> : null}
      {writable ? <DeleteIdentities members={[person]} deletion={actions.delete} labels={{ [person.key]: label }} refresh={references.refresh} onDeleted={close} deployment={deployment} /> : null}
    </div>
  );
}

function ReadOnlyPeopleList({ people, journey, search, close }: { people: readonly Identity[]; journey: string; search: string; close: string }) {
  return (
    <div className="detail-panel panel stack" data-testid="journey-people-panel">
      <div className="row detail-band">
        <span className="label">People in this journey</span>
        <span className="spacer" />
        <Link to={close} className="muted small">Done</Link>
      </div>
      {people.length === 0 ? (
        <p className="muted">No people only in this journey.</p>
      ) : (
        <ul className="detail-list">
          {people.map((person) => (
            <li key={person.key}>
              <PersonRowText identity={person} link={journeyPeoplePath(journey, person.key, search)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PersonOutsideJourney({ person, close }: { person: Identity | undefined; close: string }) {
  if (person === undefined) {
    return (
      <div className="detail-panel panel stack" data-testid="journey-person-gone">
        <p>That person is not here any more. They may have been deleted, or merged into another.</p>
        <Link to={close}>Back to the journey</Link>
      </div>
    );
  }
  return (
    <div className="detail-panel panel stack" data-testid="journey-person-shared">
      <h2>{identityLabel(person)}</h2>
      <p className="muted">{person.journey == null ? "This person is shared across all journeys." : "This person belongs to another journey."}</p>
      <span className="row">
        {person.journey == null ? <Link to={pathTo("identity", { key: person.key })}>Open on Identities</Link> : null}
        <Link to={close}>Back to the journey</Link>
      </span>
    </div>
  );
}

/** C21: the Journey People inspector panel — add a local person (`/people`) or manage one (`/people/:key`). */
export function JourneyPeoplePanel({ ready, personKey }: { ready: Ready; personKey: string | undefined }) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const addresses = useNodeAddresses();
  const receipt = useReceipt();
  const writable = useWritable(ready);
  const deployment = ready.inputs.deployment;
  const journey = ready.journey.header.id;
  useEscapeTo(addresses.close());

  if (personKey === undefined) {
    return !writable ? (
      <ReadOnlyPeopleList people={journeyPeople(deployment, journey)} journey={journey} search={search} close={addresses.close()} />
    ) : (
      <>
        <NewIdentity
          deployment={deployment}
          journey={journey}
          onCreated={(key) => { void navigate(journeyPeoplePath(journey, key, search), { replace: true }); }}
          onCancel={() => { void navigate(addresses.close()); }}
        />
        <Receipt receipt={receipt.receipt} />
      </>
    );
  }

  const person = (deployment.identities ?? []).find((each) => each.key === personKey);
  if (person === undefined || person.journey !== journey) {
    return <PersonOutsideJourney person={person} close={addresses.close()} />;
  }
  return (
    <>
      <JourneyPersonDetail key={person.key} ready={ready} person={person} receipt={receipt} />
      <Receipt receipt={receipt.receipt} />
    </>
  );
}
