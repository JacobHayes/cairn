// A journey's name, description and owners (`edit_journey`), and a route's name and description
// (`edit_route`), each edited as one patch, the form a draft kept across reloads until it is sent
// (ARCHITECTURE, Web UI).
import { basisOf, domainOf, type Authored } from "../authoring/target.ts";
import { useAuthorWrite } from "../authoring/write.ts";
import type { Ready } from "../detail/model.ts";
import { useFormDraft } from "../detail/write.ts";
import { RejectionView } from "../screens/RejectionView.tsx";
import { WriteStatus } from "../screens/WriteStatus.tsx";
import { useScreenWrite } from "../screens/write.ts";
import { Button, Input } from "../ui/kit.tsx";
import { OwnersField } from "./OwnersField.tsx";

interface RouteHeaderDraft {
  name: string;
  description: string;
}

interface HeaderDraft {
  name: string;
  description: string;
  owners: string[];
}

/** Edit mode's name, description and owners (edit mode is offered only where the page offers writes): a button that opens the form, which closes again once saved or cancelled. */
export function HeaderEditor({ ready }: { ready: Ready }) {
  const { header, revision } = ready.journey;
  const seen = { base: revision, deployment: ready.key.deployment_revision };
  const write = useScreenWrite(`journey-header:${header.id}`, header.name);
  const form = useFormDraft<HeaderDraft>(header.id, "journey", "header");
  const start = { name: header.name, description: header.description ?? "", owners: [...(header.owners ?? [])] };
  if (form.draft === undefined) {
    return (
      <span className="row">
        <Button disabled={write.disabled} onClick={() => { form.open(start, seen); }}>
          Edit the name, description and owners
        </Button>
      </span>
    );
  }
  const { base, deployment } = form.draft;
  const value = form.draft.value;
  const save = async () => {
    const description = value.description.trim();
    const mutation = { op: "edit_journey" as const, name: value.name.trim(), ...(description === "" ? {} : { description }), owners: value.owners };
    if (await write.run({ target: { journey: header.id }, baseRevision: base, deploymentRevision: deployment, mutations: [mutation] })) {
      form.close();
    }
  };
  return (
    <div className="stack" data-testid="header-editor">
      <label className="label" htmlFor="header-name">Name</label>
      <Input id="header-name" value={value.name} onChange={(event) => { form.change({ ...value, name: event.target.value }); }} />
      <label className="label" htmlFor="header-description">Description</label>
      <textarea id="header-description" value={value.description} onChange={(event) => { form.change({ ...value, description: event.target.value }); }} />
      <OwnersField label="label" naming={{ journey: header.id }} owners={value.owners} onChange={(owners) => { form.change({ ...value, owners }); }} />
      <span className="row">
        <Button primary disabled={write.disabled || value.name.trim() === ""} onClick={() => void save()}>Save</Button>
        <Button onClick={() => { form.close(); write.dismiss(); }}>Cancel</Button>
      </span>
      {write.rejection === undefined ? (
        <WriteStatus view={write.status} />
      ) : (
        <RejectionView rejection={write.rejection} onDismiss={() => { form.open(value, seen); write.dismiss(); }} />
      )}
    </div>
  );
}

/** A route's name and description, edited as one patch (`edit_route`): in edit mode, in the band; the edit collects in the route's proposal like any other. */
export function RouteHeaderEditor({ authored }: { authored: Authored }) {
  const id = "route" in authored.target ? authored.target.route : "";
  const header = authored.route?.header;
  const write = useAuthorWrite(authored, `route-header:${id}`);
  const form = useFormDraft<RouteHeaderDraft>(domainOf(authored), "route", "header");
  const basis = basisOf(authored);
  const seen = { base: basis.revision, deployment: authored.deploymentRevision, ...(basis.proposal === undefined ? {} : { proposal: basis.proposal }) };
  if (header === undefined) {
    return null;
  }
  if (form.draft === undefined) {
    return (
      <span className="row">
        <Button disabled={write.disabled} onClick={() => { form.open({ name: header.name, description: header.description ?? "" }, seen); }}>
          Edit the name and description
        </Button>
      </span>
    );
  }
  const value = form.draft.value;
  const save = async () => {
    const description = value.description.trim();
    const mutation = { op: "edit_route" as const, name: value.name.trim(), ...(description === "" ? {} : { description }) };
    const opened = form.draft ?? seen;
    if (await write.run([mutation], { revision: opened.base, ...(opened.proposal === undefined ? {} : { proposal: opened.proposal }) })) {
      form.close();
    }
  };
  return (
    <div className="stack" data-testid="header-editor">
      <label className="label" htmlFor="header-name">Name</label>
      <Input id="header-name" value={value.name} onChange={(event) => { form.change({ ...value, name: event.target.value }); }} />
      <label className="label" htmlFor="header-description">Description</label>
      <textarea id="header-description" value={value.description} onChange={(event) => { form.change({ ...value, description: event.target.value }); }} />
      <span className="row">
        <Button primary disabled={write.disabled || value.name.trim() === ""} onClick={() => void save()}>Save</Button>
        <Button onClick={() => { form.close(); write.dismiss(); }}>Cancel</Button>
      </span>
      {write.failed === undefined ? <WriteStatus view={write.status} /> : <RejectionView rejection={write.failed.rejection} onDismiss={() => { write.dismiss(); }} />}
    </div>
  );
}
