import { test, expect } from "@playwright/test";
import { closeDb, createBareCandidate } from "./db";
import { AUTH_FILES } from "./helpers";

/** Bench edge cases found in the 2026-12-21 section audit. */
test.describe("Bench edge cases", () => {
  test.use({ storageState: AUTH_FILES.recruiter });
  test.afterAll(async () => {
    await closeDb();
  });

  test("Placed can't be picked, and a deactivated person can't be put back", async ({ page }) => {
    const { id } = await createBareCandidate();
    await page.goto(`/candidates/${id}`);
    await page.getByRole("button", { name: "Add to bench" }).click();
    await page.getByRole("link", { name: "View on bench" }).click();
    await page.waitForURL(/\/bench\/[^/]+$/);
    const bench = page.url();

    await page.goto(`${bench}/edit`);
    await page.locator("#marketingStatus").click();
    await expect(page.getByRole("option", { name: "Paused" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Placed" })).toHaveCount(0);

    await page.goto(`/candidates/${id}`);
    await page.getByRole("button", { name: "Deactivate" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
    await expect(page.getByRole("button", { name: "Reactivate" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Market again" })).toHaveCount(0);

    await page.goto(bench);
    await expect(page.getByText("Inactive", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add back to bench" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Submit to a requirement" })).toHaveCount(0);
  });
});
