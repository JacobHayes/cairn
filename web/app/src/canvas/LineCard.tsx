// The card of a selected line (C1, C2), for a journey's canvas and a route's alike: what the
// drawn line stands for, built from the graph's own edges (`Line.edges`), not from the two cards
// it joins, which a line between stand-ins does not describe. A line that stands for one edge says
// it in a sentence; one that stands for several lists each, strongest kind first, with both ends
// as links. Its head names the dependent first and what it waits on second, as every sentence does. Where the journey's state is known each edge says whether it still holds its
// dependent back; a route's edges carry no state, so its card says none. Go to opens an end card
// the sentences do not already link.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";

import { NodeLink } from "../detail/parts.tsx";
import { useNodeAddresses } from "../journeys/address.ts";
import { InRail } from "../proposals/lineSlot.tsx";
import { useReviewing, type LayerModel } from "../proposals/layer.ts";
import { MarkWord } from "../proposals/MarkWord.tsx";
import { edgeChanges, type DiffKind } from "../proposals/model.ts";
import { Inspector, useFrameActions } from "../shell/frame.tsx";
import { LineSample } from "./LineSample.tsx";
import { endsOf, lineIdOf, type Line, type LineLink } from "./model.ts";
import { edgeSentence, LINE_KIND_WORDS, waitWords } from "./words.ts";

/** How many links a card lists before "Show all": a line between two big stages can stand for thousands, and drawing them all at once takes seconds. */
export const LINKS_FIRST = 50;

export interface LineCardProps {
  /** The line the canvas draws; none when the view draws no such line, nothing yet while it is drawn. */
  line: Line | null | undefined;
  /** The cards the address names. */
  ends: { from: string; to: string } | undefined;
  /** A node's title. */
  title: (key: string) => string;
  /** Whether the graph has the node. */
  has: (key: string) => boolean;
  /** Under a proposal's layer, what it does to an edge the line stands for: added or removed; none for one it leaves alone. */
  change?: ((edge: LineLink) => DiffKind | undefined) | undefined;
  /** Drawn inside the review rail, which supplies the panel. */
  inRail?: boolean | undefined;
}

/** The change every edge a line stands for shares, if there is one: the word the line's head says. */
function sharedChange(line: Line, change: LineCardProps["change"]): DiffKind | undefined {
  const kinds = new Set(line.edges.map((edge) => change?.(edge)));
  const [only] = kinds;
  return kinds.size === 1 ? only : undefined;
}

/** The card's frame: the inspector's panel, or the rail's own column. */
function Frame({ inRail, children, ...rest }: { inRail: boolean | undefined; children: ReactNode; "aria-label"?: string; "data-testid"?: string; "data-from"?: string; "data-to"?: string }) {
  return inRail === true ? <div className="stack" {...rest}>{children}</div> : <aside className="detail-panel panel stack" {...rest}>{children}</aside>;
}

/** One edge as a sentence with every node it names as a link, in quotes like the line's hover. */
function Sentence({ edge, title }: { edge: LineLink; title: LineCardProps["title"] }): ReactNode {
  const end = (key: string, words: string) => <>"<NodeLink node={key} title={words} />"</>;
  const parts = edgeSentence<ReactNode>(edge, {
    dependent: end(edge.dependent, title(edge.dependent)),
    requirement: end(edge.requirement, title(edge.requirement)),
    inside: edge.inside === undefined ? undefined : end(edge.inside, title(edge.inside)),
    // A condition's own words carry the quotes around each decision it names.
    decision: (piece) => <NodeLink node={piece.decision} title={piece.title} />,
  });
  return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>);
}

/** The edge's state where the journey knows it. */
function State({ edge }: { edge: LineLink }) {
  const words = waitWords(edge);
  return words === undefined ? null : (
    <span className="muted line-state" data-testid="edge-state">
      {words.slice(0, 1).toUpperCase()}
      {words.slice(1)}.
    </span>
  );
}

function Row({ edge, title, change }: { edge: LineLink; title: LineCardProps["title"]; change: DiffKind | undefined }) {
  return (
    <li className="line-link" data-requirement={edge.requirement} data-dependent={edge.dependent} data-kind={edge.kind} {...(edge.waits === undefined ? {} : { "data-waits": String(edge.waits) })}>
      <span className="label row">
        {change === undefined ? null : <MarkWord mark={{ kind: change }} />}
        <LineSample kind={edge.kind} />
        {LINE_KIND_WORDS[edge.kind].label}
      </span>
      <span>
        <Sentence edge={edge} title={title} />.
      </span>
      <State edge={edge} />
    </li>
  );
}

function GoTo({ keys, title }: { keys: string[]; title: LineCardProps["title"] }) {
  const addresses = useNodeAddresses();
  return keys.length === 0 ? null : (
    <span className="row">
      {keys.map((key) => (
        <Link key={key} className="button" to={addresses.open(key)}>
          Go to {title(key)}
        </Link>
      ))}
    </span>
  );
}

/** The edges a line lists, strongest first (`shown`: the first `LINKS_FIRST` until the card shows them all), with the way to the rest. */
function Links({ shown, total, onAll, title, change }: { shown: readonly LineLink[]; total: number; onAll: () => void; title: LineCardProps["title"]; change: LineCardProps["change"] }) {
  return (
    <>
      <ul className="detail-list line-links" data-testid="edge-links">
        {shown.map((edge, index) => (
          <Row key={`${String(index)}:${edge.requirement}>${edge.dependent}`} edge={edge} title={title} change={change?.(edge)} />
        ))}
      </ul>
      {shown.length < total ? (
        <button type="button" className="button" data-testid="edge-links-all" onClick={onAll}>
          Show all {total} links
        </button>
      ) : null}
    </>
  );
}

export function LineCard({ line, ends, title, has, change, inRail }: LineCardProps) {
  // The line whose links are all shown: a line other than the one asked for starts with its first links again.
  const [expanded, setExpanded] = useState<string | undefined>(undefined);
  if (line === undefined) {
    return (
      <Frame inRail={inRail}>
        <p className="muted small">Reading the line...</p>
      </Frame>
    );
  }
  if (line === null) {
    return (
      <Frame inRail={inRail} data-testid="edge-missing">
        <p className="sentence">This view draws no line between those two cards.</p>
        <GoTo keys={ends === undefined ? [] : [ends.from, ends.to].filter(has)} title={title} />
      </Frame>
    );
  }
  const several = line.edges.length > 1;
  const changed = sharedChange(line, change);
  const waiting = line.edges.filter((edge) => edge.waits === true).length;
  const known = line.satisfied !== undefined;
  const shown = expanded === line.id ? line.edges : line.edges.slice(0, LINKS_FIRST);
  // The line is between the very nodes its one edge names: the sentence says both ends, so no summary of them is needed.
  const direct = !several && line.edges.every((edge) => edge.requirement === line.from && edge.dependent === line.to);
  // The card's own sentences already link every node they name, so Go to offers only the ends they do not.
  const named = new Set(shown.flatMap((edge) => [edge.dependent, edge.requirement, ...(edge.inside === undefined ? [] : [edge.inside])]));
  return (
    <Frame inRail={inRail} aria-label={`${title(line.to)} waits on ${title(line.from)}`} data-testid="edge-card" data-from={line.from} data-to={line.to}>
      <div className="stack detail-head">
        <span className="label row">
          {changed === undefined ? null : <MarkWord mark={{ kind: changed }} />}
          <LineSample kind={line.kind} />
          {LINE_KIND_WORDS[line.kind].label}
          {several ? ` \u00b7 ${String(line.edges.length)} links` : ""}
        </span>
        {direct ? null : (
          <dl className="line-ends" data-testid="edge-ends">
            <dt className="label">Dependent</dt>
            <dd>{title(line.to)}</dd>
            <dt className="label">Waits on</dt>
            <dd>{title(line.from)}</dd>
          </dl>
        )}
      </div>
      {several ? (
        <>
          <p className="sentence" data-testid="edge-sentence">
            Links between nodes inside these cards{known ? `; ${waiting === 0 ? "none still waits" : `${String(waiting)} still ${waiting === 1 ? "waits" : "wait"}`}` : ""}.
          </p>
          <Links shown={shown} total={line.edges.length} onAll={() => { setExpanded(line.id); }} title={title} change={changed === undefined ? change : undefined} />
        </>
      ) : (
        line.edges.map((edge) => (
          <p key={`${edge.requirement}>${edge.dependent}`} className="sentence" data-testid="edge-sentence" data-requirement={edge.requirement} data-dependent={edge.dependent} data-kind={edge.kind} {...(edge.waits === undefined ? {} : { "data-waits": String(edge.waits) })}>
            <Sentence edge={edge} title={title} />.<State edge={edge} />
          </p>
        ))
      )}
      <GoTo keys={[line.from, line.to].filter((key) => !named.has(key))} title={title} />
    </Frame>
  );
}

/** The card inside the review rail: it names each node, a removed one included, as the proposal does, and says what the proposal does to each edge the line stands for. */
export function LayerLine({ model, ...card }: Omit<LineCardProps, "change" | "inRail" | "title"> & { model: Pick<LayerModel, "names" | "diff"> }) {
  const change = useMemo(() => edgeChanges(model.diff), [model.diff]);
  return <LineCard {...card} title={model.names.node} change={change} inRail />;
}

/** The card in the shell's inspector, which the canvas hands the line it draws (a failed canvas hands none: it has nothing more to say about a line). */
export function LineInspector({ focus, ...card }: Omit<LineCardProps, "change" | "inRail"> & { focus: string }) {
  const model = useReviewing()?.model;
  // Under a proposal's layer the card is the rail's, read only.
  if (model !== undefined) {
    return (
      <InRail>
        <LayerLine {...card} model={model} />
      </InRail>
    );
  }
  return (
    <Inspector focus={focus}>
      <LineCard {...card} />
    </Inspector>
  );
}

/**
 * What a canvas does with the line named by the address `edge`: the cards it joins, the id it has
 * in the model, and what a click on a line does. The line already open brings a hidden inspector back; another opens its card.
 */
export function useLineOpening(edge: string | undefined) {
  const navigate = useNavigate();
  const frame = useFrameActions();
  const addresses = useNodeAddresses();
  const ends = edge === undefined ? undefined : endsOf(edge);
  const selected = ends === undefined ? undefined : lineIdOf(ends.from, ends.to);
  // A click selects and clicks, both of which say so: one navigation per line until the address moves.
  const asked = useRef<string | undefined>(undefined);
  useEffect(() => {
    asked.current = undefined;
  }, [selected]);
  const onEdge = (line: Line) => {
    frame?.show("inspector");
    if (line.id !== selected && line.id !== asked.current) {
      asked.current = line.id;
      void navigate(addresses.line(line.from, line.to));
    }
  };
  return { ends, selected, onEdge };
}
