import { test, expect } from "@playwright/test";
import { arrangeSubmissionMix, closeDb, getSubmissionStatuses } from "./db";
import { AUTH_FILES, keepRequirementOpen } from "./helpers";

/** Submission edge cases found in the 2026-12-21 section audit. */
test.describe("Submission edge cases", () => {
  test.use({ storageState: AUTH_FILES.recruiter });
  test.afterAll(async () => {
    await closeDb();
  });

  test("a stale page can't undo a rejection, and the reason shows", async ({ page, browser }) => {
    const { rows } = await arrangeSubmissionMix(["SELECTED"]);
    const url = `/submissions/${rows[0].subId}`;
    await page.goto(url);

    const other = await (await browser.newContext({ storageState: AUTH_FILES.admin })).newPage();
    await other.goto(url);
    await other.getByRole("button", { name: "Reject", exact: true }).click();
    const dialog = other.getByRole("dialog");
    await dialog.locator("[aria-haspopup=listbox], [role=combobox]").first().click();
    const option = other.getByRole("option").nth(1);
    const reason = (await option.innerText()).trim();
    await option.click();
    await dialog.getByRole("button", { name: /reject/i }).last().click();
    const shown = other.locator("dt", { hasText: "Rejection reason" }).locator("..");
    await expect(shown).toContainText(reason);
    await other.context().close();

    await page.getByRole("button", { name: /Advance to offer released/ }).click();
    await page.getByRole("dialog").getByRole("button").last().click();
    await expect(page.getByText(/changed this to Rejected since you opened it/)).toBeVisible();
    expect((await getSubmissionStatuses([rows[0].subId]))[rows[0].subId]).toBe("REJECTED");
  });

  test("two editors: nothing is lost, and the same field asks", async ({ page, browser }) => {
    const { rows } = await arrangeSubmissionMix(["SUBMITTED"]);
    const url = `/submissions/${rows[0].subId}`;
    const other = await (await browser.newContext({ storageState: AUTH_FILES.admin })).newPage();
    const save = (p: typeof page) => p.getByRole("button", { name: "Save changes" }).click();

    await page.goto(`${url}/edit`);
    await other.goto(`${url}/edit`);
    await other.locator("#billRate").fill("88");
    await save(other);
    await other.waitForURL((u) => u.pathname === url);
    await page.locator("#submissionNotes").fill("my note");
    await save(page);
    await page.waitForURL((u) => u.pathname === url);
    await expect(page.getByText("$88/hr")).toBeVisible();

    await page.goto(`${url}/edit`);
    await other.goto(`${url}/edit`);
    await other.locator("#billRate").fill("90");
    await save(other);
    await other.waitForURL((u) => u.pathname === url);
    await page.locator("#billRate").fill("95");
    await save(page);
    await expect(page.getByText(/changed this submission while you were editing/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Save my version" })).toBeInViewport();
    await page.getByRole("button", { name: "Save my version" }).click();
    await page.waitForURL((u) => u.pathname === url);
    await expect(page.getByText("$95/hr")).toBeVisible();
    await other.context().close();
  });

  test("the list popup offers only valid moves and asks for dates", async ({ page }) => {
    await keepRequirementOpen(page);
    const { token, rows } = await arrangeSubmissionMix(["SUBMITTED", "OFFER_ACCEPTED", "ON_HOLD"]);
    const now = async (i: number) => (await getSubmissionStatuses([rows[i].subId]))[rows[i].subId];
    const dialog = page.getByRole("dialog", { name: "Update status" });
    const open = (label: RegExp) => page.getByRole("button", { name: label }).click();
    await page.goto(`/submissions?q=${token}`);

    await open(/Status: Submitted/);
    await expect(dialog.getByRole("radio")).toHaveCount(3);
    await expect(dialog.getByRole("radio", { name: "Resume picked" })).toBeChecked();
    await dialog.getByRole("button", { name: "Update status" }).click();
    await expect(dialog).toBeHidden();
    expect(await now(0)).toBe("RESUME_PICKED");

    await open(/Status: Resume picked/);
    await expect(dialog.getByRole("link", { name: "Open interview rounds" })).toBeVisible();
    await dialog.getByRole("button", { name: "Update status" }).click();
    await expect(dialog.getByText("Pick what to change.")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await open(/Status: On hold/);
    await dialog.getByRole("radio", { name: "Submitted" }).check();
    await dialog.getByRole("button", { name: "Update status" }).click();
    await expect(dialog).toBeHidden();
    expect(await now(2)).toBe("SUBMITTED");

    await open(/Status: Offer accepted/);
    await expect(dialog.getByText("Date they joined")).toBeVisible();
    await dialog.getByRole("button", { name: "Update status" }).click();
    await expect(dialog).toBeHidden();
    expect(await now(1)).toBe("JOINED");

    await open(/Status: Joined/);
    await expect(dialog.getByRole("radio", { name: "Reject" })).toHaveCount(0);
    await dialog.getByRole("radio", { name: /Joined by mistake/ }).check();
    await dialog.getByRole("button", { name: "Update status" }).click();
    await expect(dialog.getByText("Say why you're moving it back.")).toBeVisible();
    expect(await now(1)).toBe("JOINED");
    await dialog.getByRole("radio", { name: /Started, then left/ }).check();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/\/placements\/.+/);
    await expect(page.getByRole("button", { name: "End placement" })).toBeVisible();
  });
});
