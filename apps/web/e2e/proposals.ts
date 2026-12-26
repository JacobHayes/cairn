// What proposal review's browser tests share: the vendor evaluation's version 2 published from
// its file, a drafted breakdown, a proposal's review items and controls, and confirming and
// applying it, each the way a person does it.
import { fileURLToPath } from "node:url";

import { expect, type Locator, type Page } from "@playwright/test";

import { importFile, journeyName, openRoute, publishProposal, startJourney } from "./around.ts";
import { nodeCard, openAt, settled, whenSettled } from "./shell.ts";

/** The vendor evaluation's version 2 file (fixtures/README.md). */
export const VERSION_TWO = fileURLToPath(new URL("../../../fixtures/vendor-evaluation/route-v2.yaml", import.meta.url));

/** Publishes the vendor evaluation's version 2: its file imported as a proposal, then applied. */
export async function publishVersionTwo(page: Page): Promise<void> {
  await openRoute(page, "vendor-evaluation");
  await importFile(page, VERSION_TWO);
  await publishProposal(page);
}

/** Starts a journey from the vendor evaluation and drafts a breakdown of its workload placeholder into one piece, as a person does from its node; the journey's id and the review's address. */
export async function draftBreakdown(page: Page): Promise<{ journey: string; reviewed: string }> {
  const journey = await startJourney(page, journeyName("Breakdown"), { route: "vendor-evaluation" });
  await openAt(page, journey, "list", { node: "n_workload" });
  await page.getByTestId("actions").getByRole("button", { name: /^Break down/ }).click();
  const form = page.getByTestId("break-down-form");
  await form.getByLabel("Piece title").fill("Size the workload");
  await form.getByTestId("propose-breakdown").click();
  await reviewOpen(page);
  const reviewed = new URL(page.url()).pathname;
  expect(reviewed).toMatch(new RegExp(`^/journeys/${journey}/proposals/pr_[0-9a-f]+$`));
  return { journey, reviewed };
}

/** The review rail, once the proposal's layer is on its destination's page and the proposal is read and previewed. */
export async function reviewOpen(page: Page): Promise<Locator> {
  await expect(page.getByTestId("layer-band")).toHaveAttribute("data-mode", "reviewing");
  const rail = page.getByTestId("proposal-rail");
  await expect(rail).toBeAttached();
  await expect(page.getByTestId("canvas")).toBeVisible();
  return rail;
}

/** Picks `node`'s card on the layer, which puts its item editor in the inspector. The layer opens on its first change, so the card may be off screen: the click is sent to the card itself, as panning to it would. */
export async function pickNode(page: Page, node: string): Promise<void> {
  await nodeCard(page, node).getByTestId("card-open").dispatchEvent("click");
  await expect(page.getByTestId("node-detail")).toHaveAttribute("aria-label", await whenSettled(page, () => nodeCard(page, node).getByTestId("title").innerText()));
}

/** What blocks the apply now, as the footer lists it. */
export async function blockers(page: Page): Promise<string[]> {
  const text = (await whenSettled(page, () => page.getByTestId("apply-proposal").getAttribute("data-blockers"))) ?? "";
  return text.split(" ").filter(Boolean);
}

/** Applies in one click, waiting for the page to move to the result: the toast saying what was applied, and no layer left on the page. */
export async function apply(page: Page): Promise<void> {
  await expect.poll(() => blockers(page)).toEqual([]);
  await page.getByTestId("apply-proposal").click();
  await expect(page.getByTestId("toast")).toContainText("Applied");
  await expect(page.getByTestId("layer-band")).toHaveCount(0);
  await settled(page);
}

/** Discards from the rail's foot, waiting for the page to move to where discarding leaves the person. */
export async function discard(page: Page): Promise<void> {
  await page.getByTestId("discard-proposal").click();
  await expect(page.getByTestId("toast")).toContainText("Discarded");
  await expect(page.getByTestId("layer-band")).toHaveCount(0);
  await settled(page);
}

/** A fresh patch id. */
const patchName = () => `p_${crypto.randomUUID().replaceAll("-", "")}`;

/** Moves `journey` on by `count` changes of its name, each its own patch given a reason of its own, and answers the reasons in order. */
export async function moveJourneyOn(page: Page, journey: string, count: number): Promise<string[]> {
  const { revision } = (await (await page.request.get(`/api/journeys/${journey}/derived`)).json()) as { revision: number };
  const names = Array.from({ length: count }, (_, at) => `Rename ${String(at + 1)} of ${String(count)}`);
  for (const [at, name] of names.entries()) {
    const written = await page.request.post(`/api/journeys/${journey}/patches`, { data: { note: name, patch: { id: patchName(), target: { journey }, base_revision: revision + at, mutations: [{ op: "edit_journey", name }] } } });
    expect(written.ok(), await written.text()).toBe(true);
  }
  return names;
}

/** The room the graph's view has on the page: the canvas, less what the inspector's sheet covers of its lower part (a column beside it covers none), and the zoom the view is at. */
export async function graphRoom(page: Page): Promise<{ left: number; top: number; right: number; bottom: number; zoom: number }> {
  const column = page.locator(".inspector").locator("xpath=..");
  const [canvas, sheet, zoom, position] = await whenSettled(page, () =>
    Promise.all([
      page.getByTestId("canvas").boundingBox(),
      column.boundingBox(),
      page.locator(".react-flow__viewport").evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a),
      column.evaluate((element) => getComputedStyle(element).position),
    ]),
  );
  if (canvas === null) {
    throw new Error("the canvas has no box");
  }
  const sheeted = sheet !== null && position === "fixed";
  return { left: canvas.x, top: canvas.y, right: canvas.x + canvas.width, bottom: sheeted ? Math.min(canvas.y + canvas.height, sheet.y) : canvas.y + canvas.height, zoom };
}

/** How far card `node` lies inside `room` on its tightest side (px): negative when it is clipped or under the sheet. */
export async function marginIn(page: Page, node: string, room: { left: number; top: number; right: number; bottom: number }): Promise<number> {
  const box = await whenSettled(page, () => nodeCard(page, node).boundingBox());
  if (box === null) {
    throw new Error(`${node} has no box`);
  }
  return Math.min(box.x - room.left, box.y - room.top, room.right - (box.x + box.width), room.bottom - (box.y + box.height));
}

/** The destinations and proposals the closed-proposal pictures open: made through the API, since applying or discarding the fixtures' own would change what the other states show. */
export const CLOSED = {
  journey: { journey: "j_shot_closed", applied: "pr_shot_applied" },
  made: { route: "r_shot_made", proposal: "pr_shot_made", later: "pr_shot_made_later" },
  dropped: { route: "r_shot_dropped", proposal: "pr_shot_dropped" },
} as const;

/** Drafts `proposal` under `base` (`/api/journeys/<id>`, `/api/routes/<id>`) with `mutations` at `revision`, then applies or discards it at the revision it was left at. */
async function closeThrough(page: Page, base: string, target: { journey: string } | { route: string }, proposal: string, revision: number, mutations: unknown[], how: "apply" | "discard"): Promise<void> {
  const drafted = await page.request.post(`${base}/patches`, { data: { note: "Shown after it is over", proposal, patch: { id: patchName(), target, base_revision: revision, mutations } } });
  expect(drafted.ok(), await drafted.text()).toBe(true);
  const held = (await (await page.request.get(`${base}/proposals/${proposal}`)).json()) as { revision: number };
  const request = how === "apply" ? { patch_id: patchName(), reviewed_revision: held.revision } : { patch_id: patchName(), base_revision: held.revision };
  const closed = await page.request.post(`${base}/proposals/${proposal}/${how}`, { data: request });
  expect(closed.ok(), await closed.text()).toBe(true);
}

/** Makes the closed proposals of `CLOSED`, once per walk (each state of the walk has a demo of its own): a journey with one proposal that added a node and was applied, a route made by an applied proposal that saved that journey as a route and given a second version by another, and a route a discarded proposal never made. */
export async function makeClosedProposals(page: Page): Promise<void> {
  const { journey } = CLOSED.journey;
  const created = await page.request.post(`/api/journeys/${journey}/patches`, {
    data: { patch: { id: patchName(), target: { journey }, base_revision: 0, mutations: [{ op: "create_journey", name: "Vendor evaluation, one more", from: { route: "vendor-evaluation", version: 1 } }] } },
  });
  expect(created.ok(), await created.text()).toBe(true);
  await closeThrough(page, `/api/journeys/${journey}`, { journey }, CLOSED.journey.applied, 1, [{ op: "add_node", node: { key: "n_shot_extra", id: "shot-extra", kind: "action", title: "A step the proposal added" } }], "apply");
  const saving = (name: string) => [{ op: "create_route", name }, { op: "save_as_route", journey }];
  await closeThrough(page, `/api/routes/${CLOSED.made.route}`, { route: CLOSED.made.route }, CLOSED.made.proposal, 0, saving("Vendor evaluation, saved"), "apply");
  // A second applied proposal makes the saved route's version 2, so its version 1 is an older one.
  await closeThrough(page, `/api/routes/${CLOSED.made.route}`, { route: CLOSED.made.route }, CLOSED.made.later, 1, [{ op: "add_node", node: { key: "n_shot_later", id: "shot-later", kind: "action", title: "A step the second version added" } }], "apply");
  await closeThrough(page, `/api/routes/${CLOSED.dropped.route}`, { route: CLOSED.dropped.route }, CLOSED.dropped.proposal, 0, saving("Vendor evaluation, dropped"), "discard");
}
