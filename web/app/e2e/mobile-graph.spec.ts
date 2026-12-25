// Mobile Graph & Inspector Sheet UX checks at phone touch viewports (390x844 portrait in light and
// dark color schemes, plus 844x390 landscape): coarse-pointer canvas card buttons, touch pan (canvas
// and starting on a card), 2-finger pinch-to-zoom, bottom sheet header & drag ergonomics, 16px phone
// inputs, and landscape coarse-pointer rail targets.
import type { BrowserContext, Page } from "@playwright/test";

import { expect, test } from "./test.ts";

import { openAt, whenSettled } from "./shell.ts";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

async function expectCardButtonsCompact(page: Page): Promise<void> {
  const cardAudit = await whenSettled(page, () =>
    page.evaluate(() => {
      const toggles = [...document.querySelectorAll<HTMLElement>(".react-flow__node .node-toggle")].map((el) => ({
        w: Math.round(el.getBoundingClientRect().width),
        minW: parseFloat(getComputedStyle(el).minWidth),
      }));
      const leaking = [...document.querySelectorAll<HTMLElement>(".react-flow__node button")].filter((el) => {
        const style = getComputedStyle(el);
        const maxAllowedMinW = el.classList.contains("finding-rollup") ? 16 : 0;
        return parseFloat(style.minWidth) > maxAllowedMinW || parseFloat(style.minHeight) > 0;
      }).length;
      return { toggles, leaking };
    }),
  );
  expect(cardAudit.leaking, "canvas card buttons leaking coarse-pointer min sizes").toBe(0);
  for (const toggle of cardAudit.toggles) {
    expect(toggle.minW).toBe(0);
    expect(toggle.w).toBeLessThanOrEqual(24);
  }
}

async function expectPhoneInputsAtLeast16px(page: Page): Promise<void> {
  await page.getByTestId("controls-button").click();
  const panel = page.getByTestId("controls-panel-phone");
  await expect(panel).toBeVisible();
  const smallInputs = await whenSettled(page, () =>
    panel.evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>("input, select, textarea")]
        .filter((el) => {
          const type = (el as HTMLInputElement).type;
          return type !== "checkbox" && type !== "radio" && parseFloat(getComputedStyle(el).fontSize) < 16;
        })
        .map((el) => ({ tag: el.tagName, fontSize: parseFloat(getComputedStyle(el).fontSize) })),
    ),
  );
  expect(smallInputs, "phone inputs smaller than 16px").toEqual([]);
  await page.keyboard.press("Escape");
}

async function expectTouchPanAndPinch(page: Page, context: BrowserContext): Promise<void> {
  const cdp = await context.newCDPSession(page);
  const readTransform = () => whenSettled(page, () => page.locator(".react-flow__viewport").evaluate((el) => el.style.transform));

  const vpBefore = await readTransform();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 195, y: 360, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 125, y: 290, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(readTransform).not.toBe(vpBefore);

  const vpBeforePinch = await readTransform();
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: 150, y: 360, id: 1 },
      { x: 240, y: 360, id: 2 },
    ],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [
      { x: 100, y: 360, id: 1 },
      { x: 290, y: 360, id: 2 },
    ],
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(readTransform).not.toBe(vpBeforePinch);

  await page.locator(".react-flow__controls-fitview").click();
  const visNode = await whenSettled(page, () =>
    page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>(".react-flow__node .node-open")) {
        const r = el.getBoundingClientRect();
        if (r.width >= 20 && r.height >= 8 && r.left >= 40 && r.right <= 350 && r.top >= 190 && r.bottom <= 620) {
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
      return null;
    }),
  );
  expect(visNode).not.toBeNull();
  if (visNode !== null) {
    const vpBeforeNodePan = await readTransform();
    const urlBeforeNodePan = page.url();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: visNode.x, y: visNode.y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: visNode.x - 50, y: visNode.y - 40, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(readTransform).not.toBe(vpBeforeNodePan);
    expect(page.url()).toBe(urlBeforeNodePan);
  }
}

async function expectSheetErgonomics(page: Page): Promise<void> {
  await openAt(page, "j_vendor_eval", "graph", { node: "n_decision" });
  const head = page.locator(".inspector-head");
  await expect(head).toBeVisible();
  const sheetMetrics = await whenSettled(page, () =>
    head.evaluate((bar) => {
      const br = bar.getBoundingClientRect();
      const handle = bar.querySelector<HTMLElement>(".sheet-handle");
      const hide = bar.querySelector<HTMLElement>(".hide");
      const hr = handle?.getBoundingClientRect();
      const xr = hide?.getBoundingClientRect();
      return {
        overflow: bar.scrollWidth - Math.ceil(br.width),
        handleW: hr ? Math.round(hr.width) : 0,
        handleTouchAction: handle ? getComputedStyle(handle).touchAction : "",
        hideW: xr ? Math.round(xr.width) : 0,
        hideH: xr ? Math.round(xr.height) : 0,
        hideRight: xr ? Math.round(xr.right) : 0,
      };
    }),
  );
  expect(sheetMetrics.overflow).toBeLessThanOrEqual(1);
  expect(sheetMetrics.handleW).toBeGreaterThanOrEqual(44);
  expect(sheetMetrics.handleTouchAction).toBe("none");
  expect(sheetMetrics.hideW).toBeGreaterThanOrEqual(44);
  expect(sheetMetrics.hideH).toBeGreaterThanOrEqual(44);
  expect(sheetMetrics.hideRight).toBeLessThanOrEqual(390);

  await page.locator(".sheet-handle").click();
  await expect(page.locator(".frame")).toHaveAttribute("data-sheet", "full");
  await page.locator(".inspector-head .hide").click();
  const pill = page.locator(".rail-show");
  await expect(pill).toBeVisible();
  const pillBox = await whenSettled(page, () => pill.boundingBox());
  expect(pillBox?.height ?? 0).toBeGreaterThanOrEqual(44);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`graph touch gestures, card button sizing, 16px inputs, and sheet ergonomics (${colorScheme})`, async ({ page, context }) => {
    await page.emulateMedia({ colorScheme });
    await openAt(page, "j_vendor_eval", "graph");
    await expect(page.locator(".react-flow__viewport")).toBeVisible();

    await expectCardButtonsCompact(page);
    await expectPhoneInputsAtLeast16px(page);
    await expectTouchPanAndPinch(page, context);
    await expectSheetErgonomics(page);
  });
}

test("landscape phone (844x390) keeps left-rail targets >= 44px and controls inputs >= 16px", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openAt(page, "j_vendor_eval", "graph");
  const railTargets = await whenSettled(page, () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".rail nav a, .rail nav button.rail-tour, .rail .sync, .rail .keys-hint-button")]
        .filter((el) => el.getBoundingClientRect().width > 0)
        .map((el) => ({
          label: (el.textContent || el.getAttribute("aria-label") || "").trim(),
          h: Math.round(el.getBoundingClientRect().height),
        })),
    ),
  );
  expect(railTargets.length).toBeGreaterThan(0);
  for (const target of railTargets) {
    expect(target.h, `rail target "${target.label}" height`).toBeGreaterThanOrEqual(44);
  }
  await expectPhoneInputsAtLeast16px(page);
});
