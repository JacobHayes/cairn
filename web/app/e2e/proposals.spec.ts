// Proposal review in the browser, on cairn demo: the one flow, a breakdown of a
// journey's placeholder reviewed and applied (B10, C14), where the review screen meets the
// canvas, the inspector and the host. What a proposal offers, blocks and reads as stale is model and host tests'.
import type { Page } from "@playwright/test";

import { expect, test } from "./test.ts";

import { DESKTOP_MIN } from "../src/shell/breakpoints.ts";
import { openJourneyCard } from "./around.ts";
import { formField, openEditing } from "./authoring.ts";
import { lineBetween, pointOn } from "./canvas.ts";
import { apply, blockers, draftBreakdown, graphRoom, marginIn, pickNode, reviewOpen } from "./proposals.ts";
import { expectAddress, goTo, nodeCard, open, openFromCanvas, readable, setDepth, syncChip, whenSettled } from "./shell.ts";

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
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "applied");
  await expect(page.locator('[data-testid="list-row"]', { hasText: "Size the workload" })).toBeVisible();
  // Close leaves the layer for the journey itself, the view kept.
  await page.getByTestId("close-layer").click();
  await expect(page.getByTestId("layer-band")).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe(`/journeys/${journey}`);
});

test("C14, A11: saving a journey as a route is reviewed over the route's own page, in every view, and applied", async ({ page }) => {
  await openJourneyCard(page, "j_vendor_eval");
  await page.getByTestId("journey-menu").click();
  await page.getByTestId("menu-save").click();
  await page.getByTestId("save-as-route-flow").getByLabel("Route id").fill("r_saved");
  await page.getByTestId("save-as-route-flow").getByRole("button", { name: "Propose saving it as a route" }).click();
  await reviewOpen(page);
  const layered = new URL(page.url()).pathname;
  expect(layered).toMatch(/^\/routes\/r_saved\/proposals\/pr_[0-9a-f]+$/);
  // The route's own views stay under the layer: a switch keeps the proposal in the address.
  // Every node of the route it creates is marked added, in the list and on the timeline alike.
  const added = { list: '[data-testid="route-row"][data-diff="added"]', timeline: '[data-diff="added"] [data-testid="timeline-words"]' };
  for (const to of ["list", "timeline"] as const) {
    await page.getByTestId("view-picker").click();
    await page.getByTestId(`view-${to}`).click();
    await expect(page.getByTestId("route-frame")).toHaveAttribute("data-screen", to);
    await expect(page.locator(added[to]).first()).toBeVisible();
    await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "reviewing");
    expect(new URL(page.url()).pathname).toBe(layered);
  }
  await apply(page);
  await page.getByTestId("close-layer").click();
  await expect(page.getByTestId("layer-band")).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/routes/r_saved");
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
  await changeReads(page, node);
  if (size.width < DESKTOP_MIN) {
    // At the sheet's peek Apply is already in view.
    const [holds, sheet] = await whenSettled(page, () => Promise.all([page.getByTestId("apply-proposal").boundingBox(), page.locator(".inspector").locator("xpath=..").boundingBox()]));
    expect((holds?.y ?? 0) + (holds?.height ?? 0)).toBeLessThanOrEqual((sheet?.y ?? 0) + (sheet?.height ?? 0));
  } else {
    // The sync dot stays at the right edge of the brand row.
    const [chip, rail] = await whenSettled(page, () => Promise.all([syncChip(page).boundingBox(), page.locator(".rail-head").boundingBox()]));
    expect((rail?.x ?? 0) + (rail?.width ?? 0) - ((chip?.x ?? 0) + (chip?.width ?? 0))).toBeLessThanOrEqual(24);
  }
}

/** What the layer's first view shows reads: the change's word whole on the card, the kind whole or cut with an ellipsis, and the title in full ink though the node is done. */
async function changeReads(page: Page, node: string): Promise<void> {
  const word = nodeCard(page, node).getByTestId("card-diff");
  expect(await whenSettled(page, () => word.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.parentElement !== null && element.getBoundingClientRect().right <= element.parentElement.getBoundingClientRect().right + 1))).toBe(true);
  // The kind either shows whole or keeps room for the ellipsis that says it is cut (never a bare letter).
  const kind = nodeCard(page, node).locator(".node-kind").first();
  expect(await whenSettled(page, () => kind.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 || element.clientWidth >= 3 * parseFloat(getComputedStyle(element).fontSize) * 0.6))).toBe(true);
  expect(await whenSettled(page, () => kind.evaluate((element) => element.getBoundingClientRect().right <= (element.closest(".node-head-label")?.getBoundingClientRect().right ?? 0) + 1))).toBe(true);
  expect(await whenSettled(page, () => nodeCard(page, node).getByTestId("title").evaluate((element) => {
    const probe = Object.assign(document.createElement("span"), { textContent: "x" });
    probe.style.color = "var(--color-text)";
    element.append(probe);
    const ink = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(element).color === ink;
  }))).toBe(true);
}

test("C14: on a desktop and then a phone the layer opens the graph on its first change, framed with a margin and legible", async ({ page }) => {
  const { journey, reviewed: layered } = await draftBreakdown(page);
  await firstChangeFramed(page, journey, layered, { width: 1440, height: 768 });
  await firstChangeFramed(page, journey, layered, { width: 390, height: 844 });
});

test("C14, A1a: a node a reviewer adds to a proposal is checked as it is typed, and its editor keeps an edit until the engine has passed it", async ({ page }) => {
  await draftBreakdown(page);
  const changes = page.getByTestId("all-changes");
  if ((await whenSettled(page, () => changes.getAttribute("open"))) === null) {
    await changes.locator("summary").first().click();
  }
  await page.getByTestId("proposal-additions").locator("summary").first().click();
  const adder = page.getByTestId("proposal-add-node");
  const add = adder.getByRole("button", { name: "Add a node" });
  // Labels are visible, and a title past the limit says so at the box and holds the button.
  for (const label of ["Kind", "Title", "Inside"]) {
    await expect(adder.locator(".label", { hasText: new RegExp(`^${label}$`, "i") })).toBeVisible();
  }
  await adder.getByLabel("New node title").fill("t".repeat(300));
  await expect(adder.getByTestId("problem")).toContainText("256");
  await expect(adder.getByLabel("New node title")).toHaveAttribute("aria-invalid", "true");
  await expect(add).toBeDisabled();
  await adder.getByLabel("New node title").fill("Extra step");
  await expect(adder.getByTestId("problem")).toHaveCount(0);
  await add.click();
  // Its editor: Done waits while the title is refused, and keeps the title once it is fine.
  const added = page.locator('[data-testid="change"][data-op="add_node"]', { hasText: "Extra step" });
  await expect(added).toBeVisible();
  await added.getByRole("button", { name: "Edit" }).click();
  const title = added.getByTestId("added-node-form").getByLabel("Title", { exact: true });
  await title.fill("x".repeat(300));
  await expect(added.getByRole("button", { name: "Done" })).toBeDisabled();
  await title.fill("Renamed step");
  await added.getByRole("button", { name: "Done" }).click();
  await expect(page.locator('[data-testid="change"][data-op="add_node"]', { hasText: "Renamed step" })).toBeVisible();
});

test("C14: a node typed in a proposal's additions survives switching to another node's editor, and the hold says what it is", async ({ page }) => {
  await draftBreakdown(page);
  const changes = page.getByTestId("all-changes");
  if ((await whenSettled(page, () => changes.getAttribute("open"))) === null) {
    await changes.locator("summary").first().click();
  }
  const additions = page.getByTestId("proposal-additions");
  await additions.locator("summary").first().click();
  await page.getByTestId("proposal-add-node").getByLabel("New node title").fill("Kept while away");
  // A node typed and not added is no problem to fix: the hold says to add or clear it.
  await expect(page.getByTestId("apply-waits")).toContainText("the node you are adding to be added or cleared");
  await expect(page.getByTestId("apply-waits")).not.toContainText("fixed or dropped");
  // Another node's editor takes the rail; coming back finds the title and the additions open on it.
  await pickNode(page, "n_workload");
  // The typed node still holds Apply while another editor is shown.
  expect(await blockers(page)).toContain("editing");
  await page.getByRole("link", { name: /The proposal/ }).click();
  await expect(page.getByTestId("proposal-additions")).toHaveAttribute("open", "");
  await expect(page.getByTestId("proposal-add-node").getByLabel("New node title")).toHaveValue("Kept while away");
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
