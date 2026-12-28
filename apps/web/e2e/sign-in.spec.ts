// Signing in on a host whose browser sign-in is a provider of its own (H1, H3), against
// `cairn demo --sign-in`: no development user, only the stub issuer. A page the server served
// uses that server, so a visitor not signed in gets the sign-in screen, never the Connect screen;
// a sign-in comes back to the address they were on; and one refused for an unverified email
// comes back saying so, with the sign-in to try again.
import type { Page } from "@playwright/test";

import { checkpoint } from "./invariants.ts";
import { expect, test } from "./test.ts";

test.use({ visitors: "sign-in" });

/** Signs in at the stub issuer as `email`, its verification as given. */
async function atIssuer(page: Page, email: string, verified: boolean): Promise<void> {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Email verified").setChecked(verified);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("a visitor signs in from the sign-in screen and comes back where they were; an unverified email is refused with the way on", async ({ page }) => {
  const address = "/journeys/j_vendor_eval";
  await page.goto(address);
  const screen = page.getByTestId("sign-in-screen");
  await expect(screen).toHaveAttribute("data-locked", "sign-in");
  await expect(page.getByTestId("native-connect-screen")).toHaveCount(0);
  await expect(screen.getByTestId("sign-in-problem")).toHaveCount(0);
  await checkpoint(page, "the sign-in screen");

  await screen.getByTestId("sign-in").click();
  await atIssuer(page, "new-person@example.org", false);
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(screen.getByTestId("sign-in-problem")).toHaveAttribute("data-problem", "unverified_email");
  await checkpoint(page, "a sign-in refused for an unverified email");

  await screen.getByTestId("sign-in").click();
  await atIssuer(page, "new-person@example.org", true);
  await expect(page).toHaveURL(new RegExp(`${address}$`));
  await expect(page.getByRole("navigation", { name: "Screens" })).toBeVisible();
  await expect(screen).toHaveCount(0);
});
