// What authoring's browser tests share: starting a route as an empty
// proposal in edit mode, adding a node from the palette and reaching its structure, a node form's fields,
// roles, and a journey's edit mode, each the way a person does it.
import { expect, type Locator, type Page } from "@playwright/test";

import { fresh, open, openJourney, openSheet, settled, whenSettled } from "./shell.ts";

/** A fresh name for a route this run starts. */
export const routeName = (stem: string) => fresh(stem);

/** Starts a route from the new-route form; its id, once the proposal that makes it opens in edit mode. */
export async function newRoute(page: Page, name: string): Promise<string> {
  await open(page, "/routes/new");
  const form = page.getByTestId("new-route");
  await form.getByLabel("New route name").fill(name);
  const id = await whenSettled(page, () => form.getByLabel("New route id").inputValue());
  await form.getByTestId("new-create").click();
  // The route is made by a proposal, opened in edit mode.
  await expect(page).toHaveURL(new RegExp(`/routes/${id}/proposals/`));
  await expect(page.getByTestId("authoring-bar")).toBeVisible();
  return id;
}

/** The open node's structure: a route node's panel in edit mode, or a journey node's in edit mode. */
export function structure(page: Page): Locator {
  return page.getByTestId("node-detail");
}

/** Picks the option of a node picker whose label starts with the node's title. */
export async function pickByTitle(select: Locator, title: string): Promise<void> {
  const value = await whenSettled(select.page(), () => select.locator("option").filter({ hasText: new RegExp(`^${title}( \\(|$)`) }).first().getAttribute("value"));
  await select.selectOption(value ?? "");
}

/** Adds a node from the palette, at the top level unless `inside` names a container, and waits for its structure to open and the page to settle; its key. */
export async function addNode(page: Page, kind: string, title: string, inside?: string): Promise<string> {
  await page.getByTestId("add-menu").click();
  const palette = page.getByTestId("add-node");
  await palette.getByLabel("Kind").selectOption(kind);
  await palette.getByLabel("New node title").fill(title);
  if (inside === undefined) {
    await palette.getByLabel("Inside").selectOption("");
  } else {
    await pickByTitle(palette.getByLabel("Inside"), inside);
  }
  await palette.getByRole("button", { name: "Add" }).click();
  const panel = structure(page);
  await expect(panel.getByTestId("node-form").getByLabel("Title", { exact: true })).toHaveValue(title);
  return (await whenSettled(page, () => panel.getAttribute("data-node"))) ?? "";
}

/** The open node's form. */
export function nodeForm(page: Page): Locator {
  return structure(page).getByTestId("node-form");
}

/** One field of the open node's form. */
export function formField(page: Page, field: string): Locator {
  return nodeForm(page).locator(`[data-testid="author-field"][data-field="${field}"]`);
}

const FORM_FOLDS = { relevance: "applies", dates: "dates", completion: "checklist", weight: "effort" } as const;

/** Opens a folded section of the open node's form: relevance, dates, completion, or weight. */
export async function openForm(page: Page, name: "relevance" | "dates" | "completion" | "weight"): Promise<Locator> {
  const found = nodeForm(page).getByTestId(FORM_FOLDS[name]);
  if ((await whenSettled(page, () => found.getAttribute("open"))) === null) {
    await found.locator("summary").first().click();
  }
  return found;
}

/** Saves the open node's form and waits for its changes to land (nothing left to save) and the page to show them (settled). */
export async function saveForm(page: Page): Promise<void> {
  const save = page.getByTestId("node-form-save");
  await expect(nodeForm(page).getByTestId("preview")).toHaveAttribute("data-status", "accepted");
  await save.click();
  await expect(save).toHaveCount(0);
  await settled(page);
}

/** Adds a role from the roles panel; waits for it to be listed and the page to settle. */
export async function addRole(page: Page, title: string, multi = false): Promise<void> {
  const panel = page.getByTestId("roles-and-kinds");
  if (!(await whenSettled(page, () => panel.isVisible()))) {
    await page.getByTestId("roles-menu").click();
  }
  const roles = panel.getByTestId("roles");
  await roles.getByRole("button", { name: "Add a role" }).click();
  const form = roles.getByTestId("role-form");
  await form.getByLabel("role label").fill(title);
  if (multi) {
    await form.getByRole("checkbox").check();
  }
  await form.getByRole("button", { name: "Add the role" }).click();
  await expect(roles.getByTestId("role").filter({ hasText: title })).toHaveCount(1);
  await settled(page);
}

/** Opens a structure section of the open node's panel. */
export async function section(page: Page, testId: string): Promise<Locator> {
  await openSheet(page);
  const found = structure(page).getByTestId(testId);
  if ((await whenSettled(page, () => found.getAttribute("open"))) === null) {
    await found.locator("summary").first().click();
  }
  return found;
}

/** A journey's canvas in edit mode on `host`. */
export async function openEditing(page: Page, journey: string): Promise<void> {
  await openJourney(page, journey, "?edit=on");
  await expect(page.getByTestId("authoring-bar")).toBeVisible();
}
