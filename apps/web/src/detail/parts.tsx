// The small pieces every node detail section is built from: a collapsible section (C8 shows
// everything, so most of it starts folded: progressive disclosure), a link to another node's
// detail, and a list of contributing nodes.
import { createContext, use, useState, type ComponentProps, type ReactNode } from "react";
import { Link } from "react-router";

import "./detail.css";
import { usePointRow } from "../canvas/pointed.tsx";
import { useNodeAddresses } from "../journeys/address.ts";
import { useUsers } from "../data/react.ts";
import { newIdentityKey } from "../people/model.ts";
import { NEW_PERSON, NewPersonFields, PeopleOptions } from "../people/PeoplePicker.tsx";
import { Markdown } from "../ui/markdown.tsx";
import { setFold, useFold } from "./folds.ts";
import { titleOf, type Ready } from "./model.ts";
import { assignOwner } from "../acting/acts.ts";
import { identityName } from "./sections.tsx";
import type { NodeWrite } from "./write.ts";
import { Badge, Button } from "../ui/kit.tsx";
import { Tip } from "../ui/Tip.tsx";

/** B2: an answer's rationale as the journey records it, rendered as markdown. */
export function Rationale({ text }: { text: string | undefined }) {
  return text === undefined ? null : (
    <div className="chain stack" data-testid="rationale">
      <span className="muted small">Why</span>
      <Markdown text={text} />
    </div>
  );
}

/**
 * A link to a node, by its title (whole in its tooltip while a narrow place cuts it). It opens the
 * node's detail beside the screen, keeping the view and what it shows, unless `to` says where
 * else. The title comes from the journey `view`, or from `title` where there is no journey view
 * (a route, an assistant reply); any other attribute goes to the link.
 */
export function NodeLink({ node, to, ...rest }: { node: string; to?: string } & ({ view: Ready; title?: undefined } | { view?: undefined; title: string }) & Omit<ComponentProps<typeof Link>, "to" | "title" | "children">) {
  const addresses = useNodeAddresses();
  const { view, title, ...link } = rest;
  const words = view === undefined ? title : titleOf(view, node);
  return (
    <Tip tip={words} kind="cut">
      <Link to={to ?? addresses.open(node)} data-node={node} {...link}>
        {words}
      </Link>
    </Tip>
  );
}

/**
 * One of a node's linked dates (C1): the other node as a link, and under it the relationship in words (the
 * sentence the canvas says on hover), so every row reads the same way whichever end the selected node is.
 */
export function LinkedDateRow({ node, link, relationship, words }: { node: ReactNode; link: string; relationship: string; words: string }) {
  // Pointing at the row (or focusing inside it) keeps its relationship's lines in ink on the canvas and steps the others back.
  const pointing = usePointRow({ kind: "date", id: relationship });
  return (
    <li data-node={link} {...pointing}>
      <span className="linked-date-node">{node}</span>
      <span className="linked-date-words">{words}</span>
    </li>
  );
}

/** Whether the panel starts every section folded, as a card does; `Section`'s `keep` opts one out. */
export const FoldedSections = createContext(false);

/**
 * One section of the panel: its heading, a one-line summary always shown, and the rest
 * behind it, open when `open` (the sections a person acts on first). A folded panel opens only
 * the sections that `keep` open, the ones its form needs in view. With a `fold` key the
 * viewer's own choice is remembered and wins over `open` (folds.ts), except in a folded panel.
 */
export function Section({
  title,
  summary,
  open = false,
  keep = false,
  changed = false,
  was,
  testId,
  fold,
  children,
}: {
  title: string;
  summary?: ReactNode;
  open?: boolean;
  keep?: boolean;
  changed?: boolean;
  was?: ReactNode;
  testId: string;
  fold?: string | undefined;
  children?: ReactNode;
}) {
  const folded = use(FoldedSections) && !keep;
  // A card starts calm whatever the inspector remembers, and its own toggles are not remembered.
  // A changed fold under a proposal starts open while staying synced with fold state (e.g. canvas date lines).
  const remembered = folded ? undefined : fold;
  const shown = useFold(remembered, (open || changed) && !folded);
  return (
    <details
      className="detail-section"
      open={shown}
      data-testid={testId}
      data-changed={changed ? "true" : undefined}
      onToggle={(event) => {
        // Only a person's click is a choice: setting `open` here fires a toggle too.
        if (remembered !== undefined && event.currentTarget.open !== shown) {
          setFold(remembered, event.currentTarget.open);
        }
      }}
    >
      <summary>
        <span className="detail-section-title">{title}</span>
        {changed ? (
          <Badge tone="warn" data-testid="fold-changed">
            Changed
          </Badge>
        ) : null}
        {summary === undefined || summary === "0" ? null : <span className="muted small"> {summary}</span>}
      </summary>
      <div className="stack detail-section-body">
        {children}
        {was == null ? null : (
          <div className="detail-was stack" data-testid="fold-was">
            <span className="detail-was-label muted small">Was</span>
            {was}
          </div>
        )}
      </div>
    </details>
  );
}

/** Contributing nodes and what each adds (Priority: gravity and unlocks). */
export function Contributions({
  view,
  entries,
  testId,
}: {
  view: Ready;
  entries: { node: string; score: number; other_owner?: boolean }[];
  testId: string;
}) {
  if (entries.length === 0) {
    return <span className="muted small">None.</span>;
  }
  return (
    <ul className="detail-list" data-testid={testId}>
      {entries.map((entry) => (
        <li key={entry.node}>
          <NodeLink view={view} node={entry.node} /> <span className="muted small">+{entry.score.toFixed(2)}</span>
        </li>
      ))}
    </ul>
  );
}

/** E6, E8: the people this journey can name, grouped Users -> Shared -> Only in this journey. */
export function IdentityOptions({ view }: { view: Ready }) {
  const users = useUsers();
  return (
    <PeopleOptions
      deployment={view.inputs.deployment}
      naming={{ journey: view.journey.header.id }}
      users={users}
      labelOf={(each) => identityName(view, each.key)}
    />
  );
}

function NewOwnerStrip({
  select,
  name,
  share,
  disabled,
  onName,
  onShare,
  onAssign,
  onCancel,
}: {
  select: ReactNode;
  name: string;
  share: boolean;
  disabled: boolean;
  onName: (text: string) => void;
  onShare: (share: boolean) => void;
  onAssign: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="stack" data-testid="assign-new-person">
      {select}
      <NewPersonFields name={name} share={share} onName={onName} onShare={onShare} disabled={disabled} />
      <span className="row">
        <Button primary disabled={disabled || name.trim() === ""} onClick={onAssign}>
          Assign
        </Button>
        <Button disabled={disabled} onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </div>
  );
}

/** D2, E1, E8: make a person the node's owner by choosing them, or create someone new inline and assign them in one patch. */
export function OwnerSelect({ view, write, node, placeholder, className, testId }: { view: Ready; write: NodeWrite; node: string; placeholder: string; className?: string; testId?: string }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [share, setShare] = useState(false);
  if (!write.writable) {
    return null;
  }
  const reset = () => { setCreating(false); setName(""); setShare(false); };
  const assignNew = async () => {
    const trimmed = name.trim();
    if (trimmed === "" || write.disabled) {
      return;
    }
    const key = newIdentityKey();
    const created = { key, name: trimmed, ...(share ? {} : { journey: view.journey.header.id }) };
    if (await write.run([{ op: "create_identity", identity: created }, assignOwner(node, key)])) {
      reset();
    }
  };
  const select = (
    <select
      className={className}
      aria-label="Assign owner"
      data-testid={testId}
      disabled={write.disabled}
      value={creating ? NEW_PERSON : ""}
      onChange={(event) => {
        const next = event.target.value;
        if (next === NEW_PERSON) {
          setCreating(true);
        } else if (next !== "") {
          reset();
          void write.run([assignOwner(node, next)]);
        } else {
          reset();
        }
      }}
    >
      <option value="">{placeholder}</option>
      <IdentityOptions view={view} />
      <option value={NEW_PERSON}>Someone new...</option>
    </select>
  );
  return creating ? (
    <NewOwnerStrip select={select} name={name} share={share} disabled={write.disabled} onName={setName} onShare={setShare} onAssign={() => void assignNew()} onCancel={reset} />
  ) : (
    select
  );
}
