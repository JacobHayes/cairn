// The fields of a node form, grouped as a kind has them (A1a): the shared ones, work's
// estimate and flags, a decision's prompt, answer type, choices, and what it fills or pins,
// a milestone's flags, and a stage's bounds. Each field shows what stops it being sent and
// what the engine said about it, at the field (A15).
import { useState } from "react";

import { ANSWER_TYPES, DEFAULT_WEIGHT, type Schema } from "@cairn/client";

import { useRouteLookup, useRouteOffers } from "../insert/read.ts";
import { choiceId, choiceLabel, type Choice } from "../status/answer.ts";
import { Button, Input } from "../ui/kit.tsx";
import { fieldsOf, type FormField, type NodeDraft } from "./fields.ts";
import { childrenOf, nodesFor, rolesForFill, type AnswerType, type NodeKind, type Role, type Tree } from "./graph.ts";
import { slugOf, uniqueId } from "./keys.ts";
import { FieldBox, Picker, type FieldNotes } from "./parts.tsx";

/** The text of a new checklist item as typed, set as typed, and `add` to change the draft and clear the text in one step. */
export interface NewItem {
  value: string;
  set: (value: string) => void;
  add: (next: Partial<NodeDraft>) => void;
}

/** What every field group is handed. */
export interface FieldsProps {
  kind: NodeKind;
  nodeKey: string;
  draft: NodeDraft;
  change: (next: Partial<NodeDraft>) => void;
  notes: (field: FormField) => FieldNotes;
  tree: Tree;
  roles: readonly Role[];
  /** A journey's form: the saved items of this node that carry a tick, whose ids a new item never takes, so it never inherits the tick. */
  ticked?: readonly Schema<"ChecklistItem">[];
  /** The checklist's new-item text, kept with the form's draft so a reload does not lose it. */
  newItem: NewItem;
  /** True when editing a journey node (omits route-only fields such as `includes`). */
  journey?: boolean;
  /** Route id currently being edited, excluded from the `includes` picker so a route does not offer itself. */
  currentRoute?: string | undefined;
}

const ANSWER_TYPE_WORDS: Record<AnswerType, string> = {
  boolean: "Yes or no",
  single_choice: "One choice",
  multi_choice: "Several choices",
  text: "Text",
  date: "A date",
  days: "A number of days",
  identity: "A person or team",
  identity_list: "People or teams",
};
const ANSWER_TYPE_OPTIONS = ANSWER_TYPES.map((value) => ({ value, label: ANSWER_TYPE_WORDS[value] }));

/** Whether the kind (and answer type) has `field`, so its control is offered (A1a, A21). */
export function has(props: Pick<FieldsProps, "kind" | "draft" | "journey">, field: FormField): boolean {
  return fieldsOf(props.kind, props.draft.answer_type, { journey: props.journey }).includes(field);
}

function Text({ props, field, label, area = false }: { props: FieldsProps; field: "id" | "title" | "description" | "prompt" | "help"; label: string; area?: boolean }) {
  const value = props.draft[field];
  const onChange = (next: string) => {
    props.change({ [field]: next });
  };
  return (
    <FieldBox label={label} place={field} notes={props.notes(field)}>
      {area ? (
        <textarea aria-label={label} value={value} onChange={(event) => { onChange(event.target.value); }} />
      ) : (
        <Input aria-label={label} value={value} onChange={(event) => { onChange(event.target.value); }} />
      )}
    </FieldBox>
  );
}

function Days({ props, field, label, hint }: { props: FieldsProps; field: "weight" | "estimate"; label: string; hint: string }) {
  return (
    <FieldBox label={label} place={field} notes={props.notes(field)}>
      <Input type="number" min={0} aria-label={label} placeholder={hint} value={props.draft[field]} onChange={(event) => { props.change({ [field]: event.target.value }); }} />
    </FieldBox>
  );
}

function Flag({ props, field, label }: { props: FieldsProps; field: "requires_artifact" | "requires_note" | "requires_checklist" | "placeholder" | "final" | "auto_done"; label: string }) {
  return (
    <FieldBox label="" place={field} notes={props.notes(field)}>
      <label className="row">
        <input type="checkbox" aria-label={label} checked={props.draft[field]} onChange={(event) => { props.change({ [field]: event.target.checked }); }} />
        {label}
      </label>
    </FieldBox>
  );
}

/** What every node is (A1a): title, id, description, and a milestone's own flags. */
export function BasicsFields({ props }: { props: FieldsProps }) {
  return (
    <>
      <Text props={props} field="title" label="Title" />
      <Text props={props} field="id" label="Id" />
      <Text props={props} field="description" label="Description" area />
      {has(props, "final") ? <Flag props={props} field="final" label="The final milestone" /> : null}
      {has(props, "auto_done") ? <Flag props={props} field="auto_done" label="Marks itself done on its date" /> : null}
    </>
  );
}

/** A21: a route group's included route, disabled while the group holds children of its own. */
export function IncludeFields({ props }: { props: FieldsProps }) {
  const { offers } = useRouteOffers();
  const lookup = useRouteLookup();
  if (!has(props, "includes")) {
    return null;
  }
  const hasChildren = childrenOf(props.tree, props.nodeKey).length > 0;
  const options = offers
    .filter((offer) => offer.id !== props.currentRoute)
    .map((offer) => ({ value: offer.id, label: offer.name }));
  if (props.draft.includes !== "" && !options.some((option) => option.value === props.draft.includes)) {
    const found = lookup(props.draft.includes);
    const label = found === undefined ? props.draft.includes : found === "gone" ? `${props.draft.includes} (deleted)` : `${found.name} (retired)`;
    options.unshift({ value: props.draft.includes, label });
  }
  return (
    <FieldBox label="Includes a route" place="includes" notes={props.notes("includes")}>
      <Picker
        aria-label="Includes a route"
        value={props.draft.includes}
        none="Nothing"
        disabled={hasChildren}
        options={options}
        onChange={(event) => { props.change({ includes: event.target.value }); }}
      />
      {hasChildren ? (
        <span className="muted small" data-testid="includes-hint">
          Only an empty group can include a route
        </span>
      ) : null}
    </FieldBox>
  );
}

/** Weight on every kind, and work's estimate (A9). */
export function WeightFields({ props }: { props: FieldsProps }) {
  return (
    <>
      <Days props={props} field="weight" label="Weight" hint={`${String(DEFAULT_WEIGHT[props.kind])} (the default)`} />
      {has(props, "estimate") ? <Days props={props} field="estimate" label="Estimate (days)" hint="none" /> : null}
    </>
  );
}

/** What work needs before it is done, and the placeholder mark (A16). */
export function CompletionFields({ props }: { props: FieldsProps }) {
  return (
    <>
      {has(props, "checklist") ? <ChecklistEditor props={props} /> : null}
      {has(props, "requires_artifact") ? <Flag props={props} field="requires_artifact" label="Requires an artifact before done" /> : null}
      {has(props, "requires_note") ? <Flag props={props} field="requires_note" label="Requires a note before done" /> : null}
      {has(props, "placeholder") ? <Flag props={props} field="placeholder" label="Placeholder: each journey breaks it down" /> : null}
    </>
  );
}

/** G5: a work node's checklist: the flag that makes every item a condition of done, the items in order (each keeps its id when moved or retitled, so its tick stays), and a new one. */
export function ChecklistEditor({ props, flag = true }: { props: FieldsProps; flag?: boolean }) {
  const items = props.draft.checklist;
  const set = (next: Schema<"ChecklistItem">[]) => {
    props.change({ checklist: next });
  };
  const move = (at: number, by: number) => {
    const next = [...items];
    const [item] = next.splice(at, 1);
    if (item !== undefined) {
      next.splice(at + by, 0, item);
      set(next);
    }
  };
  const pending = props.newItem;
  // Marking a ticked item for a person clears its tick when saved: the one consequence the box does not show.
  const ticks = new Map((props.ticked ?? []).map((item) => [item.id, item]));
  return (
    <FieldBox label="Checklist" place="checklist" notes={props.notes("checklist")}>
      {flag ? <Flag props={props} field="requires_checklist" label="Requires all items ticked before done" /> : null}
      {items.length === 0 ? <span className="muted small">With no items, this requires nothing.</span> : null}
      {items.map((item, at) => (
        <span key={item.id} className="items-row" data-testid="checklist-item-edit" data-item={item.id}>
          <Input aria-label="Item title" value={item.title} onChange={(event) => { set(items.map((each, index) => (index === at ? { ...each, title: event.target.value } : each))); }} />
          {at === 0 ? null : (
            <Button className="items-move items-up" aria-label={`Move ${item.title} up`} onClick={() => { move(at, -1); }}>
              {"\u2191"}
            </Button>
          )}
          {at === items.length - 1 ? null : (
            <Button className="items-move items-down" aria-label={`Move ${item.title} down`} onClick={() => { move(at, 1); }}>
              {"\u2193"}
            </Button>
          )}
          <Button className="items-move items-remove" aria-label={`Remove the item ${item.title}`} onClick={() => { set(items.filter((_, index) => index !== at)); }}>
            {"\u00d7"}
          </Button>
          <label className="row items-person">
            <input
              type="checkbox"
              aria-label={`Only a person ticks ${item.title}`}
              checked={item.by_person === true}
              onChange={(event) => { set(items.map((each, index) => (index === at ? withPerson(each, event.target.checked) : each))); }}
            />
            Only a person ticks it
          </label>
          {item.by_person === true && ticks.get(item.id)?.by_person !== true && ticks.has(item.id) ? <span className="muted small items-person">Saving clears this item's tick; a person ticks it again.</span> : null}
        </span>
      ))}
      <AddItem items={items} reserved={(props.ticked ?? []).map((item) => item.id)} pending={pending} onAdd={(item) => { pending.add({ checklist: [...items, item] }); }} />
    </FieldBox>
  );
}

/** G5: the item with the mark set or cleared; a cleared mark leaves the field out, as a stored item does. */
function withPerson(item: Schema<"ChecklistItem">, byPerson: boolean): Schema<"ChecklistItem"> {
  return byPerson ? { ...item, by_person: true } : { id: item.id, title: item.title };
}

/** The item that `title` typed in the new-item field becomes: titled as typed, with an id no item of the list or reserved has; none while the field is empty. */
export function typedItem(items: readonly Schema<"ChecklistItem">[], reserved: readonly string[], title: string): Schema<"ChecklistItem"> | undefined {
  const trimmed = title.trim();
  // A removed item's id stays taken until saved, so a new item never inherits its tick.
  return trimmed === "" ? undefined : { id: uniqueId(slugOf(trimmed, "item"), new Set([...items.map((item) => item.id), ...reserved])), title: trimmed };
}

/** A new item, added to the draft only: on its button, on Enter, and on leaving the field, so text typed and not added is never dropped by Save. */
function AddItem({ items, reserved, pending, onAdd }: { items: readonly Schema<"ChecklistItem">[]; reserved: readonly string[]; pending: NewItem; onAdd: (item: Schema<"ChecklistItem">) => void }) {
  const title = pending.value;
  const setTitle = pending.set;
  const add = () => {
    const item = typedItem(items, reserved, title);
    if (item !== undefined) {
      onAdd(item);
    }
  };
  return (
    <label className="stack">
      <span className="label">New item</span>
      <span className="stack items-add">
        <Input
          aria-label="New item"
          placeholder="A new item"
          value={title}
          onChange={(event) => { setTitle(event.target.value); }}
          onBlur={add}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <Button disabled={title.trim() === ""} onClick={add}>Add the item</Button>
      </span>
    </label>
  );
}

/** A4: a choice decision's choices, each an id and a label. */
export function ChoicesEditor({ props }: { props: FieldsProps }) {
  const choices = props.draft.choices;
  const set = (next: Choice[]) => {
    props.change({ choices: next });
  };
  const label = (choice: Choice, title: string): Choice => (title.trim() === "" || title === choiceId(choice) ? choiceId(choice) : { id: choiceId(choice), title });
  return (
    <FieldBox label="Choices" place="choices" notes={props.notes("choices")}>
      {choices.map((choice, at) => (
        <span key={at} className="row" data-testid="choice">
          <Input aria-label="Choice label" value={choiceLabel(choice)} onChange={(event) => { set(choices.map((each, index) => (index === at ? label(each, event.target.value) : each))); }} />
          <span className="muted mono">{choiceId(choice)}</span>
          <Button aria-label={`Remove the choice ${choiceLabel(choice)}`} onClick={() => { set(choices.filter((_, index) => index !== at)); }}>
            Remove
          </Button>
        </span>
      ))}
      <AddChoice choices={choices} onAdd={(choice) => { set([...choices, choice]); }} />
    </FieldBox>
  );
}

/** A new choice, added to the draft only: no form of its own, so it never submits the node's form. */
function AddChoice({ choices, onAdd }: { choices: readonly Choice[]; onAdd: (choice: Choice) => void }) {
  const [title, setTitle] = useState("");
  const add = () => {
    const trimmed = title.trim();
    if (trimmed !== "") {
      const id = uniqueId(slugOf(trimmed, "choice"), new Set(choices.map(choiceId)));
      onAdd(id === trimmed ? id : { id, title: trimmed });
      setTitle("");
    }
  };
  return (
    <span className="row">
      <Input
        aria-label="New choice"
        placeholder="A new choice"
        value={title}
        onChange={(event) => { setTitle(event.target.value); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
      />
      <Button disabled={title.trim() === ""} onClick={add}>Add the choice</Button>
    </span>
  );
}

/** A4, A6, E3: a decision's prompt, help, answer type, choices, and the role it fills, the milestone it pins or the work whose estimate it sets. */
export function DecisionFields({ props }: { props: FieldsProps }) {
  const roles = rolesForFill(props.roles, props.draft.answer_type);
  const milestones = nodesFor(props.tree, "feeds_milestone");
  const works = nodesFor(props.tree, "feeds_estimate");
  return (
    <>
      <Text props={props} field="prompt" label="Prompt" area />
      <Text props={props} field="help" label="Help" area />
      <FieldBox label="Answer type" place="answer_type" notes={props.notes("answer_type")}>
        <Picker aria-label="Answer type" value={props.draft.answer_type} options={ANSWER_TYPE_OPTIONS} onChange={(event) => { props.change({ answer_type: event.target.value as AnswerType }); }} />
      </FieldBox>
      {has(props, "choices") ? <ChoicesEditor props={props} /> : null}
      {has(props, "fills_role") ? (
        <FieldBox label="Fills the role" place="fills_role" notes={props.notes("fills_role")}>
          <Picker aria-label="Fills the role" value={props.draft.fills_role} none="No role" options={roles.map((role) => ({ value: role.key, label: role.title ?? role.id }))} onChange={(event) => { props.change({ fills_role: event.target.value }); }} />
        </FieldBox>
      ) : null}
      {has(props, "feeds_milestone") ? (
        <FieldBox label="Pins the milestone" place="feeds_milestone" notes={props.notes("feeds_milestone")}>
          <Picker aria-label="Pins the milestone" value={props.draft.feeds_milestone} none="No milestone" options={milestones.map((milestone) => ({ value: milestone.key, label: milestone.title }))} onChange={(event) => { props.change({ feeds_milestone: event.target.value }); }} />
        </FieldBox>
      ) : null}
      {has(props, "feeds_estimate") ? (
        <FieldBox label="Sets the estimate of" place="feeds_estimate" notes={props.notes("feeds_estimate")}>
          <Picker aria-label="Sets the estimate of" value={props.draft.feeds_estimate} none="No work" options={works.map((work) => ({ value: work.key, label: work.title }))} onChange={(event) => { props.change({ feeds_estimate: event.target.value }); }} />
        </FieldBox>
      ) : null}
    </>
  );
}
