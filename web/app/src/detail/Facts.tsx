// C8, E2: Fold 9 (People) — who takes part in the node (each participation kind mapped to its
// role or explicit identities, plus resolved names, origin text, and ParticipationEditor when
// live), and Origin (held by the Details section).
import type { Schema } from "@cairn/client";
import { Link } from "react-router";

import { useRouteLookup } from "../insert/read.ts";
import { routePath } from "../routes/address.ts";
import { ParticipationEditor } from "./editors.tsx";
import { originText } from "./explain.ts";
import { foldKey } from "./folds.ts";
import { nodeOf, type NodeDetail, type Ready } from "./model.ts";
import { Section } from "./parts.tsx";
import { identityName, includedRoleLines, kindTitle, roleTitle } from "./sections.tsx";

function participationRoleKey(view: Ready, kind: string, origin: Schema<"ParticipationOrigin">): string | undefined {
  if (typeof origin !== "object") {
    return undefined;
  }
  if ("role" in origin) {
    return origin.role;
  }
  if ("default_owner" in origin) {
    return origin.default_owner;
  }
  if ("ancestor" in origin) {
    const source = nodeOf(view, origin.ancestor)?.participations?.[kind];
    return typeof source === "string" ? source : undefined;
  }
  return undefined;
}

function StaticPeopleList({ view, detail }: { view: Ready; detail: NodeDetail }) {
  const derivedKinds = Object.entries(detail.derived.participations ?? {});
  const authoredKinds = Object.entries(detail.node.participations ?? {});
  if (derivedKinds.length === 0 && authoredKinds.length === 0) {
    return <span className="muted small">No roles assigned.</span>;
  }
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
    return <StaticPeopleList view={view} detail={detail} />;
  }

  const kinds = Object.entries(detail.derived.participations ?? {});
  return (
    <>
      {kinds.length === 0 ? <span className="muted small">No one takes part yet.</span> : null}
      {kinds.length === 0 ? null : (
        <ul className="detail-list">
          {kinds.map(([kind, participation]) => {
            const roleKey = participationRoleKey(view, kind, participation.origin);
            const includeLines = roleKey === undefined ? [] : includedRoleLines(view, roleKey);
            return (
              <li key={kind} data-testid="participation" data-kind={kind}>
                <strong>{kindTitle(view, kind)}</strong>:{" "}
                {participation.identities.length === 0 ? "no one" : participation.identities.map((key) => identityName(view, key)).join(", ")}{" "}
                <span className="muted small">({originText(participation.origin, view)})</span>
                {includeLines.map((each) => (
                  <div key={each.role} className="muted small" data-testid="role-include-line">
                    {each.line}
                  </div>
                ))}
              </li>
            );
          })}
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
