import { DIFF_LABELS, type DiffMark } from "./model.ts";

/** The change's word, in the tone its kind takes: the rail's lists, a node's item and a line's card say it the same way. */
export function MarkWord({ mark }: { mark: Pick<DiffMark, "kind"> }) {
  return <span className={`layer-word layer-word-${mark.kind}`}>{DIFF_LABELS[mark.kind]}</span>;
}
