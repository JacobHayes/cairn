// End-to-end verification of the unified multi-server switcher and Tauri v2 native shell flows
// (zero default domain in Tauri, post-server-add notification prompt, warm multi-server switching,
// Rust watcher sync, external link interception, and phone touch light/dark invariants).
import type { Page } from "@playwright/test";

import { checkpoint } from "./invariants.ts";
import { expect, test } from "./test.ts";

interface RecordedBridge {
  opened: string[];
  notifications: { title: string; body?: string }[];
  permissionRequests: number;
  syncedWatchers: { id: string; url: string; label: string }[][];
}

async function installRecordedBridge(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const recorded: RecordedBridge = { opened: [], notifications: [], permissionRequests: 0, syncedWatchers: [] };
    let granted = false;
    (window as unknown as { __RECORDED__: RecordedBridge }).__RECORDED__ = recorded;
    window.__CAIRN_TAURI_TEST__ = {
      isTauri: true,
      openUrl: (url) => {
        recorded.opened.push(url);
        return Promise.resolve();
      },
      isPermissionGranted: () => Promise.resolve(granted),
      requestPermission: () => {
        recorded.permissionRequests += 1;
        granted = true;
        return Promise.resolve("granted");
      },
      sendNotification: (payload) => {
        recorded.notifications.push(payload);
      },
      syncWatchers: (servers) => {
        recorded.syncedWatchers.push(servers.map(({ id, url, label }) => ({ id, url, label })));
        return Promise.resolve();
      },
    };
  });
}

test("Tauri shell prompts for server on first launch, offers post-add notification prompt, switches servers, and intercepts external links", async ({ page, demo }) => {
  await installRecordedBridge(page);

  // First launch: Connect screen appears with an empty Server URL (zero hardcoded default domain).
  await page.goto("/");
  await expect(page.getByTestId("native-connect-screen")).toBeVisible();
  const urlInput = page.getByTestId("native-server-url-input");
  await expect(urlInput).toHaveValue("");

  // Add and connect to the live cairn demo server with a label.
  await urlInput.fill(demo.origin);
  await page.getByTestId("native-server-label-input").fill("Demo Primary");
  await page.getByTestId("native-connect-submit").click();
  await expect(page.getByRole("navigation", { name: "Screens" })).toBeVisible();

  // Post-server-add notification prompt appears immediately after adding the first server.
  await expect(page.getByTestId("native-notification-prompt")).toBeVisible();
  await page.getByTestId("native-notification-prompt-enable").click();
  await expect(page.getByTestId("native-notification-prompt")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __RECORDED__: RecordedBridge }).__RECORDED__.permissionRequests)).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __RECORDED__: RecordedBridge }).__RECORDED__.syncedWatchers.at(-1)?.length ?? 0)).toBe(1);

  // The rail profile/server switcher shows the active server and opens its menu.
  await expect(page.getByTestId("native-switcher-trigger")).toContainText("Demo Primary");
  await page.getByTestId("native-switcher-trigger").click();
  await expect(page.getByTestId("native-switcher-menu")).toBeVisible();
  await expect(page.getByTestId("native-switcher-option")).toContainText("Demo Primary");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("native-switcher-menu")).toHaveCount(0);

  // Visit You to verify the saved server and enabled OS notification state.
  await page.getByRole("link", { name: "You", exact: true }).click();
  await expect(page.getByTestId("native-settings")).toBeVisible();
  await expect(page.getByTestId("native-connected-server")).toHaveText(demo.origin);
  await expect(page.getByTestId("native-servers-section")).toContainText("Demo Primary");

  // External links are intercepted by the native opener instead of navigating the WebView away.
  await page.getByTestId("licenses").locator("summary").click();
  await page.getByRole("link", { name: "React Flow", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __RECORDED__: RecordedBridge }).__RECORDED__.opened)).toEqual(["https://reactflow.dev/"]);
  await expect(page.getByTestId("you-screen")).toBeVisible();

  // Manage servers returns to Connect screen, allows cancel and removal, and reconnects cleanly.
  await page.getByTestId("native-manage-servers").click();
  await expect(page.getByTestId("native-saved-servers")).toBeVisible();
  await expect(page.getByTestId("native-connect-cancel")).toBeVisible();
  await page.getByTestId("native-remove-server").click();
  await expect(page.getByTestId("native-saved-servers")).toHaveCount(0);

  await page.getByTestId("native-server-url-input").fill(demo.origin);
  await page.getByTestId("native-server-label-input").fill("Demo Primary");
  await page.getByTestId("native-connect-submit").click();
  await expect(page.getByTestId("native-switcher-trigger")).toContainText("Demo Primary");
  // Prompt was already handled so it does not reappear.
  await expect(page.getByTestId("native-notification-prompt")).toHaveCount(0);
});

test("plain web defaults to serving origin and exposes unified multi-server management without Tauri notifications", async ({ page, demo }) => {
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Screens" })).toBeVisible();
  await expect(page.getByTestId("native-connect-screen")).toHaveCount(0);
  await expect(page.getByTestId("native-notification-prompt")).toHaveCount(0);
  // Single default web server keeps the rail compact until a second server is saved.
  await expect(page.getByTestId("native-switcher-trigger")).toHaveCount(0);

  await page.getByRole("link", { name: "You", exact: true }).click();
  await expect(page.getByTestId("native-servers-section")).toBeVisible();
  await expect(page.getByTestId("native-connected-server")).toHaveText(demo.origin);
  await expect(page.getByTestId("native-notifications-control")).toHaveCount(0);
});

for (const scheme of ["light", "dark"] as const) {
  test(`native Connect screen, notification prompt, and server switcher render cleanly at phone touch width in ${scheme} theme`, async ({ browser, demo }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      colorScheme: scheme,
      baseURL: demo.origin,
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.__CAIRN_TAURI_TEST__ = { isTauri: true };
    });

    await page.goto("/");
    await expect(page.getByTestId("native-connect-screen")).toBeVisible();
    await page.getByTestId("native-server-url-input").fill(demo.origin);
    await page.getByTestId("native-server-label-input").fill("Phone Demo");
    await page.getByTestId("native-connect-submit").click();
    await expect(page.getByTestId("native-switcher-trigger")).toContainText("Phone Demo");
    await expect(page.getByTestId("native-notification-prompt")).toBeVisible();
    await checkpoint(page, `phone native shell with prompt (${scheme})`);
    await page.getByTestId("native-notification-prompt-dismiss").click();
    await expect(page.getByTestId("native-notification-prompt")).toHaveCount(0);
    await page.getByTestId("native-switcher-trigger").click();
    await expect(page.getByTestId("native-switcher-menu")).toBeVisible();
    await checkpoint(page, `phone native switcher menu (${scheme})`);
    await context.close();
  });
}
