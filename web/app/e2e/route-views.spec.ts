// A route has a journey's views and view state (C17, C13, C2, C9): the same View picker, Depth
// and search follow it across Graph, List and Timeline, the version it shows is picked in its
// header, and its timeline is the earliest schedule from day 0. Run on cairn demo,
// which reseeds the store on each load, so moves within a test go through links and
// `goWithin`, never a reload. What the views draw (levels, schedule, rows) is the unit tests'.
import type { Page } from "@playwright/test";

import { expect, test } from "./test.ts";

import { openRoute, pickVersion, publishProposal, startEditing, versionSelect } from "./around.ts";
import { addNode } from "./authoring.ts";
import { formField, saveForm } from "./authoring.ts";
import { publishVersionTwo } from "./proposals.ts";
import { lineBetween, pointOn } from "./canvas.ts";
import { section } from "./detail.ts";
import { expectAddress, follow, goWithin, nodeCard, readable, setDepth, settled, whenSettled } from "./shell.ts";
import { search } from "./view-state.ts";

/** The route frame's current view. */
const view = (page: Page) => page.getByTestId("route-frame");

/** Goes to `to` from the header's View picker. */
async function goToView(page: Page, to: "graph" | "list" | "timeline"): Promise<void> {
  if ((await whenSettled(page, () => view(page).getAttribute("data-screen"))) !== to) {
    await page.getByTestId("view-picker").click();
    await page.getByTestId(`view-${to}`).click();
  }
  await expect(view(page)).toHaveAttribute("data-screen", to);
}

/** The first tick's day on the timeline's axis: it moves when the axis pans. */
async function firstTickDay(page: Page): Promise<string> {
  return (await whenSettled(page, () => page.getByTestId("timeline-tick").first().getAttribute("data-day"))) ?? "";
}

/** Selects `key` on the route canvas, as a click on its card does. */
async function selectCard(page: Page, key: string): Promise<void> {
  await nodeCard(page, key).getByTestId("card-open").click();
  await expect(page).toHaveURL(new RegExp(`/nodes/${key}`));
}

test("C17, C2, C9: v cycles a route's views and m does nothing; the depth and the search follow a route across Graph, List and Timeline and the address keeps them; ?mine=1 is written away", async ({ page }) => {
  await openRoute(page, "vendor-evaluation");
  await expectAddress(page, "/routes/vendor-evaluation");
  // A route has no map: v cycles its views and m does nothing.
  await page.getByTestId("route-frame").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("v");
  await expect(view(page)).not.toHaveAttribute("data-screen", "graph");
  const after = new URL(page.url()).search;
  await page.keyboard.press("m");
  expect(new URL(page.url()).search).toBe(after);
  await goToView(page, "graph");
  await setDepth(page, "Stages");
  await search(page, "kickoff");
  for (const to of ["list", "timeline", "graph"] as const) {
    await goToView(page, to);
    await expect(page.getByTestId("depth-button")).toHaveAccessibleName("Depth: Stages");
    await expect(page.getByTestId("toolbar-search")).toHaveValue("kickoff");
    const url = new URL(page.url());
    expect(url.searchParams.get("depth")).toBe("stages");
    expect(url.searchParams.get("q")).toBe("kickoff");
    // The graph is the address's default and writes no view.
    expect(url.searchParams.get("view")).toBe(to === "graph" ? null : to);
  }
  // Emptying the box takes the search off at once, on any view: no filter stays on unseen.
  await page.getByTestId("toolbar-search").fill("");
  await expect.poll(() => new URL(page.url()).searchParams.has("q")).toBe(false);
  // A route has no owners: ?mine=1 lists every node and is normalised away.
  await follow(page, "/routes/vendor-evaluation?mine=1&view=list");
  await expect(page.getByTestId("list-row").first()).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has("mine")).toBe(false);
  await expect(view(page)).toHaveAttribute("data-screen", "list");
});

test("C19: the latest version shows without a version in the address, in edit mode too, and a saved link to a version stays that version; the version selector names the graph shown, and picking an older version shows its card and keeps the view and the depth", async ({ page }) => {
  await publishVersionTwo(page);
  expect(new URL(page.url()).searchParams.get("version")).toBeNull();
  await startEditing(page);
  expect(new URL(page.url()).searchParams.get("version")).toBeNull();
  // The first edit moves the page to a proposal, which publishes the third version when it is applied.
  await expect(page.getByTestId("edit-line")).toContainText("Your changes collect in a proposal until you publish them");
  const key = await addNode(page, "action", "An extra step");
  await expect(page).toHaveURL(new RegExp(`/routes/vendor-evaluation/proposals/[^/]+/nodes/${key}.*edit=on`));
  await expect(nodeCard(page, key)).toHaveAttribute("data-diff", "added");
  await expect(page.getByTestId("apply-proposal")).toContainText("Publish version 3");
  await publishProposal(page);
  await expect(versionSelect(page)).toContainText("Version 3");
  await expect(page).not.toHaveURL(/edit=on/);
  // Version 2 by name stays version 2 once a third is published.
  await goWithin(page, "/routes/vendor-evaluation?version=2");
  await expect(versionSelect(page)).toContainText("Version 2");
  await goToView(page, "list");
  await setDepth(page, "Stages");
  await pickVersion(page, 1);
  const url = new URL(page.url());
  expect(url.searchParams.get("version")).toBe("1");
  expect(url.searchParams.get("view")).toBe("list");
  expect(url.searchParams.get("depth")).toBe("stages");
  // An older version has no primary: its card says so and points to the latest.
  await expect(page.getByTestId("edit-route")).toHaveCount(0);
  await expect(page.getByTestId("older-version")).toBeVisible();
  await expect(page.getByTestId("version-card")).toBeVisible();
  await expect(page.locator('[data-testid="version-journey"][data-journey="j_vendor_eval"]')).toBeVisible();
});

/** The route timeline lays the product launch from day 0: the feature bar starts at the start line, the launch ends it, and a title opens the node. */
async function timelineLaysFromDayZero(page: Page): Promise<void> {
  await goToView(page, "timeline");
  await expect(page.getByTestId("timeline-track").first()).toBeVisible();
  const chart = page.getByTestId("timeline");
  await expect(chart).toHaveAttribute("data-end", "n_launch");
  const features = page.locator('[data-testid="timeline-entry"][data-node="n_features"]');
  await expect(features).toBeVisible();
  // Its bar starts on the start line (day 0): the bar's left edge is the line's.
  const [line, bar] = await whenSettled(page, () =>
    Promise.all([page.locator("line.timeline-today").first().boundingBox(), page.locator('[data-testid="timeline-track"][data-node="n_features"] .timeline-mark').first().boundingBox()]),
  );
  expect(line).not.toBeNull();
  expect(bar).not.toBeNull();
  expect(Math.abs((bar?.x ?? -99) - (line?.x ?? 99))).toBeLessThan(3);
  await features.getByRole("link").click();
  await expect(page).toHaveURL(/\/nodes\/n_features/);
}

test("C13: the route timeline lays the product launch from day 0, panning its axis moves it and Fit brings the span back; a track opens its node, on the latest version and on a version the address names", async ({ page }) => {
  await openRoute(page, "product-launch");
  await timelineLaysFromDayZero(page);
  const fitted = await firstTickDay(page);
  await page.getByTestId("timeline").hover();
  await page.mouse.wheel(300, 0);
  await expect.poll(() => firstTickDay(page)).not.toBe(fitted);
  await page.getByTestId("timeline-reset").click();
  await expect.poll(() => firstTickDay(page)).toBe(fitted);
  // The title link selected n_features, so a track of another node shows the track's own selection.
  await page.locator('[data-testid="timeline-track"][data-node="n_launch"] .timeline-hit').click();
  await expect(page).toHaveURL(/\/nodes\/n_launch/);
  await goWithin(page, "/routes/product-launch?version=1&view=timeline");
  await expect(page.getByTestId("version-card")).toBeVisible();
  await expect(view(page)).toHaveAttribute("data-screen", "timeline");
  await page.locator('[data-testid="timeline-track"][data-node="n_features"] .timeline-hit').click();
  await expect(page).toHaveURL(/\/routes\/product-launch\/nodes\/n_features\?version=1/);
  await expect(page.getByTestId("node-detail")).toHaveAttribute("data-node", "n_features");
});

/** Selecting a node on a route in edit mode traces it: tagged cards, faded others, and a contributor's mark; an edit keeps the trace on the edited graph. */
async function draftTraces(page: Page): Promise<void> {
  await selectCard(page, "n_plan_review");
  await expect(nodeCard(page, "n_plan_draft")).toHaveAttribute("data-trace", "needs");
  await expect(nodeCard(page, "n_baseline")).toHaveAttribute("data-trace", "unblocks");
  await expect(nodeCard(page, "n_who_owns")).toHaveClass(/node-faded/);
  // A node that adds to the selected node's gravity says so on its tag; a group, which weighs nothing, does not.
  await expect(nodeCard(page, "n_baseline").getByTestId("card-mark")).toHaveAttribute("data-contributor", "");
  await expect(nodeCard(page, "n_testing").getByTestId("card-mark")).not.toHaveAttribute("data-contributor", "");
  // An edit while a node is traced keeps the trace on the edited graph.
  await formField(page, "title").getByRole("textbox").fill("Review the plan twice");
  await saveForm(page);
  await expect(nodeCard(page, "n_plan_review").getByTestId("title")).toHaveText("Review the plan twice");
  await expect(nodeCard(page, "n_plan_draft")).toHaveAttribute("data-trace", "needs");
  await expect(nodeCard(page, "n_baseline")).toHaveAttribute("data-trace", "unblocks");
}

test("C7: selecting a node on a route in edit mode traces it, as on a journey, through an edit", async ({ page }) => {
  await readable(page);
  await openRoute(page, "vendor-evaluation");
  await startEditing(page);
  await draftTraces(page);
});

/** On a version the inspector put away comes back when the same node is picked again from the List and the Timeline. */
async function putAwayInspectorReturns(page: Page): Promise<void> {
  await selectCard(page, "n_plan_review");
  await expect(page.getByTestId("node-detail")).toBeVisible();
  await page.keyboard.press("]");
  await expect(page.getByTestId("node-detail")).toBeHidden();
  await goToView(page, "list");
  await page.locator('[data-testid="list-row"][data-node="n_plan_review"] a[data-node="n_plan_review"]').click();
  await expect(page.getByTestId("node-detail")).toBeVisible();
  await page.keyboard.press("]");
  await goToView(page, "timeline");
  await page.locator('[data-testid="timeline-track"][data-node="n_plan_review"] .timeline-hit').click();
  await expect(page.getByTestId("node-detail")).toBeVisible();
}

test("C7, C19: a node of a published version is selected as in edit mode: its address keeps the version, its panel is read only, it traces (Reveal and Hide at Stages, and a hidden-prerequisites marker with nothing selected), a search that hides it still draws it on every view, Esc clears it, and a version's node says when it applies", async ({ page }) => {
  await readable(page);
  await openRoute(page, "vendor-evaluation", "?version=1");
  await selectCard(page, "n_plan_review");
  await expect(page).toHaveURL(/\/routes\/vendor-evaluation\/nodes\/n_plan_review\?version=1/);
  await expect(page.getByTestId("node-detail")).toHaveAttribute("data-node", "n_plan_review");
  await expect(page.getByTestId("authoring")).toHaveCount(0);
  await expect(nodeCard(page, "n_plan_draft")).toHaveAttribute("data-trace", "needs");
  // A search that hides the selected node still draws it, on every view.
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_plan_review?version=1&q=zzzz-no-match");
  await expect(nodeCard(page, "n_plan_review")).toBeVisible();
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_plan_review?version=1&q=zzzz-no-match&view=list");
  await expect(page.locator('[data-testid="list-row"][data-node="n_plan_review"]')).toBeVisible();
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_plan_review?version=1&q=zzzz-no-match&view=timeline");
  await expect(page.locator('[data-testid="timeline-track"][data-node="n_plan_review"]')).toBeVisible();
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_plan_review?version=1&q=zzzz-no-match");
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/\/nodes\//);
  await expect(page).toHaveURL(/version=1/);
  await goWithin(page, "/routes/vendor-evaluation?version=1");
  await putAwayInspectorReturns(page);
  // At Stages a folded stage traces what is folded into it; Reveal draws the nodes it reaches and Hide takes them off.
  await goWithin(page, "/routes/vendor-evaluation?version=1&depth=stages");
  await selectCard(page, "n_setup");
  await expect(nodeCard(page, "n_reporting").getByTestId("card-mark")).toHaveText("unblocks");
  await page.getByTestId("trace-reveal").click();
  await expect(page.getByTestId("trace-reveal")).toHaveText("Hide revealed nodes");
  await page.getByTestId("trace-reveal").click();
  await expect(page.getByTestId("trace-reveal")).toContainText("Reveal");
  // With nothing selected, a hidden-prerequisites marker selects its node and traces it.
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/\/nodes\//);
  await expect(page.getByTestId("card-mark")).toHaveCount(0);
  await page.getByTestId("hidden-prerequisites").first().click();
  await expect(page).toHaveURL(/\/nodes\/n_.*version=1/);
  await expect(page.getByTestId("card-mark").first()).toBeVisible();
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_partner_results?version=1");
  // Its own node has no condition; the one it follows is its container's, named and linked.
  await section(page.getByTestId("node-detail"), "applies");
  await expect(page.getByTestId("applies").locator('li[data-node="n_partner_led"]')).toContainText("Applies only if ");
  // A top-level group is a stage here as on the canvas; a nested one stays a group.
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_testing?version=1");
  await expect(page.getByTestId("node-detail")).toContainText("stage");
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_partner_led?version=1");
  await expect(page.getByTestId("detail-header")).toContainText("group");
  await expect(page.getByTestId("detail-header")).toContainText("Testing");
  await section(page.getByTestId("node-detail"), "contents");
  await expect(page.getByTestId("contents").locator('li[data-node="n_partner_results"]')).toBeVisible();
});

/** Clicks the line between two cards on the route canvas. */
async function clickLine(page: Page, from: string, to: string): Promise<void> {
  await settled(page);
  const at = await pointOn(lineBetween(page, from, to));
  await page.mouse.click(at.x, at.y);
}

/** On a version a line opens its card: the address keeps the version, the card says no state, a row's link opens the read-only panel, and the empty canvas clears it. */
async function versionLineOpensCard(page: Page): Promise<void> {
  await openRoute(page, "vendor-evaluation", "?version=1&depth=stages");
  await clickLine(page, "n_setup", "n_testing");
  await expect(page).toHaveURL(/\/routes\/vendor-evaluation\/edges\/n_setup~n_testing\?.*version=1/);
  const card = page.getByTestId("edge-card");
  await expect(card).toBeVisible();
  await expect(lineBetween(page, "n_setup", "n_testing")).toHaveClass(/line-selected/);
  // The folded stages stand for the link between the nodes inside them, which has no state on a route.
  const row = card.locator('[data-requirement="n_plan"][data-dependent="n_comparison_set"]');
  await expect(row).toBeVisible();
  await expect(card.locator("[data-waits]")).toHaveCount(0);
  await row.getByRole("link", { name: "Comparison set" }).click();
  await expect(page).toHaveURL(/\/routes\/vendor-evaluation\/nodes\/n_comparison_set\?.*version=1/);
  await expect(page.getByTestId("node-detail")).toBeVisible();
  await page.goBack();
  const pane = (await whenSettled(page, () => page.locator(".react-flow__pane").boundingBox())) ?? { x: 0, y: 0, width: 0, height: 0 };
  await page.mouse.click(pane.x + pane.width - 12, pane.y + pane.height - 60);
  await expect(page).toHaveURL(/\/routes\/vendor-evaluation\?.*version=1/);
  await expect(card).toHaveCount(0);
}

test("C1, C7, C19: a line on a route opens its card: on a version the address keeps the version and the card says no state, a row's link opens the read-only panel, and the empty canvas clears it; in edit mode it takes the version card's place, a second click brings a hidden inspector back, and Esc brings the version card back", async ({ page }) => {
  await readable(page);
  await versionLineOpensCard(page);
  await openRoute(page, "vendor-evaluation");
  await startEditing(page);
  await clickLine(page, "n_access", "n_plan");
  await expect(page.getByTestId("edge-card")).toHaveAttribute("data-from", "n_access");
  await expect(page.getByTestId("version-card")).toHaveCount(0);
  await page.keyboard.press("]");
  await expect(page.getByTestId("edge-card")).toBeHidden();
  await clickLine(page, "n_access", "n_plan");
  await expect(page.getByTestId("edge-card")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/routes\/vendor-evaluation(\?|$)/);
  await expect(page.getByTestId("version-card")).toBeVisible();
});
