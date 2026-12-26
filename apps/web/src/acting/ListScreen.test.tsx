// C9, C14: ListBody in graph-without-state mode (!live) over a route version and a route proposal
// layer (CHANGED and REMOVED rows merged inline via useRouteBefore).
import type { Schema } from "@cairn/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { SimulatedClock } from "xstate";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { ruleFoot } from "../authoring/dates.ts";
import { seeded, type Fixtures } from "../authoring/engine.test-support.ts";
import { treeOf } from "../authoring/graph.ts";
import { FakeDeriver, FakeHost } from "../data/fake.test-support.ts";
import { SessionContext } from "../data/react.ts";
import { Session } from "../data/session.ts";
import type { Ready } from "../detail/model.ts";
import { levelRequestOf } from "../journeys/requests.ts";
import { ROUTE_OFFERS, ViewStateContext, viewStateFrom, type ViewStateValue } from "../journeys/view.ts";
import { LayerContext, type Layer } from "../proposals/layer.ts";
import { routeReady, type Derived, type Shown } from "../screens/route-reads.ts";
import { ListBody } from "./ListScreen.tsx";
import type { NodeRow } from "./why.ts";

const projections = new Map<string, { rows: NodeRow[]; level: Schema<"Level"> }>();
let beforeDerived: Derived<Shown> | undefined;

vi.mock("./useRows.ts", () => ({
  useRows: (view: Ready | undefined) => ({
    rows: view === undefined ? undefined : projections.get(view.key.journey)?.rows,
    error: undefined,
  }),
}));

vi.mock("../canvas/hooks.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../canvas/hooks.ts")>();
  return {
    ...actual,
    useLevel: (held: { key: { journey: string } }) => {
      const level = projections.get(held.key.journey)?.level;
      return {
        level,
        plain: level,
        drawn: level === undefined ? undefined : new Set(level.nodes.map((node) => node.key)),
        error: undefined,
      };
    },
  };
});

vi.mock("../screens/route-views.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../screens/route-views.ts")>();
  return {
    ...actual,
    useRouteBefore: () => ({ before: beforeDerived, waiting: false }),
  };
});

let fixtures: Fixtures;
let session: Session;

beforeAll(async () => {
  fixtures = await seeded();
  const host = new FakeHost();
  const deriver = new FakeDeriver();
  const clock = new SimulatedClock();
  session = await Session.start({ host, deriver, clock, monotonic: () => clock.now() });
});

const ROUTE_VIEW_STATE = viewStateFrom(new URLSearchParams(), ROUTE_OFFERS);

function deriveRouteView(slot: string, graph: Schema<"Graph">): { shown: Derived<Shown>; ready: Ready } {
  const deployment = fixtures.deployment();
  const derived = fixtures.engine.deriveRoute({ graph, deployment });
  const rows: NodeRow[] = [];
  let cursor: number | undefined;
  do {
    const page = JSON.parse(derived.projectText({ projection: "list", query: cursor === undefined ? {} : { cursor } })) as Schema<"ListPage">;
    rows.push(...page.rows);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  const level = JSON.parse(derived.projectText(levelRequestOf(ROUTE_VIEW_STATE, "actions", [], false))) as Schema<"Level">;
  const values = derived.derived();
  derived.free();

  projections.set(slot, { rows, level });
  const shown: Derived<Shown> = {
    route: {
      header: { id: "vendor-evaluation", name: "Vendor evaluation" },
      revision: 1,
      versions: [1],
    },
    graph,
    of: 1,
    key: { journey: slot, revision: 0, today: values.today, now: `${values.today}T00:00:00Z`, deployment_revision: deployment.revision },
    derived: values,
    deployment,
    reads: `route:vendor-evaluation:1`,
    free: () => undefined,
  };
  return { shown, ready: routeReady(shown) };
}

const VIEW_VALUE: ViewStateValue = {
  state: ROUTE_VIEW_STATE,
  picks: 0,
  onState: () => undefined,
};

function renderRouteList(ready: Ready, layer?: Layer): string {
  const body = (
    <SessionContext value={session}>
      <MemoryRouter initialEntries={["/routes/vendor-evaluation?view=list"]}>
        <ViewStateContext value={VIEW_VALUE}>
          <ListBody view={ready} live={false} state={ROUTE_VIEW_STATE} picks={0} list={{ sort: undefined, columns: [] }} />
        </ViewStateContext>
      </MemoryRouter>
    </SessionContext>
  );
  return renderToStaticMarkup(layer === undefined ? body : <LayerContext value={layer}>{body}</LayerContext>);
}

describe("ListBody on a route version (!live)", () => {
  it("renders every drawn node of vendor-evaluation v1 in tree order, shows ruleFoot on n_review_opens and n_final_review, hides checkboxes, and omits stateful columns", () => {
    beforeDerived = undefined;
    const v1 = fixtures.routeVersion("vendor-evaluation", 1).graph;
    const { ready } = deriveRouteView("route:vendor-v1", v1);
    const markup = renderRouteList(ready);

    // Every drawn node appears as a list-row in tree order.
    const rowKeys = [...markup.matchAll(/data-testid="list-row"[^>]*data-node="([^"]+)"/g)].map((match) => match[1]);
    expect(rowKeys.length).toBeGreaterThan(5);
    expect(rowKeys).toContain("n_final_report");
    expect(rowKeys).toContain("n_plan_review");

    // Rule column renders ruleFoot wording for nodes with date rules (n_review_opens, n_final_review).
    const tree = treeOf(v1);
    const reviewOpens = v1.nodes?.find((node) => node.key === "n_review_opens");
    const finalReview = v1.nodes?.find((node) => node.key === "n_final_review");
    expect(reviewOpens).toBeDefined();
    expect(finalReview).toBeDefined();
    const reviewOpensRule = reviewOpens === undefined ? undefined : ruleFoot(reviewOpens, tree);
    const finalReviewRule = finalReview === undefined ? undefined : ruleFoot(finalReview, tree);
    expect(reviewOpensRule).toBe("Due 14 days before Decision meeting");
    expect(finalReviewRule).toBe("Due by Decision meeting");
    expect(markup).toContain(reviewOpensRule ?? "");
    expect(markup).toContain(finalReviewRule ?? "");
    expect(rowKeys.indexOf("n_final_review")).toBeLessThan(rowKeys.indexOf("n_final_report"));

    // Single-select only: no multi-select checkboxes or check column.
    expect(markup).toContain('data-pickable="false"');
    expect(markup).toContain('data-live="false"');
    expect(markup).not.toContain("list-checkbox");
    expect(markup).not.toContain("list-check");

    // Default route columns only: Title, Rule, Owner; no Status or Rank column.
    expect(markup).toContain('data-column="title"');
    expect(markup).toContain('data-column="rule"');
    expect(markup).toContain('data-column="owner"');
    expect(markup).not.toContain('data-column="status"');
    expect(markup).not.toContain('data-column="rank"');
    expect(markup).not.toContain('data-column="due"');
  });
});

describe("ListBody on a route proposal (!live)", () => {
  it("prepends the Change column under a route proposal layer, showing CHANGED and re-inserted REMOVED rows", () => {
    const v1 = fixtures.routeVersion("vendor-evaluation", 1).graph;
    const { shown: before } = deriveRouteView("route:vendor-before", v1);
    beforeDerived = before;

    // Build a valid after graph with n_plan_review changed and n_partner_results removed.
    const removedKey = "n_partner_results";
    const afterGraph: Schema<"Graph"> = {
      ...v1,
      nodes: (v1.nodes ?? [])
        .filter((node) => node.key !== removedKey)
        .map((node) => ({
          ...node,
          ...(node.key === "n_plan_review" ? { title: "Review plan thoroughly" } : {}),
          ...(node.requires === undefined ? {} : { requires: node.requires.filter((req) => req !== removedKey) }),
        })),
    };
    const { ready: afterReady } = deriveRouteView("route:vendor-after", afterGraph);

    const layer = {
      mode: "reviewing",
      kind: "route",
      id: "pr_route_test",
      before: undefined,
      beforeShown: before,
      removed: new Set([removedKey]),
      model: {
        marks: {
          n_plan_review: { kind: "changed" },
          [removedKey]: { kind: "removed" },
        },
      },
    } as unknown as Layer;

    const markup = renderRouteList(afterReady, layer);

    expect(markup).toContain('data-column="change"');
    expect(markup).toMatch(/data-node="n_plan_review"[^>]*data-diff="changed"/);
    expect(markup).toMatch(/data-testid="row-diff" data-diff="changed">Changed</);
    expect(markup).toMatch(/data-node="n_partner_results"[^>]*data-diff="removed"/);
    expect(markup).toMatch(/data-testid="row-diff" data-diff="removed">Removed</);
    beforeDerived = undefined;
  });
});
