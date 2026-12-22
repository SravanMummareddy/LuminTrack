import { test, expect } from "@playwright/test";

for (const route of ["submissions", "vendor-portal", "candidates", "interviews", "placements"]) {
  test(`${route} keeps list tools accessible at desktop and phone widths`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 768 });
    await page.goto(`/${route}`);
    const main = page.getByRole("main");
    const columns = main.getByRole("button", { name: /^Columns/ });
    await expect(columns).toBeVisible();
    const row = main.locator("tbody tr").first();
    await expect(row).toBeVisible();
    // Keep the first record in the upper portion of a laptop viewport.
    expect((await row.boundingBox())!.y).toBeLessThan(280);
    for (const width of [1280, 683, 390]) {
      await page.setViewportSize({ width, height: 768 });
      await columns.focus();
      await page.keyboard.press("Enter");
      await expect(columns).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      await expect(columns).toBeFocused();
      await expect(columns).toHaveAttribute("aria-expanded", "false");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
}

test("submission quick filters and views stay accessible", async ({ page }) => {
  await page.goto("/submissions");
  const missing = page.getByRole("checkbox", { name: "Missing résumé" });
  await missing.click();
  await expect(missing).toBeChecked();
  await expect(missing).toBeFocused();
  const views = page.getByRole("button", { name: "Views", exact: true });
  await views.click();
  await page.keyboard.press("Escape");
  await expect(views).toBeFocused();
  await expect(views).toHaveAttribute("aria-expanded", "false");
  await missing.click();
  await expect(missing).not.toBeChecked();
});

test("interview view switch preserves filters and only lists offer Columns", async ({ page }) => {
  await page.goto("/interviews?result=WAITING");
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Schedule", exact: true }).click();
  await expect(page).toHaveURL(/view=schedule/);
  await expect(page).toHaveURL(/result=WAITING/);
  await expect(main.getByRole("button", { name: /^Columns/ })).toHaveCount(0);
  await main.getByRole("link", { name: "List", exact: true }).click();
  await expect(main.getByRole("button", { name: /^Columns/ })).toBeVisible();
  await expect(page).toHaveURL(/result=WAITING/);
});

test("wrapped client filter stays inside the phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 768 });
  await page.goto("/submissions");
  const client = page.getByRole("button", { name: "Client", exact: true });
  await client.click();
  const input = page.getByPlaceholder("Search client…");
  await expect(input).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.keyboard.press("Escape");
  await expect(client).toBeFocused();
});

for (const route of ["vendor-portal", "submissions", "placements"]) {
  test(`${route} status tabs fit without internal scrollbars`, async ({ page }) => {
    await page.goto(`/${route}`);
    const tabs = page.getByRole("navigation", { name: "Status" });
    await expect(tabs).toBeVisible();
    await page.addStyleTag({ content: "nav::-webkit-scrollbar { width: 17px; height: 17px; }" });
    for (const width of [1366, 1024, 683, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      const overflow = await tabs.evaluate((nav) => ({
        x: nav.scrollWidth - nav.clientWidth,
        y: nav.scrollHeight - nav.clientHeight,
      }));
      expect(overflow, `Status tabs at ${width}px`).toEqual({ x: 0, y: 0 });
      await expect(tabs.getByRole("link").last()).toBeInViewport({ ratio: 1 });
    }
  });
}
