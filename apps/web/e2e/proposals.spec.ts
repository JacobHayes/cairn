// Proposal review in the browser, on cairn demo: the one flow, a breakdown of a
// journey's placeholder reviewed and applied (B10, C14), where the review screen meets the
// canvas, the inspector and the host. What a proposal offers, blocks and reads as stale is model and host tests'.
import type { Page } from "@playwright/test";

import { expect, test } from "./test.ts";

import { DESKTOP_MIN } from "../src/shell/breakpoints.ts";
import { openJourneyCard } from "./around.ts";
import { addNode, formField, openEditing } from "./authoring.ts";
import { lineBetween, pointOn } from "./canvas.ts";
import { apply, blockers, discard, draftBreakdown, graphRoom, marginIn, moveJourneyOn, reviewOpen } from "./proposals.ts";
import { derivedRevision, expectAddress, goTo, nodeCard, open, openFromCanvas, readable, setDepth, syncChip, whenSettled } from "./shell.ts";

/** The drafted proposal is listed in its journey's Proposals tab and on Home, and opens under the journey. */
async function proposalIsListed(page: Page, journey: string, reviewed: string): Promise<void> {
  // Away from it: the journey's tab names it, and its row opens the same address.
  await open(page, `/journeys/${journey}`);
  await expect(page.getByTestId("tab-proposals")).toContainText("1");
  await page.getByTestId("tab-proposals").click();
  await page.getByTestId("proposals-pane").getByTestId("proposal-row").getByRole("link").click();
  await reviewOpen(page);
  await expectAddress(page, reviewed);
  // The address of the list opens the journey with the tab in view.
  await open(page, `/journeys/${journey}/proposals`);
  await expect(page.getByTestId("tab-proposals")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("proposals-panel").getByTestId("proposal-row")).toHaveCount(1);
  // Home waits on it too, in a fold after the journeys, beside the fixtures' open proposals.
  await open(page, "/");
  await page.getByTestId("home-proposals").locator("summary").click();
  await page.getByTestId("home-proposals").getByTestId("proposal-row").locator(`a[href="${reviewed}"]`).click();
  await reviewOpen(page);
  await expectAddress(page, reviewed);
  // The Proposals tab stays the pane's choice; the review's rail is under Inspector.
  await page.getByRole("tab", { name: "Inspector" }).click();
}

/** The drafted proposal is one click away in Recent, and its added piece is marked in the list. */
async function proposalIsRead(page: Page): Promise<void> {
  await syncChip(page).click();
  await expect(page.getByTestId("sync-popover").getByTestId("sync-recent").filter({ hasText: "Drafted a proposal" }).getByRole("button", { name: "Review it" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sync-popover")).toHaveCount(0);
  await goTo(page, "list");
  await expect(page.locator('[data-testid="list-row"][data-diff="added"]')).toHaveCount(1);
}

test("B10, C14: a breakdown is listed on its journey and on Home, read as one added row, then applied", async ({ page }) => {
  const { journey, reviewed } = await draftBreakdown(page);
  await proposalIsListed(page, journey, reviewed);
  await page.setViewportSize({ width: 1440, height: 768 });
  await setDepth(page, "Actions");
  await proposalIsRead(page);
  await apply(page);
  // Apply leaves the layer for the journey itself, in the view it was reviewed in, with the new piece in it.
  expect(new URL(page.url()).pathname).toBe(`/journeys/${journey}`);
  await expect(page.locator('[data-testid="list-row"]', { hasText: "Size the workload" })).toBeVisible();
  // The toast links back to the proposal, which stays open for links and draws the journey under a band saying it was applied.
  await page.getByTestId("toast-link").click();
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "applied");
  expect(new URL(page.url()).pathname).toBe(reviewed);
  await expect(page.locator('[data-testid="list-row"]', { hasText: "Size the workload" })).toBeVisible();
  await page.getByTestId("close-layer").click();
  await expect(page.getByTestId("layer-band")).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe(`/journeys/${journey}`);
});

/** Proposes saving `journey` as the new route `route`, as a person does from its menu, and opens the review. */
async function proposeSavingAsRoute(page: Page, journey: string, route: string): Promise<string> {
  await openJourneyCard(page, journey);
  await page.getByTestId("journey-menu").click();
  await page.getByTestId("menu-save").click();
  await page.getByTestId("save-as-route-flow").getByLabel("Route id").fill(route);
  await page.getByTestId("save-as-route-flow").getByRole("button", { name: "Propose saving it as a route" }).click();
  await reviewOpen(page);
  const layered = new URL(page.url()).pathname;
  expect(layered).toMatch(new RegExp(`^/routes/${route}/proposals/pr_[0-9a-f]+$`));
  return layered;
}

test("C14, A11: saving a journey as a route is reviewed over the route's own page, in every view, and applied", async ({ page }) => {
  const layered = await proposeSavingAsRoute(page, "j_vendor_eval", "r_saved");
  // The route's own views stay under the layer: a switch keeps the proposal in the address.
  // Every node of the route it creates is marked added, in the list and on the timeline alike.
  const added = { list: '[data-testid="list-row"][data-diff="added"]', timeline: '[data-diff="added"] [data-testid="timeline-words"]' };
  for (const to of ["list", "timeline"] as const) {
    await page.getByTestId("view-picker").click();
    await page.getByTestId(`view-${to}`).click();
    await expect(page.getByTestId("route-frame")).toHaveAttribute("data-screen", to);
    await expect(page.locator(added[to]).first()).toBeVisible();
    await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "reviewing");
    expect(new URL(page.url()).pathname).toBe(layered);
  }
  await page.getByTestId("view-picker").click();
  await page.getByTestId("view-graph").click();
  await apply(page);
  // Apply lands on the new route itself, and its graph draws the nodes the proposal saved.
  expect(new URL(page.url()).pathname).toBe("/routes/r_saved");
  await expect(page.getByTestId("route-frame")).toBeVisible();
  // The focus moves with the person: to the result's heading, since the Apply they pressed is gone.
  await expect(page.locator("main h1")).toBeFocused();
  const kickoff = page.getByTestId("node-card").filter({ hasText: "Kickoff" }).first();
  await expect(kickoff).toBeVisible();
  const node = (await whenSettled(page, () => kickoff.getAttribute("data-node"))) ?? "";
  // The proposal's own address stays open for links: the route as it is, under a band saying it was applied.
  await page.getByTestId("toast-link").click();
  expect(new URL(page.url()).pathname).toBe(layered);
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "applied");
  await expect(page.getByTestId("layer-band")).toContainText(/was applied by .+ on [A-Z][a-z]{2} \d{1,2}/);
  await expect(nodeCard(page, node)).toBeVisible();
  await expect(page.getByTestId("proposal-rail")).toBeVisible();
  // A line addressed there is the route's own line card, with no closed proposal's rail beside it.
  const line = page.getByTestId("edge-line").first();
  const [from, to] = await whenSettled(page, async () => [await line.getAttribute("data-from"), await line.getAttribute("data-to")]);
  await open(page, `${layered}/edges/${from ?? ""}~${to ?? ""}`);
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "applied");
  await expect(page.getByTestId("edge-card")).toHaveCount(1);
  await expect(page.getByTestId("proposal-rail")).toHaveCount(0);
  await open(page, layered);
  // A node picked there opens the route's own inspector, not the proposal's.
  await nodeCard(page, node).getByTestId("card-open").dispatchEvent("click");
  await expect(page.getByTestId("proposal-rail")).toHaveCount(0);
  await expect(page.locator(".inspector")).toContainText("Kickoff");
  // Its button leads to the route, with the node picked still picked.
  await page.getByTestId("close-layer").click();
  expect(new URL(page.url()).pathname).toBe(`/routes/r_saved/nodes/${node}`);
});

test("I6: a journey saved as a route takes edits like any proposal, and once edited still names the journey", async ({ page }) => {
  const layered = await proposeSavingAsRoute(page, "j_vendor_eval", "r_edited");
  await expect(page.getByTestId("proposal-rail")).toContainText("saved from");
  await page.getByTestId("edit-proposal").click();
  const key = await addNode(page, "action", "A step the journey lacks");
  // The edit lands in the same proposal, with the node marked added.
  expect(new URL(page.url()).pathname).toMatch(new RegExp(`^${layered}/nodes/${key}$`));
  await expect(nodeCard(page, key)).toHaveAttribute("data-diff", "added");
  await open(page, layered);
  const rail = await reviewOpen(page);
  await expect(rail).toContainText("saved from");
  await expect(nodeCard(page, key)).toHaveAttribute("data-diff", "added");
});

test("C14, C16: discarding the proposal that saves a journey as a route lands on the routes, and its address then shows the band and the closed card", async ({ page }) => {
  const layered = await proposeSavingAsRoute(page, "j_vendor_eval", "r_unsaved");
  await discard(page);
  expect(new URL(page.url()).pathname).toBe("/routes");
  await open(page, layered);
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "discarded");
  await expect(page.getByTestId("proposal-rail")).toHaveAttribute("data-mode", "discarded");
  await expect(page.getByTestId("layer-band")).toContainText(/was discarded by .+ on [A-Z][a-z]{2} \d{1,2}/);
  await expect(page.getByTestId("rail-outline")).toContainText("Would have created the route");
  await expect(page.getByText("This route does not exist")).toHaveCount(0);
  await page.getByTestId("close-layer").click();
  expect(new URL(page.url()).pathname).toBe("/routes");
});

/** Drafts, through the API, a proposal that creates the journey `journey` from the vendor evaluation's first version. */
async function draftCreatingJourney(page: Page, journey: string): Promise<string> {
  const proposal = `pr_${crypto.randomUUID().replaceAll("-", "")}`;
  const response = await page.request.post(`/api/journeys/${journey}/patches`, {
    data: {
      note: "Start the review",
      proposal,
      patch: { id: `p_${crypto.randomUUID().replaceAll("-", "")}`, target: { journey }, base_revision: 0, mutations: [{ op: "create_journey", name: "Proposed review", from: { route: "vendor-evaluation", version: 1 } }] },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return `/journeys/${journey}/proposals/${proposal}`;
}

test("C11, C14: applying the proposal that creates a journey lands on the new journey's decision walkthrough", async ({ page }) => {
  const layered = await draftCreatingJourney(page, "j_proposed_apply");
  await open(page, layered);
  await reviewOpen(page);
  await apply(page);
  await expectAddress(page, "/journeys/j_proposed_apply?view=walk&depth=decisions");
  await expect(page.getByTestId("nothing-to-draw")).toHaveCount(0);
  await expect(page.getByTestId("journey-missing")).toHaveCount(0);
  await expect(page.getByTestId("journey-frame")).toHaveAttribute("data-screen", "walk");
  // The toast's link opens the proposal at its address, which draws the journey it made under a band saying so.
  await page.getByTestId("toast-link").click();
  expect(new URL(page.url()).pathname).toBe(layered);
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "applied");
  await expect(page.getByTestId("rail-outline")).toContainText("Created the journey");
  await expect(page.getByTestId("journey-frame")).toBeVisible();
  await page.getByTestId("close-layer").click();
  await expectAddress(page, "/journeys/j_proposed_apply?view=walk&depth=decisions");
});

test("C14, C16: discarding the proposal that creates a journey lands on the journeys, and its address then shows the band and the closed card, not a journey that does not exist", async ({ page }) => {
  const layered = await draftCreatingJourney(page, "j_proposed_discard");
  await open(page, layered);
  await reviewOpen(page);
  await discard(page);
  expect(new URL(page.url()).pathname).toBe("/journeys");
  await open(page, layered);
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "discarded");
  await expect(page.getByTestId("proposal-rail")).toHaveAttribute("data-mode", "discarded");
  await expect(page.getByTestId("nothing-to-draw")).toHaveCount(0);
  await expect(page.getByTestId("journey-missing")).toHaveCount(0);
  await page.getByTestId("close-layer").click();
  expect(new URL(page.url()).pathname).toBe("/journeys");
});

test("I6, C14: a proposal ten changes behind tells the newest three, and a press tells the other seven", async ({ page }) => {
  const { journey, reviewed } = await draftBreakdown(page);
  const names = await moveJourneyOn(page, journey, 10);
  await open(page, reviewed);
  await reviewOpen(page);
  const stale = page.getByTestId("stale");
  const told = stale.getByTestId("history-patch");
  await expect(told).toHaveCount(3);
  await expect(stale.getByTestId("intervening-more")).toHaveText("and 7 more since it was drafted");
  // The three are the newest, each with the reason it was given.
  const notes = stale.getByTestId("history-note");
  await expect(notes).toHaveText(names.slice(-3));
  await stale.getByTestId("intervening-more").click();
  await expect(told).toHaveCount(10);
  await expect(notes).toHaveText(names);
  // Every one of the ten reads whole: the oldest and the newest each lie inside the panel, which grows (the inspector scrolls) rather than cutting its list.
  for (const note of [notes.first(), notes.last()]) {
    await note.scrollIntoViewIfNeeded();
    await expect(note).toBeInViewport({ ratio: 1 });
    const inside = await whenSettled(page, async () => {
      const [inner, outer] = await Promise.all([note.boundingBox(), stale.boundingBox()]);
      return inner !== null && outer !== null && inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height;
    });
    expect(inside).toBe(true);
  }
  // Apply is held by the refresh alone, and pressing it brings that explanation into focus.
  await page.getByTestId("apply-proposal").click({ force: true });
  await expect(stale).toBeFocused();
});

// C14: the layer opens the graph framed on what the proposal changes, whole in the room the sheet leaves, and never so far out that a card's title cannot be read.
const LEGIBLE = 0.75;

/** Away and back at `size`, so the canvas opens afresh there: the first change is framed with a margin, legible and drawn to read. */
async function firstChangeFramed(page: Page, journey: string, layered: string, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await open(page, `/journeys/${journey}`);
  await open(page, `${layered}?depth=actions`);
  await reviewOpen(page);
  // The first change in the rail's order is the first node the proposal marks.
  const card = page.locator('[data-testid="node-card"][data-diff]');
  await expect(card.first()).toBeVisible();
  const node = (await whenSettled(page, () => card.first().getAttribute("data-node"))) ?? "";
  await expect.poll(async () => (await marginIn(page, node, await graphRoom(page))) >= 8).toBe(true);
  expect((await graphRoom(page)).zoom).toBeGreaterThanOrEqual(LEGIBLE - 0.001);
  if (size.width < DESKTOP_MIN) {
    // At the sheet's peek Apply is already in view.
    const [holds, sheet] = await whenSettled(page, () => Promise.all([page.getByTestId("apply-proposal").boundingBox(), page.locator(".inspector").locator("xpath=..").boundingBox()]));
    expect((holds?.y ?? 0) + (holds?.height ?? 0)).toBeLessThanOrEqual((sheet?.y ?? 0) + (sheet?.height ?? 0));
  }
}

test("C14: on a desktop and then a phone the layer opens the graph on its first change, framed with a margin and legible", async ({ page }) => {
  const { journey, reviewed: layered } = await draftBreakdown(page);
  await firstChangeFramed(page, journey, layered, { width: 1440, height: 768 });
  await firstChangeFramed(page, journey, layered, { width: 390, height: 844 });
});

test("C14, I6: a journey proposal offers Edit mode that saves additions directly into the proposal, and Drop removes a change immediately", async ({ page }) => {
  await draftBreakdown(page);
  await page.getByTestId("edit-proposal").click();
  await expect(page.getByTestId("edit-line")).toContainText("Changes save into the proposal.");
  const key = await addNode(page, "action", "Extra step");
  await expect(nodeCard(page, key)).toHaveAttribute("data-diff", "added");
  await page.getByTestId("edit-done").click();
  await page.getByTestId("back-to-proposal").click();
  const changes = page.getByTestId("all-changes");
  if ((await whenSettled(page, () => changes.getAttribute("open"))) === null) {
    await changes.locator("summary").first().click();
  }
  const added = page.locator('[data-testid="change"][data-op="add_node"]', { hasText: "Extra step" });
  await expect(added).toBeVisible();
  await added.getByRole("button", { name: "Drop" }).click();
  await expect(added).toHaveCount(0);
  await expect(page.getByTestId("unsaved")).toHaveCount(0);
});

test("C14, B8: resolving review item choices saves immediately and enables Apply with no Save the edits button", async ({ page }) => {
  await open(page, "/routes/platform-hiring/proposals/pr_save_hiring");
  await reviewOpen(page);
  await expect(page.getByTestId("save-proposal")).toHaveCount(0);
  await expect(page.getByTestId("apply-proposal")).toHaveAttribute("data-blockers", /unresolved/);
  // Resolve every pending identity mapping in turn.
  for (;;) {
    const item = page.getByTestId("to-decide-item").first();
    if ((await whenSettled(page, () => item.count())) === 0) {
      break;
    }
    await item.getByRole("button").click();
    const picker = page.getByTestId("review-item").locator('select[aria-label="Map to"]').first();
    await picker.selectOption("default_owner");
    await expect(page.getByTestId("unsaved")).toHaveCount(0);
    await page.getByTestId("back-to-proposal").click();
  }
  await expect.poll(() => blockers(page)).toEqual([]);
  await expect(page.getByTestId("save-proposal")).toHaveCount(0);
});

test("I6: a node form saved with Propose instead opens a proposal for review, and applying it makes the change", async ({ page }) => {
  await readable(page);
  await openEditing(page, "j_vendor_eval");
  await openFromCanvas(page, "n_access");
  await formField(page, "title").getByRole("textbox").fill("Sandbox access");
  await page.getByTestId("propose-instead").getByRole("checkbox").check();
  await page.getByTestId("node-form-save").click();
  await reviewOpen(page);
  expect(new URL(page.url()).pathname).toMatch(/^\/journeys\/j_vendor_eval\/proposals\/pr_[0-9a-f]+$/);
  await apply(page);
  await expect(nodeCard(page, "n_access").getByTestId("title")).toHaveText("Sandbox access");
});

test("C7, C14: under a proposal's layer a selected node is traced, the change marks stay, and what the trace leaves out fades", async ({ page }) => {
  await open(page, "/journeys/j_hiring/proposals/pr_offer_draft/nodes/n_make_offer");
  await reviewOpen(page);
  await expect(page.getByTestId("canvas")).toBeVisible();
  // Outside its trace a card is out of focus; inside it the change keeps its fill and the trace tags it.
  await expect(nodeCard(page, "n_choose_panel")).toHaveClass(/node-faded/);
  const added = nodeCard(page, "n_offer_draft");
  await expect(added).toHaveAttribute("data-diff", "added");
  await expect(added).not.toHaveClass(/node-faded/);
  await expect(nodeCard(page, "n_offer")).toHaveAttribute("data-trace", "unblocks");
});

test("C14: under a proposal's layer a line is selectable, its card is the rail's body with what the proposal does to it, and Escape returns to the proposal", async ({ page }) => {
  await open(page, "/routes/platform-hiring/proposals/pr_save_hiring");
  await reviewOpen(page);
  await page.getByTestId("changes-fold").locator("summary").click();
  await page.getByTestId("diff-edge").first().getByRole("button").click();
  const rail = page.getByTestId("proposal-rail");
  const card = rail.getByTestId("edge-card");
  await expect(card).toBeVisible();
  const [from, to] = await whenSettled(page, async () => [await card.getAttribute("data-from"), await card.getAttribute("data-to")]);
  await expect(rail.getByTestId("edge-card")).toContainText(/added/i);
  await expect(page.getByTestId("back-to-proposal")).toBeVisible();
  await expect(page.getByTestId("changes-fold")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("changes-fold")).toBeVisible();
  await expect(page.getByTestId("edge-card")).toHaveCount(0);
  // The drawn line itself is selectable too, and takes the same rail card.
  const at = await pointOn(lineBetween(page, from ?? "", to ?? ""));
  await page.mouse.click(at.x, at.y);
  await expect(rail.getByTestId("edge-card")).toContainText(/added/i);
});

test("C7, C14: under a journey proposal's layer Escape closes a selected line's card", async ({ page }) => {
  await open(page, "/journeys/j_hiring/proposals/pr_offer_draft/edges/n_loop~n_make_offer");
  await reviewOpen(page);
  await expect(page.getByTestId("proposal-rail").getByTestId("edge-card")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("changes-fold")).toBeVisible();
  await expect(page.getByTestId("edge-card")).toHaveCount(0);
});

test("C14: a requirement a proposal adds between two nodes drawn inside one card says why it opens no line, and opens it once they are drawn apart", async ({ page }) => {
  await open(page, "/journeys/j_hiring");
  const drafted = await page.request.post("/api/journeys/j_hiring/patches", {
    data: {
      note: "Interviews in sequence",
      proposal: "pr_inside",
      patch: { id: "p_inside", target: { journey: "j_hiring" }, base_revision: await derivedRevision(page), mutations: [{ op: "add_edge", edge: { node: "n_interview_two", requires: "n_interview_one" } }] },
    },
  });
  expect(drafted.ok(), await drafted.text()).toBe(true);
  await open(page, "/journeys/j_hiring/proposals/pr_inside");
  await reviewOpen(page);
  await setDepth(page, "Deliverables");
  await page.getByTestId("changes-fold").locator("summary").click();
  const row = page.getByTestId("diff-edge");
  await expect(row.getByTestId("diff-edge-inside")).toContainText("Both are inside Panel interviews");
  await expect(row.getByRole("button")).toHaveCount(0);
  await setDepth(page, "Actions");
  await expect(row.getByTestId("diff-edge-inside")).toHaveCount(0);
  await row.getByRole("button").click();
  await expect(page.getByTestId("proposal-rail").getByTestId("edge-card")).toContainText(/added/i);
});

test("A15, C14: a held route proposal marks its offending node on the canvas, opens a toggletip on hover, jumps from the rail, and leads its inspector with the violation", async ({ page }) => {
  await open(page, "/routes/vendor-evaluation/proposals/pr_route_drop_draft?depth=actions");
  await reviewOpen(page);
  const setup = nodeCard(page, "n_setup");
  if ((await whenSettled(page, () => setup.getAttribute("data-tile"))) !== null) {
    await expect(setup.getByTestId("violation-mark")).toBeVisible();
    await setup.dblclick();
    await expect(setup).not.toHaveAttribute("data-tile");
  }
  const mark = nodeCard(page, "n_plan_draft").getByTestId("violation-mark");
  await expect(mark).toBeVisible();
  // Hovering the mark opens the shared toggletip with the engine's violation message without leaving the proposal rail.
  await mark.hover();
  const tip = page.locator('[data-testid="tooltip"]:popover-open');
  await expect(tip).toBeVisible();
  const message = (await whenSettled(page, () => tip.textContent())) ?? "";
  expect(message.trim().length).toBeGreaterThan(0);

  // From the unselected proposal state, the rail summarises the rendered node violation into one jump button.
  const jump = page.getByTestId("violations-on-nodes");
  await expect(jump).toContainText("1 problem on its nodes");
  await expect(page.getByTestId("proposal-violations").getByTestId("violation")).toHaveCount(0);

  // Clicking the jump button selects the offending node and its inspector leads with the violation.
  await jump.click();
  const detail = page.getByTestId("node-detail");
  await expect(detail).toHaveAttribute("data-node", "n_plan_draft");
  await expect(detail.getByTestId("node-violations")).toContainText(message.trim());
});
