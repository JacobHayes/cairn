// B2: answering or revising a decision, the form being the display: the context,
// the question, the input itself with what each choice would do beside it, a reason, and one
// Save. Nothing is preselected; what is picked is a draft that survives a reload and is sent
// only by Save, which is enabled only when the draft differs from what is stored. A decision
// that fills a role or pins a milestone is the only way to change that value (E3); the detail panel says so.
// An identity answer picks an identity or names a new one, made in the same patch as the answer
// (B3, E6). A decision is answered whatever it waits on: order is never a guard (D4).
import type { Schema } from "@cairn/client";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { OFFSET_DAYS_MAX } from "@cairn/client";
import { useValueProblems } from "../authoring/form-problems.ts";
import { useProjected } from "../canvas/hooks.ts";
import { valueOf } from "../data/keyed-read.ts";
import { useDraft } from "../data/drafts.ts";
import { newPatchId, type Mutation } from "../data/writes.ts";
import { newIdentityKey } from "../people/model.ts";
import { IdentityChipsPicker, NEW_PERSON, NewPersonFields } from "../people/PeoplePicker.tsx";
import { choiceId, choiceLabel } from "../status/answer.ts";
import { CheckFailed } from "../authoring/parts.tsx";
import { Button, Input as TextInput } from "../ui/kit.tsx";
import { Markdown } from "../ui/markdown.tsx";
import { WhenInput } from "../ui/WhenInput.tsx";
import { effectOf, effectOfOption, outgoing, refusalIsStale, sameAnswer } from "./answer.ts";
import { accepts, titleOf, type AnswerValue, type GraphNode, type NodeDetail, type Ready } from "./model.ts";
import { IdentityOptions, Rationale } from "./parts.tsx";
import { useSavePreview } from "./preview.ts";
import { Rejected } from "./Rejected.tsx";
import { answerText, identityName, resolveIdentity } from "./sections.tsx";
import { effectWords, savingWords } from "./words.ts";
import { useFormDraft, useNodeWrite, type NodeWrite, type Seen } from "./write.ts";

type ChoiceEffect = Schema<"ChoiceEffect">;

/** The most choices a single-choice decision lists inline; more are one select. */
const INLINE_SINGLE_MAX = 5;
/** The most choices a multi-choice decision lists inline; more are in a fold. */
const INLINE_MULTI_MAX = 8;

/** E6: an identity answer as the deployment names its identities now, through any merge. */
export function resolvedAnswer(view: Ready, answer: AnswerValue | undefined): AnswerValue | undefined {
  if (answer !== undefined && "identity" in answer) {
    return { identity: resolveIdentity(view, answer.identity) };
  }
  if (answer !== undefined && "identity_list" in answer) {
    return { identity_list: [...new Set(answer.identity_list.map((key) => resolveIdentity(view, key)))] };
  }
  return answer;
}

function toggled(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((each) => each !== item) : [...list, item];
}

function Checks({ options, chosen, onChange }: { options: [string, string][]; chosen: string[]; onChange: (next: string[]) => void }) {
  return (
    <span className="row">
      {options.map(([id, title]) => (
        <label key={id}>
          <input type="checkbox" checked={chosen.includes(id)} onChange={() => { onChange(toggled(chosen, id)); }} /> {title}
        </label>
      ))}
    </span>
  );
}

/** An answer of the decision's type, as typed (the proposal editor's input, 5.7; the inspector draws its own; a days answer is `DaysInput` over the text typed). */
export function Input({ view, node, value, onChange }: { view: Ready; node: GraphNode; value: Exclude<AnswerValue, { days: number }>; onChange: (value: AnswerValue) => void }) {
  const choices: [string, string][] = (node.choices ?? []).map((choice) => [choiceId(choice), choiceLabel(choice)]);
  const select = (options: [string, string][], chosen: string, wrap: (id: string) => AnswerValue) => (
    <select aria-label="Answer" value={chosen} onChange={(event) => { onChange(wrap(event.target.value)); }}>
      <option value="">Choose</option>
      {options.map(([id, title]) => (
        <option key={id} value={id}>
          {title}
        </option>
      ))}
    </select>
  );
  if ("boolean" in value) {
    return select([["yes", "Yes"], ["no", "No"]], value.boolean ? "yes" : "no", (id) => ({ boolean: id === "yes" }));
  }
  if ("single_choice" in value) {
    return select(choices, value.single_choice, (id) => ({ single_choice: id }));
  }
  if ("multi_choice" in value) {
    return <Checks options={choices} chosen={value.multi_choice} onChange={(next) => { onChange({ multi_choice: next }); }} />;
  }
  if ("identity" in value) {
    return (
      <select aria-label="Answer" value={value.identity} onChange={(event) => { onChange({ identity: event.target.value }); }}>
        <option value="">Choose</option>
        <IdentityOptions view={view} />
      </select>
    );
  }
  if ("identity_list" in value) {
    return (
      <IdentityChipsPicker
        deployment={view.inputs.deployment}
        naming={{ journey: view.journey.header.id }}
        selected={value.identity_list}
        onChange={(identity_list) => { onChange({ identity_list }); }}
        labelOf={(id) => identityName(view, id)}
      />
    );
  }
  if ("date" in value) {
    return <WhenInput label="Answer" value={value.date} zone={view.inputs.timezone} onChange={(next) => { onChange({ date: next }); }} />;
  }
  return <TextInput aria-label="Answer" value={value.text} onChange={(event) => { onChange({ text: event.target.value }); }} />;
}

/** A9: what the engine says of days typed for a days answer: undefined text is nothing typed. */
export function useDaysCheck(text: string | undefined) {
  const check = useValueProblems(text === undefined ? [] : [{ field: "days", kind: "days", what: "An answer in days", value: text }]);
  const problem = check.problems["days"];
  return { ...check, problem, held: text !== undefined && (!check.checked || problem !== undefined) };
}

/** A9: a whole number of days, from none to the limit, as typed: `problem` is the engine's word on the text, said under the box. */
export function DaysInput({ text, problem, onText }: { text: string; problem: string | undefined; onText: (text: string) => void }) {
  const said = useId();
  return (
    <>
      <TextInput
        label="Days"
        type="number"
        inputMode="numeric"
        min={0}
        max={OFFSET_DAYS_MAX}
        step={1}
        data-testid="answer"
        aria-invalid={problem !== undefined}
        {...(problem === undefined ? {} : { "aria-describedby": said })}
        value={text}
        onChange={(event) => { onText(event.target.value); }}
      />
      {problem === undefined ? null : <span id={said} className="muted small" role="alert">{problem}</span>}
    </>
  );
}

/**
 * B3, B2, E8: the answer's mutations: the answer alone, or, when a new identity is named for an identity
 * answer, the identity made first (scoped to `scope.journey` unless `scope.share` is true) and the
 * answer naming it (added to a list answer). A blank `rationale` is none: the field is left off, as
 * the server refuses blank text.
 */
export function answerMutations(
  decision: string,
  value: AnswerValue,
  named: string,
  rationale: string,
  scope: { journey: string; share: boolean },
  key: () => string = () => newIdentityKey(),
): Mutation[] {
  const why = rationale.trim();
  const reason = why === "" ? {} : { rationale: why };
  const name = named.trim();
  if (name === "" || !("identity" in value || "identity_list" in value)) {
    return [{ op: "answer", decision, value, ...reason }];
  }
  const identity = key();
  const answer: AnswerValue = "identity" in value ? { identity } : { identity_list: [...value.identity_list, identity] };
  const created = { key: identity, name, ...(scope.share ? {} : { journey: scope.journey }) };
  return [{ op: "create_identity", identity: created }, { op: "answer", decision, value: answer, ...reason }];
}

/** One choice of the decision: a radio or a checkbox, its title, and what picking it would do. */
function Choose({ type, group, title, checked, effect, onPick }: { type: "radio" | "checkbox"; group?: string; title: string; checked: boolean; effect: ChoiceEffect | undefined; onPick: () => void }) {
  return (
    <label className="opt" data-testid="choice">
      <input type={type} {...(group === undefined ? {} : { name: group })} checked={checked} onChange={onPick} />
      <span>{title}</span>
      {effect === undefined ? null : <span className="eff">{effectWords(effect)}</span>}
    </label>
  );
}

/** What an input of the decision's type is given: `value` is what is in view (the draft, else the recorded answer). */
interface InputProps {
  view: Ready;
  node: GraphNode;
  value: AnswerValue | undefined;
  pick: (value: AnswerValue) => void;
  effects: readonly ChoiceEffect[] | undefined;
  named: string;
  onNamed: (text: string) => void;
  share: boolean;
  onShare: (share: boolean) => void;
  /** The days as typed, for a days answer, and the engine's word on them. */
  typed: string | undefined;
  daysProblem: string | undefined;
  onTyped: (text: string) => void;
}

const optionsOf = (node: GraphNode): [string, string][] => (node.choices ?? []).map((choice) => [choiceId(choice), choiceLabel(choice)]);

function BooleanInput({ value, pick, effects }: InputProps) {
  // Each form's radios are a group of their own: two decisions on one page never share one.
  const group = useId();
  const options = [
    ["yes", "Yes", true],
    ["no", "No", false],
  ] as const;
  return (
    <div className="opts" role="radiogroup" aria-label="Answer" data-testid="answer">
      {options.map(([id, title, boolean]) => (
        <Choose key={id} type="radio" group={group} title={title} checked={value !== undefined && "boolean" in value && value.boolean === boolean} effect={effectOfOption(effects, id)} onPick={() => { pick({ boolean }); }} />
      ))}
    </div>
  );
}

function SingleInput({ node, value, pick, effects }: InputProps) {
  const group = useId();
  const choices = optionsOf(node);
  const picked = value !== undefined && "single_choice" in value ? value.single_choice : "";
  if (choices.length <= INLINE_SINGLE_MAX) {
    return (
      <div className="opts" role="radiogroup" aria-label="Answer" data-testid="answer">
        {choices.map(([id, title]) => (
          <Choose key={id} type="radio" group={group} title={title} checked={picked === id} effect={effectOfOption(effects, id)} onPick={() => { pick({ single_choice: id }); }} />
        ))}
      </div>
    );
  }
  const effect = effectOfOption(effects, picked);
  return (
    <div className="stack" data-testid="answer">
      <select aria-label="Answer" value={picked} onChange={(event) => { if (event.target.value !== "") { pick({ single_choice: event.target.value }); } }}>
        <option value="">Choose</option>
        {choices.map(([id, title]) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
      {picked === "" || effect === undefined ? null : <span className="eff">{effectWords(effect)}</span>}
    </div>
  );
}

function MultiInput({ node, value, pick, effects }: InputProps) {
  const choices = optionsOf(node);
  const picked = value !== undefined && "multi_choice" in value ? value.multi_choice : [];
  const boxes = choices.map(([id, title]) => (
    <Choose key={id} type="checkbox" title={title} checked={picked.includes(id)} effect={effectOfOption(effects, id)} onPick={() => { pick({ multi_choice: toggled(picked, id) }); }} />
  ));
  return choices.length > INLINE_MULTI_MAX ? (
    <details data-testid="answer">
      <summary>Choose ({picked.length} picked)</summary>
      <div className="opts">{boxes}</div>
    </details>
  ) : (
    <div className="opts" role="group" aria-label="Answer" data-testid="answer">
      {boxes}
    </div>
  );
}

function IdentityInput({ view, value, pick, named, onNamed, share, onShare }: InputProps) {
  const [creating, setCreating] = useState(false);
  const picked = value !== undefined && "identity" in value ? value.identity : "";
  const naming = creating || named !== "";
  return (
    <div className="stack" data-testid="answer">
      <select
        aria-label="Answer"
        value={naming ? NEW_PERSON : picked}
        onChange={(event) => {
          const next = event.target.value;
          setCreating(next === NEW_PERSON);
          if (next !== NEW_PERSON) {
            onNamed("");
          }
          pick({ identity: next === NEW_PERSON ? "" : next });
        }}
      >
        <option value="">Choose</option>
        <IdentityOptions view={view} />
        <option value={NEW_PERSON}>Someone new...</option>
      </select>
      {naming ? <NewPersonFields name={named} share={share} onName={onNamed} onShare={onShare} /> : null}
    </div>
  );
}

function IdentityListInput({ view, value, pick, named, onNamed, share, onShare }: InputProps) {
  const picked = value !== undefined && "identity_list" in value ? value.identity_list : [];
  return (
    <div className="stack" data-testid="answer">
      <IdentityChipsPicker
        deployment={view.inputs.deployment}
        naming={{ journey: view.journey.header.id }}
        selected={picked}
        onChange={(identity_list) => { pick({ identity_list }); }}
        labelOf={(id) => identityName(view, id)}
        newPerson={{
          name: named,
          share,
          onName: (text) => {
            onNamed(text);
            if (value === undefined && text !== "") {
              pick({ identity_list: [] });
            }
          },
          onShare,
        }}
      />
    </div>
  );
}

/** The input for the decision's type, each choice with what it would do beside it. */
function AnswerInput(props: InputProps) {
  const { node, value, pick } = props;
  switch (node.answer_type) {
    case "boolean":
      return <BooleanInput {...props} />;
    case "single_choice":
      return <SingleInput {...props} />;
    case "multi_choice":
      return <MultiInput {...props} />;
    case "date":
      return <WhenInput label="Answer" testid="answer" value={value !== undefined && "date" in value ? value.date : ""} zone={props.view.inputs.timezone} onChange={(date) => { pick({ date }); }} />;
    case "days":
      return <DaysInput text={props.typed ?? (value !== undefined && "days" in value ? String(value.days) : "")} problem={props.daysProblem} onText={props.onTyped} />;
    case "identity":
      return <IdentityInput {...props} />;
    case "identity_list":
      return <IdentityListInput {...props} />;
    default:
      return (
        <textarea className="grow" aria-label="Answer" data-testid="answer" rows={1} value={value !== undefined && "text" in value ? value.text : ""} onChange={(event) => { pick({ text: event.target.value }); }} />
      );
  }
}

/** B2: the reason, open and optional under a new answer; on a recorded one, shown, with a way to edit it. */
function Why({ typed, recorded, editing, onChange, onEdit }: {
  typed: string | undefined;
  recorded: string | undefined;
  editing: boolean;
  onChange: (text: string) => void;
  onEdit: (() => void) | undefined;
}) {
  if (!editing) {
    return (
      <div className="stack" data-testid="answer-reason">
        <Rationale text={recorded} />
        {onEdit === undefined ? null : (
          <span>
            <Button onClick={onEdit}>{recorded === undefined ? "Add a reason" : "Edit reason"}</Button>
          </span>
        )}
      </div>
    );
  }
  const text = typed ?? "";
  return (
    <div className="stack" data-testid="answer-why">
      <label className="field">
        <span className="small muted">Why (optional)</span>
        <textarea className="grow" aria-label="Why" rows={1} value={text} onChange={(event) => { onChange(event.target.value); }} />
      </label>
      {recorded === undefined || recorded === text ? null : (
        <span className="muted small row">
          Previous reason: &ldquo;{recorded.length > 80 ? `${recorded.slice(0, 80)}...` : recorded}&rdquo;
          <Button onClick={() => { onChange(recorded); }}>Reuse</Button>
        </span>
      )}
    </div>
  );
}

/** B2: whether someone else answered while this draft was made (what was recorded when it began is no longer), and the way to keep the draft anyway. */
function useAnsweredMeanwhile(write: NodeWrite, node: string, form: ReturnType<typeof useFormDraft<AnswerValue>>, typed: ReturnType<typeof useFormDraft<string>>, stored: AnswerValue | undefined) {
  const began = useFormDraft<AnswerValue | null>(write.journey, node, "answer-from");
  const drafting = form.draft !== undefined || typed.draft !== undefined;
  return {
    answered: drafting && began.draft !== undefined && !sameAnswer(form.draft?.value, stored) && !sameAnswer(began.draft.value ?? undefined, stored),
    begin: () => { began.open(stored ?? null, write.seen); },
    keep: () => {
      if (form.draft !== undefined) {
        form.open(form.draft.value, write.seen);
      }
      if (typed.draft !== undefined) {
        typed.open(typed.draft.value, write.seen);
      }
      began.open(stored ?? null, write.seen);
    },
    close: began.close,
  };
}

/** B2: the callout that replaces Save when someone else answered first. */
function AnsweredMeanwhile({ text, onKeep, onDiscard }: { text: string; onKeep: () => void; onDiscard: () => void }) {
  return (
    <div className="stack callout" data-testid="answered-meanwhile">
      <span>Someone else answered {text} while you were choosing.</span>
      <span className="row">
        <Button primary onClick={onKeep}>Use mine</Button>
        <Button onClick={onDiscard}>Discard mine</Button>
      </span>
    </div>
  );
}

/** What each of the decision's choices would cause, once it is open to be answered. */
function useChoiceEffects(view: Ready, node: string, open: boolean) {
  const projected = valueOf(useProjected(view, open ? { projection: "answer_effects", key: node } : undefined));
  return projected?.applies === true ? projected.choices : undefined;
}

/** Minted once when someone is being named, so a preview of the draft is not invalidated by every keystroke. */
function useMintedKey(naming: boolean): string {
  return useMemo(() => (naming ? newIdentityKey() : ""), [naming]);
}

/**
 * The form's drafts: the answer, its reason, a new identity's name and the days as typed, kept
 * across a reload, with what was recorded when the first of them began. `choose` drafts an answer
 * against `began()`, what the person saw when they first touched the form, whichever input that was.
 */
function useAnswerDrafts(view: Ready, detail: NodeDetail, write: NodeWrite) {
  const { node, answer, rationale } = detail;
  // The new identity's name and scope are part of the answer's draft: kept across a reload, gone with it.
  const [namedDraft, setNamed] = useDraft<string>(`answer-identity:${write.journey}:${node.key}`);
  const [shareDraft, setShare] = useDraft<boolean>(`answer-identity-share:${write.journey}:${node.key}`);
  const form = useFormDraft<AnswerValue>(write.journey, node.key, "answer");
  const why = useFormDraft<string>(write.journey, node.key, "answer-why");
  // The days as typed: text that is no answer is neither lost nor saved.
  const typed = useFormDraft<string>(write.journey, node.key, "answer-days-typed");
  const stored = resolvedAnswer(view, answer);
  const meanwhile = useAnsweredMeanwhile(write, node.key, form, typed, stored);
  const began = (): Seen => {
    const seen = form.draft ?? typed.draft;
    if (seen === undefined) {
      meanwhile.begin();
      return write.seen;
    }
    return seen;
  };
  const choose = (value: AnswerValue, seen: Seen) => {
    if (form.draft === undefined) {
      form.open(value, seen);
    } else {
      form.change(value);
    }
    // A different answer is a new answer: the reason inherited from "Edit reason" goes (B2).
    if (!sameAnswer(value, stored) && why.draft !== undefined && why.draft.value === rationale) {
      why.open("", form.draft ?? seen);
    }
  };
  return {
    form,
    why,
    typed,
    stored,
    meanwhile,
    named: namedDraft ?? "",
    setNamed,
    share: shareDraft ?? false,
    setShare,
    began,
    choose,
    close: () => {
      setNamed(undefined);
      setShare(undefined);
      typed.close();
      form.close();
      why.close();
      meanwhile.close();
    },
  };
}

/** What the form holds, and what it would do: the drafts, what Save would send, and Save itself. */
function useAnswerForm(view: Ready, detail: NodeDetail) {
  const write = useNodeWrite(view, `answer:${detail.node.key}`, detail.node.key);
  const drafts = useAnswerDrafts(view, detail, write);
  const { node, rationale } = detail;
  const { form, why, stored, named, share, close } = drafts;
  const open = accepts(detail.derived, "answer");
  const effects = useChoiceEffects(view, node.key, open);
  // Only a days decision reads the days typed: a draft left from before its answer type changed holds nothing back.
  const typed = node.answer_type === "days" ? drafts.typed.draft?.value : undefined;
  const days = useDaysCheck(typed);
  const identityKey = useMintedKey(named.trim() !== "");
  const state = { stored, storedReason: rationale, draft: form.draft?.value, reason: why.draft?.value, named };
  const toSend = (daysHeld: boolean) => {
    const sending = outgoing({ ...state, daysHeld });
    return sending === undefined ? undefined : answerMutations(node.key, sending.value, named, sending.reason, { journey: write.journey, share }, () => identityKey);
  };
  const mutations = toSend(days.held);
  const caused = useSavePreview(view, mutations);
  const newAnswer = form.draft !== undefined && !sameAnswer(form.draft.value, stored);
  const canSave = mutations !== undefined && !write.disabled;
  const refused = write.failed?.attempt.mutations;
  return {
    write,
    ...drafts,
    typed,
    days,
    effects,
    newAnswer,
    canSave,
    open,
    type: (text: string) => {
      const seen = drafts.began();
      drafts.typed.open(text, seen);
      // The number goes into the draft as typed; the engine says whether it is an answer, and Save waits for it.
      const count = Number(text);
      if (text.trim() !== "" && Number.isFinite(count)) {
        drafts.choose({ days: count }, seen);
      }
    },
    // A refusal (and the repairs it offers) is of what was sent: once the form holds anything else, it is set aside. A refusal of just what the form holds stands while the days are being checked.
    staleRejection: refused !== undefined && (days.problem !== undefined || refusalIsStale(refused, toSend(false))),
    preview: form.draft === undefined || !newAnswer || days.held ? undefined : savingWords(effectOf(effects, form.draft.value), caused, (key) => titleOf(view, key)),
    pick: (value: AnswerValue) => { drafts.choose(value, drafts.began()); },
    save: async () => {
      if (!canSave) {
        return;
      }
      const landed = write.run(mutations, form.draft ?? why.draft ?? write.seen, newPatchId());
      if (await landed) {
        close();
      }
    },
  };
}

/** C11: a ref for the form's box; with `focus`, the focus goes to its first field once that is drawn, and `focus` is called. */
function useFocusOnRequest(focus: (() => void) | undefined) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = box.current?.querySelector<HTMLElement>(":is(select, input, textarea, summary)");
    if (focus === undefined || field === null || field === undefined) {
      return;
    }
    field.focus();
    focus();
  });
  return box;
}

/**
 * The decision's answer form. `menu` ends its action row (the inspector's `⋯`). With `focus`
 * (C11: Decide asked for it), the focus goes to its first field once that is drawn, and
 * `focus` is called.
 */
export function AnswerEditor({ view, detail, menu, focus }: { view: Ready; detail: NodeDetail; menu?: ReactNode; focus?: (() => void) | undefined }) {
  const state = useAnswerForm(view, detail);
  const box = useFocusOnRequest(focus);
  const { node, rationale } = detail;
  const { write, form, why, stored } = state;
  if (!state.open) {
    return <Rejected view={view} write={write} />;
  }
  const asked = node.prompt !== undefined;
  return (
    <div
      ref={box}
      className="stack answer-form"
      data-testid="answer-editor"
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void state.save();
        }
      }}
    >
      {asked ? <Markdown className="question" text={node.prompt ?? ""} data-testid="prompt" /> : null}
      {node.help === undefined ? null : <Markdown className="muted small" text={node.help} />}
      <AnswerInput view={view} node={node} value={form.draft?.value ?? stored} pick={state.pick} effects={state.effects} named={state.named} onNamed={(text) => { state.setNamed(text === "" ? undefined : text); }} share={state.share} onShare={(next) => { state.setShare(next ? true : undefined); }} typed={state.typed} daysProblem={state.days.problem} onTyped={state.type} />
      <Why
        typed={why.draft?.value}
        recorded={rationale}
        editing={state.newAnswer || why.draft !== undefined}
        onChange={(text) => { why.open(text, form.draft ?? write.seen); }}
        onEdit={stored === undefined ? undefined : () => { why.open(rationale ?? "", write.seen); }}
      />
      {state.preview?.info === undefined ? null : <span data-testid="preview">{state.preview.info}</span>}
      {state.preview?.warning === undefined ? null : <span className="muted" data-testid="preview-warning">{state.preview.warning}</span>}
      {state.meanwhile.answered ? (
        <AnsweredMeanwhile text={stored === undefined ? "this" : answerText(view, stored, node)} onKeep={state.meanwhile.keep} onDiscard={state.close} />
      ) : (
        <span className="row actions-row">
          <Button primary disabled={!state.canSave} onClick={() => void state.save()}>
            {stored === undefined ? "Save" : "Save change"}
          </Button>
          <kbd className="muted">⌘↵</kbd>
          <span className="spacer" />
          {menu}
        </span>
      )}
      <CheckFailed failure={state.days.failure} retry={state.days.retry} />
      {state.staleRejection ? (
        <span className="muted small row" data-testid="refusal-set-aside">
          The last save was refused, and the form has changed since.
          <Button onClick={write.dismiss}>Dismiss</Button>
        </span>
      ) : (
        <Rejected view={view} write={write} onResolved={state.close} />
      )}
    </div>
  );
}
