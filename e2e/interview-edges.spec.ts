import { test, expect, type Page } from "@playwright/test";
import { arrangeSubmissionMix, closeDb } from "./db";
import { AUTH_FILES } from "./helpers";

const SHOTS = "test-results/interview-edges";

/** Interview edge cases found in the 2026-12-21 section audit. */
test.describe("Interview edge cases", () => {
  // The recruiter's computer is in India; the interviews are not.
  test.use({ storageState: AUTH_FILES.recruiter, timezoneId: "Asia/Kolkata" });
  test.afterAll(async () => {
    await closeDb();
  });

  const choose = async (page: Page, id: string, name: RegExp) => {
    await page.locator(`#${id}`).click();
    await page.getByRole("option", { name }).first().click();
  };

  test("a time belongs to the zone picked, and editing keeps everything", async ({ page }) => {
    const { rows } = await arrangeSubmissionMix(["RESUME_PICKED"]);
    await page.goto(`/submissions/${rows[0].subId}`);
    await page.getByRole("button", { name: "Add round" }).click();
    const dialog = page.getByRole("dialog").first();
    await page.locator("#roundName").fill("Tech");
    await choose(page, "interviewType", /Client/);
    await choose(page, "interviewMode", /Phone/);
    await dialog.getByText("TBD").first().click();
    await page.locator("#scheduledAt").click();
    await page.getByRole("button", { name: /next month/i }).click();
    await page.locator(".rdp-pop button").filter({ hasText: /^15$/ }).first().click();
    await page.getByLabel("Hour").selectOption("8");
    await page.getByLabel("AM/PM").selectOption("PM");
    await page.locator("#roundName").click();
    // Zone last: the clock must stay as typed.
    await choose(page, "scheduledTimezone", /Eastern/);
    await expect(page.locator("#scheduledAt")).toContainText("15, ");
    await expect(page.locator("#scheduledAt")).toContainText("8:00 PM");
    await expect(dialog.getByText(/For you, that's .* India time\./)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/form.png` });
    await dialog.getByRole("button", { name: "Add round" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/15, \d{4}, 8:00 PM/)).toBeVisible();

    // Same person, same hour: asks first, then books when told to.
    await page.getByRole("button", { name: "Add round" }).click();
    await page.locator("#roundName").fill("Second");
    await choose(page, "interviewType", /Client/);
    await choose(page, "interviewMode", /Phone/);
    await dialog.getByText("TBD").first().click();
    await page.locator("#scheduledAt").click();
    await page.getByRole("button", { name: /next month/i }).click();
    await page.locator(".rdp-pop button").filter({ hasText: /^15$/ }).first().click();
    await page.getByLabel("Hour").selectOption("8");
    await page.getByLabel("AM/PM").selectOption("PM");
    await page.locator("#roundName").click();
    await choose(page, "scheduledTimezone", /Eastern/);
    await dialog.getByRole("button", { name: "Add round" }).click();
    await expect(dialog.getByText(/already has an interview on/)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/clash.png` });
    await dialog.getByRole("button", { name: "Book anyway" }).click();
    await expect(dialog).toBeHidden();
    await page.getByTitle("Remove round").last().click();
    await page.getByRole("button", { name: "Remove round", exact: true }).last().click();
    await expect(page.getByTitle("Remove round")).toHaveCount(1);

    // The edit form shows the same clock, and a save doesn't move it.
    await page.getByRole("button", { name: "Edit", exact: true }).last().click();
    await expect(page.locator("#scheduledAt")).toContainText("8:00 PM");
    await page.locator("#roundName").fill("Tech renamed");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(/Tech renamed/).first()).toBeVisible();
    await expect(page.getByText(/15, \d{4}, 8:00 PM/)).toBeVisible();

    // Lists show the interview's own day, not tomorrow in UTC.
    await page.goto(`/interviews?q=${encodeURIComponent(rows[0].candidateName)}`);
    await expect(page.locator("tbody tr").first()).toContainText(/ 15, \d{4}/);
  });

  test("a round awaiting a decision can be edited without losing its feedback", async ({ page }) => {
    const { rows } = await arrangeSubmissionMix(["RESUME_PICKED"]);
    await page.goto(`/submissions/${rows[0].subId}`);
    await page.getByRole("button", { name: "Add round" }).click();
    const dialog = page.getByRole("dialog").first();
    await dialog.getByRole("button", { name: "Already happened" }).click();
    await page.locator("#roundName").fill("Panel");
    await choose(page, "interviewType", /Client/);
    await choose(page, "result", /Awaiting decision/);
    await choose(page, "interviewMode", /Phone/);
    await dialog.getByText("TBD").first().click();
    await page.locator("#scheduledAt").click();
    await page.locator(".rdp-pop button").filter({ hasText: /^1$/ }).first().click();
    await page.locator("#roundName").click();
    await page.locator("#feedback").fill("Went well");
    await page.locator("#notes").fill("dial 4455");
    await dialog.getByRole("button", { name: "Add round" }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("button", { name: "Edit", exact: true }).last().click();
    await dialog.getByRole("button", { name: "Scheduling" }).click();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Went well")).toBeVisible();
    await expect(page.getByText("dial 4455")).toBeVisible();
  });

  test("warnings: early result, removal effect; phone list shows when", async ({ page }) => {
    const { rows } = await arrangeSubmissionMix(["RESUME_PICKED"]);
    await page.goto(`/submissions/${rows[0].subId}`);
    await page.getByRole("button", { name: "Add round" }).click();
    const dialog = page.getByRole("dialog").first();
    await page.locator("#roundName").fill("Tech");
    await choose(page, "interviewType", /Client/);
    await choose(page, "interviewMode", /Phone/);
    await dialog.getByText("TBD").first().click();
    await choose(page, "scheduledTimezone", /Eastern/);
    await page.locator("#scheduledAt").click();
    await page.getByRole("button", { name: /next month/i }).click();
    await page.locator(".rdp-pop button").filter({ hasText: /^15$/ }).first().click();
    await page.locator("#roundName").click();
    await dialog.getByRole("button", { name: "Add round" }).click();
    await expect(dialog).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/interviews?q=${encodeURIComponent(rows[0].candidateName)}`);
    await expect(page.locator("tbody tr").first().getByText(/ 15, \d{4}, \d+:\d\d [AP]M E[SD]T/)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/phone.png` });
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto(`/submissions/${rows[0].subId}`);
    await page.getByRole("button", { name: "Log result" }).first().click();
    await dialog.getByText("Selected — candidate cleared").click();
    await expect(dialog.getByText("hasn't happened yet.")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/early.png` });
    await page.locator("#feedback").fill("Great");
    await dialog.getByRole("button", { name: "Save result anyway" }).click();
    await expect(dialog).toBeHidden();

    await page.getByTitle("Remove round").click();
    await expect(page.getByText("The submission will move back from Selected to")).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/remove.png` });
  });
});
