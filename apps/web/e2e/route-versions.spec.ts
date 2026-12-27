// A route is a header and numbered versions (A11, A12, C17): applying a proposal on it publishes
// the next version, pressing Edit starts a proposal on the first change, and Done with no change
// writes nothing. Run on cairn demo, which seeds the vendor evaluation with two open proposals on
// the route (fixtures/README.md).
import { expect, test } from "./test.ts";

import { openRoute, publishProposal, startEditing, versionSelect } from "./around.ts";
import { addNode, formField, nodeForm, section } from "./authoring.ts";
import { fitGraph, goWithin, nodeCard, open } from "./shell.ts";

test("C17, C14: applying a route's edit proposal publishes the next version, which shows the change", async ({ page }) => {
  await open(page, "/routes/vendor-evaluation/proposals/pr_route_plan_review");
  await expect(page.getByTestId("apply-proposal")).toContainText("Publish version 2");
  await publishProposal(page);
  await expect(versionSelect(page)).toContainText("Version 2");
  await goWithin(page, "/routes/vendor-evaluation/nodes/n_plan_review");
  await expect(page.getByTestId("node-detail")).toContainText("Review the plan with the team");
  await expect(page.getByTestId("edit-route")).toBeVisible();
});

test("A12: Edit then Done writes nothing", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await openRoute(page, "product-launch");
  const before = writes.length;
  await startEditing(page);
  await page.getByTestId("edit-done").click();
  await expect(page.getByTestId("authoring-bar")).toHaveCount(0);
  await expect(page).toHaveURL(/\/routes\/product-launch$/);
  expect(writes.slice(before)).toEqual([]);
});

test("A12, C17: Edit, add a node, and the address becomes a proposal's with the node marked added; Publish waits for a form holding unsaved input and points to it, then makes the next version with the node", async ({ page }) => {
  await openRoute(page, "vendor-evaluation");
  await startEditing(page);
  const added = await addNode(page, "action", "Follow up with the vendor");
  await expect(page).toHaveURL(new RegExp(`/routes/vendor-evaluation/proposals/[^/]+/nodes/${added}.*edit=on`));
  await expect(nodeCard(page, added)).toHaveAttribute("data-diff", "added");
  await expect(page.getByTestId("apply-proposal")).toContainText("Publish version 2");
  // The proposal opens framed on the added node; the cards picked next are outside that frame.
  await fitGraph(page);
  // A requirement drawn on the canvas goes into the same proposal.
  await nodeCard(page, "n_meeting_date").getByTestId("card-open").click();
  await (await section(page, "connections")).getByRole("button", { name: "Draw it on the canvas" }).click();
  await nodeCard(page, "n_who_informed").getByTestId("card-open").click();
  await expect(page.getByTestId("drawing-edge")).toHaveCount(0);
  // A form with an unsaved edit holds Publish until it is saved or discarded; pressing Publish shows the form, with the focus in it.
  await nodeCard(page, "n_kickoff").getByTestId("card-open").click();
  await expect(page).toHaveURL(/\/nodes\/n_kickoff/);
  const title = formField(page, "title").getByRole("textbox");
  await title.fill("Kick off the evaluation, renamed");
  await expect(page.getByTestId("apply-proposal")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("apply-proposal")).toHaveAttribute("data-blockers", /editing/);
  await nodeCard(page, added).getByTestId("card-open").click();
  await expect(page).toHaveURL(new RegExp(`/nodes/${added}`));
  await page.getByTestId("apply-proposal").click({ force: true });
  await expect(page).toHaveURL(/\/nodes\/n_kickoff/);
  await expect(title).toBeFocused();
  await expect(page.getByTestId("apply-waits-here")).toContainText("Publish waits for what you typed in Kickoff to be saved or cleared.");
  // Discarded, it holds nothing; unsent input in a popover is found the same way.
  await nodeForm(page).getByRole("button", { name: "Discard changes" }).click();
  await page.getByTestId("add-menu").click();
  await page.getByTestId("add-node").getByLabel("New node title").fill("Another");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("add-node")).toHaveCount(0);
  await page.getByTestId("apply-proposal").click({ force: true });
  await expect(page.getByTestId("add-node").getByLabel("New node title")).toBeFocused();
  await page.getByTestId("add-node").getByLabel("New node title").fill("");
  await page.keyboard.press("Escape");
  await publishProposal(page);
  await expect(versionSelect(page)).toContainText("Version 2");
  await goWithin(page, `/routes/vendor-evaluation/nodes/${added}`);
  await expect(page.getByTestId("node-detail")).toContainText("Follow up with the vendor");
});

test("A12: input typed in a node's form under one proposal is not carried to the same node under another proposal, and does not hold the other's Publish", async ({ page }) => {
  await open(page, "/routes/vendor-evaluation/proposals/pr_route_plan_review/nodes/n_kickoff?edit=on");
  await formField(page, "title").getByRole("textbox").fill("Typed in the first proposal");
  await expect(page.getByTestId("apply-proposal")).toHaveAttribute("aria-disabled", "true");
  await goWithin(page, "/routes/vendor-evaluation/proposals/pr_route_drop_draft/nodes/n_kickoff?edit=on");
  await expect(formField(page, "title").getByRole("textbox")).not.toHaveValue("Typed in the first proposal");
  await expect(page.getByTestId("apply-proposal")).not.toHaveAttribute("data-blockers", /editing/);
  await goWithin(page, "/routes/vendor-evaluation/proposals/pr_route_plan_review/nodes/n_kickoff?edit=on");
  await expect(formField(page, "title").getByRole("textbox")).toHaveValue("Typed in the first proposal");
});

test("A12: input typed and not yet saved when the route's first edit starts its proposal follows to the proposal and still holds Publish", async ({ page }) => {
  await openRoute(page, "vendor-evaluation");
  await startEditing(page);
  await nodeCard(page, "n_kickoff").getByTestId("card-open").click();
  await formField(page, "title").getByRole("textbox").fill("Kick off, typed before the proposal");
  const added = await addNode(page, "action", "Starts the proposal");
  await expect(page).toHaveURL(new RegExp(`/routes/vendor-evaluation/proposals/[^/]+/nodes/${added}`));
  await expect(nodeCard(page, added)).toHaveAttribute("data-diff", "added");
  await expect(page.getByTestId("apply-proposal")).toHaveAttribute("data-blockers", /editing/);
  await fitGraph(page);
  await nodeCard(page, "n_kickoff").getByTestId("card-open").click();
  await expect(formField(page, "title").getByRole("textbox")).toHaveValue("Kick off, typed before the proposal");
  await nodeForm(page).getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByTestId("apply-proposal")).not.toHaveAttribute("data-blockers", /editing/);
});

test("A12: while a route's first edit is out, another form cannot start a second proposal, and its save then adds to the one proposal", async ({ page }) => {
  await openRoute(page, "vendor-evaluation");
  await startEditing(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const starts: string[] = [];
  await page.route("**/api/routes/*/patches", async (route) => {
    const body = route.request().postDataJSON() as { proposal?: string; proposal_revision?: number };
    // A patch naming a proposal and no revision of it starts that proposal.
    if (body.proposal !== undefined && body.proposal_revision === undefined) {
      starts.push(body.proposal);
    }
    await held;
    await route.continue();
  });
  await nodeCard(page, "n_kickoff").getByTestId("card-open").click();
  await formField(page, "title").getByRole("textbox").fill("Kick off, renamed");
  const save = page.getByTestId("node-form-save");
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => starts.length).toBe(1);
  await nodeCard(page, "n_meeting_date").getByTestId("card-open").click();
  await formField(page, "title").getByRole("textbox").fill("Meeting date, renamed");
  await expect(page.getByTestId("node-form-save")).toBeDisabled();
  release();
  await expect(page).toHaveURL(/\/routes\/vendor-evaluation\/proposals\/[^/]+/);
  await expect(page.getByTestId("node-form-save")).toBeEnabled();
  await page.getByTestId("node-form-save").click();
  await expect(page.getByTestId("node-form-save")).toHaveCount(0);
  expect(new Set(starts).size).toBe(1);
  expect(starts).toHaveLength(1);
});

test("A12: Publish waits for a resource form or a role form holding input not yet sent, and pressing it brings the form back with the focus in it", async ({ page }) => {
  await open(page, "/routes/vendor-evaluation/proposals/pr_route_plan_review/nodes/n_kickoff?edit=on");
  const publish = page.getByTestId("apply-proposal");
  await (await section(page, "resources")).getByRole("button", { name: "Add a resource" }).click();
  const resource = page.getByTestId("node-detail").getByTestId("resource-form").getByLabel("Resource title");
  await resource.fill("A tip");
  await expect(publish).toHaveAttribute("data-blockers", /editing/);
  // A click with no pointer or key (a screen reader's) points at the form as well.
  await publish.evaluate((button) => { (button as HTMLElement).click(); });
  await expect(page.getByTestId("apply-waits-here")).toContainText("a resource of");
  await expect(resource).toBeFocused();
  await page.getByTestId("node-detail").getByTestId("resource-form").getByRole("button", { name: "Cancel" }).click();
  await page.getByTestId("roles-menu").click();
  const roles = page.getByTestId("roles-and-kinds").getByTestId("roles");
  await roles.getByRole("button", { name: "Add a role" }).click();
  await roles.getByTestId("role-form").getByLabel("role label").fill("Lead");
  await page.getByTestId("canvas").click({ position: { x: 5, y: 5 }, force: true });
  await publish.click({ force: true });
  await expect(page.getByTestId("apply-waits-here")).toContainText("a role");
  await expect(page.getByTestId("role-form").getByLabel("role label")).toBeFocused();
  // Done leaves edit mode with the node still open, as the header's Done editing does.
  await page.getByTestId("role-form").getByRole("button", { name: "Cancel" }).click();
  await fitGraph(page);
  await nodeCard(page, "n_kickoff").getByTestId("card-open").click();
  await page.getByTestId("edit-done").click();
  await expect(page).toHaveURL(/\/proposals\/pr_route_plan_review\/nodes\/n_kickoff(?!.*edit=on)/);
});
