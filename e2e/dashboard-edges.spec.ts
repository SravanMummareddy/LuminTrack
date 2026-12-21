import { test, expect } from "@playwright/test";
import { AUTH_FILES } from "./helpers";

/** Dashboard edge cases found in the 2026-12-21 section audit. */
test.describe("Dashboard edge cases", () => {
  test.describe("recruiter", () => {
    test.use({ storageState: AUTH_FILES.recruiter });

    test("opens their own scorecard, not anyone else's", async ({ page }) => {
      await page.goto("/");
      await page.getByRole("link", { name: "My scorecard" }).click();
      await expect(page.getByRole("link", { name: "Back to My Work" })).toBeVisible();
      await page.screenshot({ path: "test-results/dashboard-edges/own-scorecard.png" });
      await page.goto("/recruiters");
      await expect(page.getByText("This page is limited to managers and team leads.")).toBeVisible();
    });
  });

  test.describe("manager", () => {
    test.use({ storageState: AUTH_FILES.admin });

    test("a number opens a list showing the same count", async ({ page }) => {
      await page.goto("/?preset=year");
      for (const label of ["Active requirements", "Joined"]) {
        const tile = page.getByRole("link", { name: new RegExp(label) }).first();
        const n = Number((await tile.textContent())!.match(/\d+/)![0]);
        await tile.click();
        await expect(page.getByText(new RegExp(`^${n} (requirements?|submissions?)$`))).toBeVisible();
        await page.goBack();
      }
    });
  });
});
