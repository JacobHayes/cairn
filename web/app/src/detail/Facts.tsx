// C8, E2: Fold 9 (People) — who takes part in the node (each participation kind mapped to its
// role or explicit identities, plus resolved names, origin text, and ParticipationEditor when
// live), and Origin (held by the Details section).
import { Link } from "react-router";

import { useRouteLookup } from "../insert/read.ts";
import { routePath } from "../routes/address.ts";
import { ParticipationEditor } from "./editors.tsx";
import { originText } from "./explain.ts";
import { foldKey } from "./folds.ts";
import type { NodeDetail, Ready } from "./model.ts";
import { Section } from "./parts.tsx";
import { identityName, kindTitle, roleTitle } from "./sections.tsx";

/** Body of Fold 9 (People), reused for current and proposal Was blocks. */
export function PeopleBody({
  view,
  detail,
  live,
  readOnly = false,
}: {
  view: Ready;
  detail: NodeDetail;
  live: boolean;
  readOnly?: boolean;
}) {
  if (!live) {
    const derivedKinds = Object.entries(detail.derived.participations ?? {});
    const authoredKinds = Object.entries(detail.node.participations ?? {});
    if (derivedKinds.length === 0 && authoredKinds.length === 0) {
      return <span className="muted small">No roles assigned.</span>;
    }
    // Prefer derived participations (includes inherited and default owner); fall back to authored if empty.
    const rows =
      derivedKinds.length > 0
        ? derivedKinds.map(([kind, participation]) => ({
            kind,
            value:
              participation.origin === "explicit"
                ? participation.identities.length === 0
                  ? "no one"
                  : participation.identities.map((key) => identityName(view, key)).join(", ")
                : originText(participation.origin, view),
          }))
        : authoredKinds.map(([kind, source]) => ({
            kind,
            value: Array.isArray(source)
              ? source.length === 0
                ? "no one"
                : source.map((key) => identityName(view, key)).join(", ")
              : `the role ${roleTitle(view, source)}`,
          }));
    return (
      <ul className="detail-list">
        {rows.map(({ kind, value }) => (
          <li key={kind} data-testid="participation" data-kind={kind}>
            <strong>{kindTitle(view, kind)}</strong>: {value}
          </li>
        ))}
      </ul>
    );
  }

  const kinds = Object.entries(detail.derived.participations ?? {});
  return (
    <>
      {kinds.length === 0 ? <span className="muted small">No one takes part yet.</span> : null}
      {kinds.length === 0 ? null : (
        <ul className="detail-list">
          {kinds.map(([kind, participation]) => (
            <li key={kind} data-testid="participation" data-kind={kind}>
              <strong>{kindTitle(view, kind)}</strong>:{" "}
              {participation.identities.length === 0 ? "no one" : participation.identities.map((key) => identityName(view, key)).join(", ")}{" "}
              <span className="muted small">({originText(participation.origin, view)})</span>
            </li>
          ))}
        </ul>
      )}
      {readOnly ? null : <ParticipationEditor view={view} detail={detail} />}
    </>
  );
}

/** Fold 9: People — each participation kind's role/identities and where they come from (E2). */
export function People({
  view,
  detail,
  live = true,
  changed = false,
  before,
}: {
  view: Ready;
  detail: NodeDetail;
  live?: boolean;
  changed?: boolean;
  before?: { view: Ready; detail: NodeDetail } | undefined;
}) {
  const count = live
    ? Object.keys(detail.derived.participations ?? {}).length
    : Object.keys(detail.derived.participations ?? {}).length || Object.keys(detail.node.participations ?? {}).length;
  if (!live && count === 0 && !changed) {
    return null;
  }
  return (
    <Section
      title="People"
      summary={count === 0 ? undefined : String(count)}
      changed={changed}
      was={changed && before !== undefined ? <PeopleBody view={before.view} detail={before.detail} live={live} readOnly /> : undefined}
      fold={foldKey(detail.node.kind, "people")}
      testId="participations"
    >
      <PeopleBody view={view} detail={detail} live={live} />
    </Section>
  );
}

/** C8, B13: where a node copied in from a route came from, as the journey's own lineage says it: the route and version, linked. A node of the graph's own says nothing. */
export function Origin({ detail }: { detail: NodeDetail }) {
  const from = detail.node.from_route;
  const lookup = useRouteLookup();
  const found = from == null ? undefined : lookup(from.route);
  if (from == null || found === undefined) {
    return null;
  }
  return (
    <span className="stack" data-testid="provenance">
      {found === "gone" ? (
        <span data-testid="origin-route">From a route since deleted, version {from.version}</span>
      ) : (
        <span data-testid="origin-route">
          From route{" "}
          <Link to={routePath(from.route, { version: from.version })}>
            {found.name}, version {from.version}
          </Link>
        </span>
      )}
    </span>
  );
}
