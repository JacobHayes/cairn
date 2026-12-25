// C14: a proposal's changes in words, each with a Drop button that immediately saves the
// proposal without that mutation (`edit_proposal`). Structural edits happen in edit mode.
import { subjectOf } from "../data/writes.ts";
import { Button } from "../ui/kit.tsx";
import { withoutMutation, type ProposalDraft } from "./model.ts";
import { mutationWords, type Names } from "./words.ts";

/** What the change list reads and sends. */
export interface ChangesContext {
  draft: ProposalDraft;
  edit: (next: ProposalDraft) => void;
  names: Names;
  editable: boolean;
}

/** C14: the proposal's changes in words, each droppable; with `only`, just the changes whose node it keeps. */
export function ChangeList({ context, only }: { context: ChangesContext; only?: (node: string | undefined) => boolean }) {
  const mutations = context.draft.mutations ?? [];
  const kept = mutations.filter((mutation) => only === undefined || only(subjectOf(mutation)));
  if (only !== undefined && kept.length === 0) {
    return null;
  }
  return (
    <div className="stack">
      {mutations.length === 0 ? <p className="muted small">No changes yet.</p> : null}
      <ol className="plain-list stack proposal-changes" data-testid="changes">
        {mutations.map((mutation, index) => {
          const node = subjectOf(mutation);
          if (only !== undefined && !only(node)) {
            return null;
          }
          return (
            <li key={index} className="stack proposal-change" data-testid="change" data-op={mutation.op} data-node={node}>
              <span className="row">
                <span data-testid="change-words">{mutationWords(mutation, context.names)}</span>
                {context.editable ? <Button onClick={() => { context.edit(withoutMutation(context.draft, index)); }}>Drop</Button> : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
