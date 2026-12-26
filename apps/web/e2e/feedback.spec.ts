// Feedback widget, multi-element DOM picker, user queue (/feedback), and admin triage (/admin/feedback).
import { checkpoint } from "./invariants.ts";
import { expect, test } from "./test.ts";

import { open, readable } from "./shell.ts";

test("feedback widget picks multiple elements, queues feedback, and supports user and admin triage", async ({ page }) => {
  await readable(page);
  await open(page, "/");

  // Open via the floating right-edge Feedback tab.
  await page.getByTestId("feedback-tab").click();
  await expect(page.getByTestId("feedback-composer")).toBeVisible();
  await checkpoint(page);

  // Start element picker and Shift+click two elements, then click Done.
  await page.getByTestId("feedback-pick-btn").click();
  await expect(page.getByTestId("feedback-pick-bar")).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).click({ modifiers: ["Shift"] });
  await page.getByRole("link", { name: "Journeys", exact: true }).click({ modifiers: ["Shift"] });
  await page.getByTestId("feedback-pick-done").click();

  await expect(page.getByTestId("feedback-composer")).toBeVisible();
  await page.getByTestId("feedback-comment").fill("Rail links could use a clearer active marker");
  await page.getByTestId("feedback-submit").click();

  // Toast appears with a direct Open link to /feedback.
  const toast = page.getByTestId("feedback-toast");
  await expect(toast).toBeVisible();
  await toast.getByRole("link", { name: "Open" }).click();
  await expect(page.getByTestId("feedback-page")).toBeVisible();
  await expect(page.getByTestId("feedback-detail")).toContainText("Rail links could use a clearer active marker");
  await checkpoint(page);

  // Edit the queued feedback item on /feedback.
  await page.getByTestId("feedback-edit-btn").click();
  await page.getByTestId("feedback-edit-comment").fill("Updated rail link feedback");
  await page.getByTestId("feedback-edit-save").click();
  await expect(page.getByTestId("feedback-detail")).toContainText("Updated rail link feedback");

  // Demo user Ana Ruiz is configured as an admin: resolve on /admin/feedback.
  await open(page, "/admin/feedback");
  await expect(page.getByTestId("admin-feedback-page")).toBeVisible();
  await expect(page.getByTestId("feedback-detail")).toContainText("Updated rail link feedback");
  await page.getByTestId("feedback-resolution-note").fill("Adjusted rail contrast");
  await page.getByTestId("feedback-resolve-btn").click();

  // Switch to Resolved tab and verify the item is resolved, then delete it.
  await page.getByTestId("feedback-tab-resolved").click();
  await expect(page.getByTestId("feedback-detail")).toContainText("Updated rail link feedback");
  await checkpoint(page);

  await page.getByTestId("feedback-delete-btn").click();
  await expect(page.getByTestId("feedback-delete-dialog")).toBeVisible();
  await page.getByTestId("feedback-delete-confirm").click();
  await expect(page.getByTestId("feedback-empty")).toBeVisible();
});
