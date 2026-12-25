// E6, B3, H3: the identities page. Add opens a form in the inspector; a row opens an identity
// alone and the checkboxes make a set, merged or deleted from the inspector; Delete is off while
// anything names an identity. The open proposals are the inspector's Proposals tab (server.spec).
import { addIdentity, identityRow, mergeIdentities, openJourneyCard, selectIdentities } from "./around.ts";
import { section } from "./detail.ts";
import { fresh, nodePanel, open, openAt, openSheet, ownJourney, whenSettled } from "./shell.ts";
import { checkpoint } from "./invariants.ts";
import { expect, test } from "./test.ts";

/** Ana Ruiz (signed-in user), Chen Wei (shared with email, never signed in), Dara Singh, and Farid Haddad (local to j_vendor_eval). */
const ANA = "who_k3d7qm2xw5tn6pfa";
const CHEN = "who_c5y3tw7ldp2aoxgm";
const DARA = "who_d4m6uk2eqf5rbhzs";
const FARID = "who_j5v2nx6cwr4tdkq7";

test("E6: a row opens that identity alone, the checkboxes make a set the inspector merges, and the search keeps the identities whose name or email holds it", async ({ page }) => {
  await open(page, "/identities");
  // The search keeps the identities whose name or email holds it, and says how many.
  await expect(page.getByTestId("identity").first()).toBeVisible();
  const all = await whenSettled(page, () => page.getByTestId("identity").count());
  expect(all).toBeGreaterThan(2);
  await page.getByLabel("Search").fill("ben@");
  await expect(page.getByTestId("identity")).toHaveCount(1);
  await expect(page.getByTestId("identities-count")).toContainText(String(all));
  await page.getByLabel("Search").fill("no such person");
  await expect(page.getByTestId("identities-none-match")).toBeVisible();
  await page.getByLabel("Search").fill("");
  await expect(page.getByTestId("identity")).toHaveCount(all);
  const [first, second, third] = [await addIdentity(page, fresh("Alpha")), await addIdentity(page, fresh("Beta")), await addIdentity(page, fresh("Gamma"))];
  await identityRow(page, first).getByTestId("identity-name").click();
  await expect(page).toHaveURL(new RegExp(`/identities/${first}$`));
  await expect(page.getByTestId("identity-detail")).toBeVisible();
  await selectIdentities(page, first, second);
  await expect(page.getByTestId("selection-panel")).toHaveAttribute("data-count", "2");
  await identityRow(page, third).getByRole("checkbox").check();
  await expect(page.getByTestId("selection-panel")).toHaveAttribute("data-count", "3");
  await page.getByRole("button", { name: /^Remove .* from the selection$/ }).first().click();
  await expect(page.getByTestId("selection-panel")).toHaveAttribute("data-count", "2");
  await page.getByTestId("selection-clear").click();
  await expect(page.getByTestId("selection-panel")).toHaveCount(0);
  await expect(page).toHaveURL(/\/identities$/);
  // A plain click on a member's name, with the address already on it, narrows the set to that one.
  await selectIdentities(page, first, second);
  await expect(page.getByTestId("selection-panel")).toBeVisible();
  await identityRow(page, first).getByTestId("identity-name").click();
  await expect(page.getByTestId("selection-panel")).toHaveCount(0);
  await expect(page.getByTestId("identity-detail")).toBeVisible();
  await expect(identityRow(page, second)).toHaveAttribute("data-selected", "false");
  await checkpoint(page);
  // Merging two selected identities leaves one row, which now carries the journeys of the other.
  await open(page, `/identities/${DARA}`);
  await expect(page.getByTestId("identity-detail")).toBeAttached();
  await openSheet(page);
  const references = page.locator("[data-rows-panel]").first();
  await expect(references).toBeVisible();
  const before = (await whenSettled(page, () => references.getAttribute("data-count"))) ?? "";
  expect(Number(before)).toBeGreaterThan(0);
  const keeper = await addIdentity(page, fresh("Keeper"));
  await expect(page.getByTestId("delete-identities")).toHaveAttribute("data-deletion", "allowed");
  await mergeIdentities(page, keeper, DARA);
  await expect(identityRow(page, DARA)).toHaveCount(0);
  await expect(identityRow(page, keeper)).toHaveAttribute("data-selected", "true");
  await expect(page.locator("[data-rows-panel]").first()).toHaveAttribute("data-count", before);
});

test("E6: an identity nothing names is deleted from its inspector, one a journey names cannot be, and Delete over several waits for every one's read", async ({ page }) => {
  await open(page, "/identities");
  const spare = await addIdentity(page, fresh("Spare"));
  await expect(page.getByTestId("delete-identities")).toHaveAttribute("data-deletion", "allowed");
  await page.getByTestId("delete-identities").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(identityRow(page, spare)).toHaveCount(0);
  await expect(page).toHaveURL(/\/identities$/);

  await identityRow(page, ANA).getByTestId("identity-name").click();
  await expect(page.getByTestId("identity-detail")).toBeAttached();
  await openSheet(page);
  const references = page.getByTestId("identity-references");
  await expect(references).toBeVisible();
  await expect(page.getByTestId("delete-identities")).toHaveAttribute("data-deletion", "referenced");
  await expect(page.getByTestId("delete-identities").getByRole("button", { name: "Delete", exact: true })).toBeDisabled();
  // Each journey or route that names her is a link to it.
  const links = references.getByRole("link");
  await expect(links.first()).toHaveAttribute("href", /^\/(journeys|routes)\//);
  await checkpoint(page);
  // Delete over several waits for every one's read, and stays off while any is named.
  const another = await addIdentity(page, fresh("Spare"));
  await selectIdentities(page, another, ANA);
  await expect(page.getByTestId("delete-identities")).toHaveAttribute("data-deletion", "referenced");
  await expect(page.getByTestId("delete-identities").getByRole("button", { name: /^Delete/ })).toBeDisabled();
  await page.getByRole("button", { name: /^Remove Ana Ruiz from the selection$/ }).click();
  await expect(page.getByTestId("delete-identities")).toHaveAttribute("data-deletion", "allowed");
});

test("E6: on a phone a row opens its identity, and the form's fields and Save stay reachable with the keyboard up", async ({ page }) => {
  // A window as short as a phone with its keyboard open.
  await page.setViewportSize({ width: 390, height: 460 });
  await open(page, "/identities");
  const key = await addIdentity(page, fresh("Phone person"));
  await expect(page.getByTestId("identity-detail")).toBeVisible();
  await openSheet(page);
  await page.getByTestId("identity-detail").getByRole("button", { name: "Edit" }).click();
  const name = fresh("Renamed");
  await page.getByTestId("identity-detail").getByLabel("Name").fill(name);
  const save = page.getByTestId("identity-detail").getByRole("button", { name: "Save" });
  // The inspector scrolls inside the sheet, so Save is one scroll away, never past the window or under the sheet.
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 0.95 });
  await save.click();
  await expect(identityRow(page, key).getByTestId("identity-name")).toHaveText(name);
});

test("C21, E8: /identities groups Users and Shared, hides journey-only people, and redirects /identities/<local-key>", async ({ page }) => {
  await open(page, "/identities");
  const usersGroup = page.getByTestId("identity-group-users");
  const sharedGroup = page.getByTestId("identity-group-shared");
  await expect(usersGroup).toBeVisible();
  await expect(sharedGroup).toBeVisible();
  // Ana signs in: under Users with a You or User badge.
  const anaRow = usersGroup.locator(`[data-testid="identity"][data-identity="${ANA}"]`);
  await expect(anaRow).toBeVisible();
  await expect(anaRow.locator('[data-testid="yours"], [data-testid="user-badge"]')).toHaveCount(1);
  // Chen has an email but never signed in: under Shared with no badge.
  const chenRow = sharedGroup.locator(`[data-testid="identity"][data-identity="${CHEN}"]`);
  await expect(chenRow).toBeVisible();
  await expect(chenRow.locator('[data-testid="yours"], [data-testid="user-badge"]')).toHaveCount(0);
  // Farid is local to j_vendor_eval: never shown on /identities.
  await expect(identityRow(page, FARID)).toHaveCount(0);
  await checkpoint(page);

  // Direct URL to a journey-local identity redirects straight to that journey's People inspector.
  await page.goto(`/identities/${FARID}`);
  await expect(page).toHaveURL(new RegExp(`/journeys/j_vendor_eval/people/${FARID}$`));
  await openSheet(page);
  const detail = page.getByTestId("journey-person-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId("identity-scope")).toHaveText("Only in this journey");
  await expect(detail.getByTestId("person-named-on")).toBeVisible();
  await checkpoint(page);
});

test("C21, E8: journey-local people stay scoped to their journey and can be edited, shared, and moved back", async ({ page }) => {
  const journey = await ownJourney(page.request, "vendor-evaluation");
  await openAt(page, journey.id, "list", { node: "n_who_owns" });
  await openSheet(page);
  const panel = nodePanel(page, "n_who_owns");
  const localName = fresh("LocalOwner");
  await panel.getByLabel("Answer").selectOption("__new");
  await expect(panel.getByTestId("new-person-fields")).toBeVisible();
  await panel.getByLabel("Name of someone new").fill(localName);
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByTestId("new-person-fields")).toHaveCount(0);

  // They appear on Summary's About card, not on /identities, and not in another journey's pickers.
  await open(page, `/journeys/${journey.id}`);
  await expect(page.getByTestId("summary-people")).toContainText(localName);
  await open(page, "/identities");
  await expect(page.getByTestId("identity-list")).not.toContainText(localName);
  await openAt(page, "j_hiring", "list", { node: "n_make_offer" });
  await openSheet(page);
  await expect(nodePanel(page, "n_make_offer")).not.toContainText(localName);

  // Open from JourneyCard's People fold, edit name, then Share across journeys.
  const card = await openJourneyCard(page, journey.id);
  await openSheet(page);
  const fold = await section(card, "card-people");
  await fold.getByRole("link", { name: localName }).click();
  await expect(page).toHaveURL(new RegExp(`/journeys/${journey.id}/people/who_`));
  const personKey = /\/people\/(who_[a-z0-9]+)/.exec(page.url())?.[1] ?? "";
  expect(personKey).not.toBe("");
  const detail = page.getByTestId("journey-person-detail");
  await expect(detail.getByTestId("person-named-on")).toBeVisible();
  await detail.getByRole("button", { name: "Edit" }).click();
  const renamed = fresh("SharedNow");
  await detail.getByLabel("Name", { exact: true }).fill(renamed);
  await detail.getByRole("button", { name: "Save" }).click();
  await expect(detail.getByTestId("detail-title")).toHaveText(renamed);

  await detail.getByTestId("share-across-journeys").click();
  await expect(page).toHaveURL(new RegExp(`/journeys/${journey.id}\\?view=graph`));

  // Now under Shared on /identities, and eligible for "Move to <Journey>".
  await open(page, `/identities/${personKey}`);
  await openSheet(page);
  await expect(page.getByTestId("identity-group-shared").locator(`[data-testid="identity"][data-identity="${personKey}"]`)).toBeVisible();
  await page.getByTestId("move-to-journey").click();
  await expect(identityRow(page, personKey)).toHaveCount(0);
});

test("C21, E8: a journey can add and merge a local contact into a shared person, and assign someone new inline", async ({ page }) => {
  const journey = await ownJourney(page.request, "vendor-evaluation");
  await open(page, `/journeys/${journey.id}/people?view=graph`);
  await openSheet(page);
  const dupName = fresh("DupLocal");
  await page.getByTestId("create-identity").getByLabel("Name").fill(dupName);
  await page.getByTestId("create-identity").getByRole("button", { name: "Add person" }).click();
  await expect(page.getByTestId("journey-person-detail").getByTestId("detail-title")).toHaveText(dupName);
  const mergeBox = page.getByTestId("merge-into");
  await mergeBox.getByLabel("Merge into").selectOption(CHEN);
  await mergeBox.getByRole("button", { name: "Merge" }).click();
  await expect(page.getByTestId("journey-person-detail")).toHaveCount(0);

  // Inline "Someone new..." in OwnerSelect on an unassigned node.
  await openAt(page, journey.id, "list", { node: "n_access" });
  await openSheet(page);
  const assignSelect = page.getByTestId("assign-owner");
  await expect(assignSelect).toBeVisible();
  const inlineName = fresh("InlineOwner");
  await assignSelect.selectOption("__new");
  const strip = page.getByTestId("assign-new-person");
  await expect(strip).toBeVisible();
  await strip.getByLabel("Name of someone new").fill(inlineName);
  await strip.getByRole("button", { name: "Assign" }).click();
  await expect(page.getByTestId("detail-meta")).toContainText(inlineName);
});
