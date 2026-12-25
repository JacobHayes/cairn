// Violation mark component, node-mapping helper, roll-up formatting, and card head geometry.
import { ReactFlowProvider } from "@xyflow/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import "../canvas/measure.test-support.ts";
import { cardFinding, rolledUpViolations, violationsByNode, type Card } from "../canvas/model.ts";
import { CardActionsContext, NodeCard, type CardData } from "../canvas/NodeCard.tsx";
import type { Violation } from "../data/writes.ts";
import { Finding } from "./Finding.tsx";
import { NODE_GONE } from "./gone.ts";

const nodeViolation = (node: string, message: string, code: Violation["code"] = "unresolved_reference"): Violation => ({
  code,
  message,
  at: { subject: { node } },
});

const routeViolation = (message: string, code: Violation["code"] = "unresolved_reference"): Violation => ({
  code,
  message,
  at: { subject: { route: "vendor-evaluation" } },
});

describe("violationsByNode", () => {
  const graph = [
    { key: "n_setup", title: "Setup" },
    { key: "n_plan_review", title: "Review the plan" },
  ];

  it("maps node-targeted violations on rendered nodes and omits graph-level violations", () => {
    const violations = [
      nodeViolation("n_plan_review", "Review the plan requires a node that is not in the graph."),
      routeViolation("The route has no stages."),
    ];
    const byNode = violationsByNode(violations, graph);
    expect([...byNode.keys()]).toEqual(["n_plan_review"]);
    expect(byNode.get("n_plan_review")?.map((v) => v.message)).toEqual([
      "Review the plan requires a node that is not in the graph.",
    ]);
  });

  it("omits an invalid add_node whose target is absent from the displayed graph (so the rail keeps it)", () => {
    const violations = [
      nodeViolation("n_new_invalid", "Title cannot be empty."),
      nodeViolation("n_plan_review", "Review the plan requires a missing node."),
    ];
    const onBefore = violationsByNode(violations, graph);
    expect(onBefore.has("n_new_invalid")).toBe(false);
    expect(onBefore.has("n_plan_review")).toBe(true);

    // When the node is present in the graph (e.g. live edit preview), it maps to that key.
    const onWithNew = violationsByNode(violations, [...graph, { key: "n_new_invalid", title: "" }]);
    expect(onWithNew.get("n_new_invalid")?.[0]?.message).toBe("Title cannot be empty.");
  });
});

describe("rolledUpViolations", () => {
  const titles = new Map<string, string>([
    ["n_a", "Purchase or research"],
    ["n_b", "Test workload"],
    ["n_c", "Security review"],
    ["n_d", "Legal sign-off"],
  ]);
  const titleOf = (key: string) => titles.get(key);

  it("formats 2 violated descendants with count 2 and both quoted titles (no raw keys)", () => {
    const byNode = violationsByNode([
      nodeViolation("n_a", "Broken A"),
      nodeViolation("n_b", "Broken B"),
    ]);
    const rolled = rolledUpViolations(["n_a", "n_b"], byNode, titleOf);
    expect(rolled).toEqual({
      count: 2,
      nodes: ["n_a", "n_b"],
      tip: '2 inside: "Purchase or research", "Test workload"',
    });
    expect(rolled?.tip).not.toContain("n_a");
    expect(rolled?.tip).not.toContain("n_b");
  });

  it("formats 4 violated descendants with 3 titles plus 'and 1 more'", () => {
    const byNode = violationsByNode([
      nodeViolation("n_a", "Broken A"),
      nodeViolation("n_b", "Broken B"),
      nodeViolation("n_c", "Broken C"),
      nodeViolation("n_d", "Broken D"),
    ]);
    const rolled = rolledUpViolations(["n_a", "n_b", "n_c", "n_d"], byNode, titleOf);
    expect(rolled?.count).toBe(4);
    expect(rolled?.tip).toBe('4 inside: "Purchase or research", "Test workload", "Security review", and 1 more');
  });

  it("never prints raw keys when a descendant title is missing", () => {
    const byNode = violationsByNode([nodeViolation("n_missing_key", "Broken")]);
    const rolled = rolledUpViolations(["n_missing_key"], byNode, () => undefined);
    expect(rolled?.tip).toBe(`1 inside: "${NODE_GONE}"`);
    expect(rolled?.tip).not.toContain("n_missing_key");
  });
});

describe("Finding component", () => {
  it("renders a 16px square toggletip button with no dismiss control and one line per message", () => {
    const html = renderToStaticMarkup(
      <Finding messages={["First rule broken.", "Second rule broken."]} />,
    );
    expect(html).toContain('data-testid="violation-mark"');
    expect(html).toContain('data-tip-tap=""');
    expect(html).toContain('width="16" height="16"');
    expect(html).toContain("<rect ");
    expect(html).toContain("First rule broken.");
    expect(html).toContain("Second rule broken.");
    expect(html).not.toContain("Dismiss");
  });
});

describe("card head geometry with a violation mark", () => {
  it("places the 16px mark at the end of the card head before collapse, leaving the title row untouched", () => {
    const card: Card = {
      key: "n_setup",
      kind: "group",
      title: "Setup",
      parent: undefined,
      stage: true,
      collapsed: true,
      rolledUp: ["n_a", "n_b"],
      hiddenPrerequisites: [],
      matched: false,
      journey: undefined,
    };
    const byNode = violationsByNode([
      nodeViolation("n_a", "Broken A"),
      nodeViolation("n_b", "Broken B"),
    ]);
    const titles = new Map([["n_a", "Purchase or research"], ["n_b", "Test workload"]]);
    const finding = cardFinding(card, byNode, (key) => titles.get(key));
    const data: CardData = {
      card,
      overlay: undefined,
      faded: false,
      selected: false,
      picked: false,
      header: undefined,
      place: { x: 0, y: 0 },
      lens: undefined,
      edgeEnd: false,
      collapsible: false,
      tile: undefined,
      finding,
    };
    const props = { id: card.key, type: "card", data, width: 240, height: 100 } as unknown as Parameters<typeof NodeCard>[0];
    const html = renderToStaticMarkup(
      <ReactFlowProvider>
        <CardActionsContext value={{ open: () => undefined, expand: () => undefined, trace: undefined, title: (key) => titles.get(key) ?? NODE_GONE, menu: undefined }}>
          <NodeCard {...props} />
        </CardActionsContext>
      </ReactFlowProvider>,
    );
    const headEnd = html.indexOf('<div class="node-title-row"');
    const headHtml = html.slice(0, headEnd);
    const titleHtml = html.slice(headEnd);
    expect(headHtml).toContain('data-testid="violation-mark"');
    expect(headHtml).toContain('data-count="2"');
    expect(headHtml.indexOf('data-testid="violation-mark"')).toBeLessThan(headHtml.indexOf('data-testid="card-expand"'));
    expect(titleHtml).not.toContain('data-testid="violation-mark"');

    // Verify CSS guarantees: mark is 16px flex: none while kind label yields first.
    const appCss = readFileSync(resolve(import.meta.dirname, "app.css"), "utf8");
    const canvasCss = readFileSync(resolve(import.meta.dirname, "../canvas/canvas.css"), "utf8");
    expect(appCss).toMatch(/\.finding-mark\s*\{[^}]*flex:\s*none;[^}]*width:\s*16px;[^}]*height:\s*16px;/s);
    expect(canvasCss).toMatch(/\.node-head\s*>\s*:is\([^)]*\.finding-mark[^)]*\)\s*\{\s*flex:\s*none;/s);
    expect(canvasCss).toMatch(/\.node-head-label\s*\{[^}]*flex:\s*0 1 auto;/s);
  });
});
