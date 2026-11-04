// A10, G1: the head of a link row, shared by a node's guidance, its notes and links, and the
// authoring list: the type as the row's one label, then one anchor that reads as its title,
// or as its address when it has none, never both. An address that may not be opened shows as
// text. A row with no address (a tip, a draft) is its label and its title.
import { Badge, type Tone } from "./kit.tsx";
import { safeHref } from "./markdown.tsx";

export function LinkRow({ type, tone = "plain", title, address }: { type: string; tone?: Tone; title: string | null | undefined; address?: string | undefined }) {
  const trimmed = title?.trim();
  const named = trimmed === undefined || trimmed === "" ? undefined : trimmed;
  return (
    <span className="row link-row">
      <Badge tone={tone}>{type}</Badge>
      {address === undefined ? (
        named === undefined ? null : <span>{named}</span>
      ) : safeHref(address) ? (
        <a href={address} target="_blank" rel="noopener noreferrer">
          {named ?? address}
        </a>
      ) : (
        <span className="mono">{named === undefined ? address : `${named} (${address})`}</span>
      )}
    </span>
  );
}
