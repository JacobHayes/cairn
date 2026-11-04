// Authoring on cairn demo: a small route
// authored by hand from an empty route, with an edge drawn on the canvas and a refusal (A3), a requirement added through the form drawn without a reload,
// published, exported, and imported back to the same graph (A12, A1a, A13); and, on a fixture
// journey, a local node added and a route-copied title edited and reset (B4). The forms'
// own rules (fields, violations, removal, conditions, breakdowns) are vitest's.
import type { Page } from "@playwright/test";

import { checkpoint } from "./invariants.ts";
import { expect, test } from "./test.ts";

import { lineBetween } from "./canvas.ts";
import { openRoute, publishProposal, routeMenuItem, savedText, versionSelect } from "./around.ts";
import { addNode, addRole, formField, newRoute, nodeForm, openEditing, openForm, pickByTitle, routeName, saveForm, section, structure } from "./authoring.ts";
import { importRoute, nodeCard, open, openFromCanvas, openJourney, readable, whenSettled } from "./shell.ts";

/** Opens a route node's structure from its card. */
async function openNode(page: Page, key: string): Promise<void> {
  await nodeCard(page, key).getByTestId("card-open").click();
  await expect(structure(page)).toHaveAttribute("data-node", key);
}

/** Authors the small route the acceptance names, from its empty route; the keys by title. */
async function authorRoute(page: Page): Promise<Record<string, string>> {
  await addRole(page, "Lead");
  const keys: Record<string, string> = {};
  keys["Who leads"] = await addNode(page, "decision", "Who leads");
  await formField(page, "answer_type").getByLabel("Answer type").selectOption("identity");
  await pickByTitle(formField(page, "fills_role").getByLabel("Fills the role"), "Lead");
  await saveForm(page);
  keys["Include training"] = await addNode(page, "decision", "Include training");
  keys["Setup"] = await addNode(page, "group", "Setup");
  // A condition on a node, authored in the form and saved with it.
  keys["Training plan"] = await addNode(page, "deliverable", "Training plan", "Setup");
  await openForm(page, "relevance");
  await formField(page, "relevant_when").getByRole("button", { name: "Add a condition" }).click();
  await pickByTitle(formField(page, "relevant_when").getByLabel("Decision"), "Include training");
  await saveForm(page);
  keys["Handbook"] = await addNode(page, "deliverable", "Handbook", "Setup");
  keys["Accounts"] = await addNode(page, "deliverable", "Accounts", "Setup");
  keys["Launch"] = await addNode(page, "milestone", "Launch");
  return keys;
}

test("A12, A1a: a route authored by hand from an empty route, published, exported, and imported back to the same graph", async ({ page }) => {
  const route = await newRoute(page, routeName("Onboarding"));
  const keys = await authorRoute(page);
  await expect(nodeCard(page, keys["Training plan"] ?? "")).toBeVisible();
  // A requirement is drawn on the canvas by clicking cards, and one on its own container is refused with the engine's reason (A3).
  const [handbook, setup, accounts] = [keys["Handbook"] ?? "", keys["Setup"] ?? "", keys["Accounts"] ?? ""];
  await openNode(page, handbook);
  await (await section(page, "author-edges")).getByRole("button", { name: "Draw it on the canvas" }).click();
  const banner = page.getByTestId("drawing-edge");
  await expect(banner).toHaveAttribute("data-from", handbook);
  await nodeCard(page, setup).getByTestId("card-open").click();
  await expect(page.locator(`[data-testid="violation"][data-code="edge_to_ancestor_or_descendant"]`)).toBeVisible();
  await nodeCard(page, accounts).getByTestId("card-open").click();
  await expect(page.getByTestId("drawing-edge")).toHaveCount(0);
  await expect(structure(page).locator(`[data-testid="requirement"][data-node="${accounts}"]`)).toBeVisible();
  // A requirement added through the form is drawn on the canvas without a reload: the line runs from what is required to the node that requires it.
  await openNode(page, keys["Launch"] ?? "");
  const edges = await section(page, "author-edges");
  await pickByTitle(edges.getByLabel("Require"), "Handbook");
  await edges.getByRole("button", { name: "Add the requirement" }).click();
  await expect(lineBetween(page, handbook, keys["Launch"] ?? "")).toBeVisible();
  // Applying the proposal that makes the route publishes its first version.
  await publishProposal(page);
  await expect(versionSelect(page)).toContainText("Version 1");
  const exported = await savedText(page, () => routeMenuItem(page, "menu-export"));
  expect(exported).toContain(`route: ${route}`);
  // The exported file imports back, as a proposal, to the same graph under another id.
  const copy = `${route}-copy`;
  // The copy is a new route, so it extends no version.
  const asCopy = (text: string) => text.replace(`route: ${route}`, `route: ${copy}`).replace(/^extends: \d+\n/m, "");
  await importRoute(page, { name: `${copy}.yaml`, mimeType: "text/yaml", buffer: Buffer.from(asCopy(exported)) });
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "reviewing");
  await publishProposal(page);
  await openRoute(page, copy);
  const reimported = await savedText(page, () => routeMenuItem(page, "menu-export"));
  expect(reimported).toBe(exported.replace(`route: ${route}`, `route: ${copy}`));
});

test("on a fixture journey, a node added and a title edited", async ({ page }) => {
  await readable(page);
  await openEditing(page, "j_vendor_eval");
  const local = await addNode(page, "action", "Order the test data", "Setup");
  await expect(nodeCard(page, local)).toBeVisible();
  await openFromCanvas(page, "n_access");
  await formField(page, "title").getByRole("textbox").fill("Sandbox access");
  await saveForm(page);
  await expect(nodeCard(page, "n_access").getByTestId("title")).toHaveText("Sandbox access");
});

test("A3: Edit is one state entered from the journey menu, with the name editor beside the structure tools; Escape in a field belongs to the field and outside one stops drawing and keeps edit mode, on a phone too; leaving edit mode or opening another graph stops it too", async ({ page }) => {
  const banner = page.getByTestId("drawing-edge");
  const draw = async () => {
    await openFromCanvas(page, "n_access");
    await (await section(page, "author-edges")).getByRole("button", { name: "Draw it on the canvas" }).click();
    await expect(banner).toHaveAttribute("data-from", "n_access");
  };
  await openJourney(page, "j_vendor_eval");
  await expect(page.getByTestId("authoring-bar")).toHaveCount(0);
  await page.getByTestId("journey-menu").click();
  await expect(page.getByTestId("menu-insert-route")).toBeVisible();
  await checkpoint(page, "the open journey menu");
  await page.getByTestId("menu-edit").click();
  const bar = page.getByTestId("authoring-bar");
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Edit the name, description and owners" }).click();
  await expect(bar.getByTestId("header-editor")).toBeVisible();
  await draw();
  // Escape in a field belongs to the field: drawing goes on. Outside one it stops the drawing and leaves the node open.
  const title = nodeForm(page).getByLabel("Title", { exact: true });
  await title.focus();
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(banner).toBeVisible();
  await banner.getByText("Pick the node").click();
  // On a phone the drawing's banner is one banner above the graph.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(banner).toHaveCount(1);
  await expect(banner).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0);
  await expect(bar).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await draw();
  await page.getByTestId("edit-done").click();
  await expect(page.getByTestId("authoring-bar")).toHaveCount(0);
  await page.getByTestId("journey-menu").click();
  await page.getByTestId("menu-edit").click();
  await expect(page.getByTestId("authoring-bar")).toBeVisible();
  await expect(banner).toHaveCount(0);
  await draw();
  await open(page, "/journeys/j_launch?view=graph&edit=on");
  await expect(page.getByTestId("authoring-bar")).toBeVisible();
  await expect(banner).toHaveCount(0);
});

test("A1a, A15: a blank offset is refused rather than read as 0, and a violation at a field is reachable from its control", async ({ page }) => {
  await newRoute(page, routeName("Waits"));
  const first = await addNode(page, "milestone", "Kickoff");
  const report = await addNode(page, "deliverable", "Report");
  // The add-node palette's visible labels, and the page's rules while it is open.
  await page.getByTestId("add-menu").click();
  const palette = page.getByTestId("add-node");
  await Promise.all(["Kind", "Title", "Inside"].map((label) => expect(palette.locator(".label", { hasText: new RegExp(`^${label}$`, "i") })).toBeVisible()));
  await checkpoint(page, "the open add-node palette");
  await page.getByTestId("add-menu").click();
  // A blank offset is no number: the engine's message shows, and nothing is sent as 0.
  await nodeCard(page, report).getByTestId("card-open").click();
  await openForm(page, "dates");
  await formField(page, "due_by").getByRole("button", { name: "Add a rule" }).click();
  const offset = formField(page, "due_by").getByLabel("Offset in days");
  await offset.fill("");
  await expect(offset).toHaveValue("");
  await expect(formField(page, "due_by").getByTestId("problem")).toContainText("whole number");
  await expect(page.getByTestId("node-form-save")).toBeDisabled();
  await offset.fill("3");
  await expect(formField(page, "due_by").getByTestId("problem")).toHaveCount(0);
  // The engine's violation at a field is reachable from the field's control.
  await nodeCard(page, first).getByTestId("card-open").click();
  await formField(page, "final").getByRole("checkbox").check();
  await saveForm(page);
  await nodeCard(page, await addNode(page, "milestone", "Second")).getByTestId("card-open").click();
  await formField(page, "final").getByRole("checkbox").check();
  const violation = formField(page, "final").getByTestId("violation");
  await expect(violation).toBeVisible();
  const id = await whenSettled(page, () => violation.getAttribute("id"));
  expect(id).not.toBeNull();
  await expect(formField(page, "final").getByRole("checkbox")).toHaveAttribute("aria-describedby", new RegExp(`(^| )${id ?? ""}( |$)`));
});

test("A15: a date rule's sources are picked and removed, and the saved rule shows them when the form is opened again", async ({ page }) => {
  await newRoute(page, routeName("Sources"));
  await addNode(page, "milestone", "Kickoff");
  const report = await addNode(page, "deliverable", "Report");
  await openForm(page, "dates");
  await formField(page, "due_by").getByRole("button", { name: "Add a rule" }).click();
  await formField(page, "due_by").getByLabel("Offset in days").fill("3");
  await pickByTitle(formField(page, "due_by").getByLabel("Also measure from"), "Kickoff");
  await formField(page, "due_by").getByRole("button", { name: /^Stop measuring from When the journey started/ }).click();
  await saveForm(page);
  await nodeCard(page, report).getByTestId("card-open").click();
  await openForm(page, "dates");
  const sources = formField(page, "due_by").getByTestId("rule-source");
  await expect(sources).toHaveCount(1);
  await expect(sources).toContainText("Kickoff");
  await expect(formField(page, "due_by").getByLabel("Offset in days")).toHaveValue("3");
});
