// What the insertion browser test uses: a container's Insert route here walked to proposal
// review, the way a person does it. The security-review route is seeded with the demo fixtures.
import { expect, type Locator, type Page } from "@playwright/test";

import { menuItem, openFromCanvas, openJourney } from "./shell.ts";

/** The insert stepper, once open. */
export function stepper(page: Page): Locator {
  return page.getByTestId("insert-stepper");
}

/** Starts inserting a route under `container` from its inspector's menu, and picks `route` in the list. */
export async function startInsert(page: Page, journey: string, container: string, route: string): Promise<void> {
  await openJourney(page, journey);
  await menuItem(await openFromCanvas(page, container), "insert-route");
  await stepper(page).getByTestId("route-offer").filter({ hasText: route }).getByRole("button").first().click();
  await expect(stepper(page)).toHaveAttribute("data-step", "2");
}
