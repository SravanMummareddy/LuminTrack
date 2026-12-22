import { test, expect } from "@playwright/test";
import { AUTH_FILES } from "./helpers";

/** Settings edge cases found in the 2026-12-21 section audit. */
test.describe("Settings edge cases", () => {
  test.use({ storageState: AUTH_FILES.admin });

  test("deactivating someone offers to hand over their open work", async ({ page }) => {
    await page.goto("/settings?tab=users");
    await page.getByPlaceholder("Search by name or email…").fill("Hrishikesh");
    await page.getByRole("button", { name: "Edit" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox", { name: "Active" }).uncheck();
    await expect(dialog.getByText(/still has work open/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Deactivate" })).toBeVisible();
    await page.screenshot({ path: "test-results/settings-edges/handover.png" });
    // Ticking Active again hides it; nothing is saved in this test.
    await dialog.getByRole("checkbox", { name: "Active" }).check();
    await expect(dialog.getByText(/still has work open/)).toBeHidden();
    await dialog.getByRole("checkbox", { name: "Active" }).uncheck();
    const link = dialog.getByRole("link", { name: /View the \d+/ });
    const n = Number((await link.textContent())!.match(/\d+/)![0]);
    await link.click();
    await expect(page.getByText(new RegExp(`^${n} submissions?$`))).toBeVisible();
  });

  test("on a phone, the tab you're on is in view", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/settings?tab=roles");
    await expect(page.getByRole("tab", { name: "Roles" })).toBeInViewport();
  });
});
