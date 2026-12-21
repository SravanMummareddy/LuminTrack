import { test, expect, type Page } from "@playwright/test";
import {
  arrangeOfferAccepted,
  closeDb,
  getPlacementStatusForSubmission,
} from "./db";
import { AUTH_FILES } from "./helpers";

const SHOTS = "test-results/placement-edges";
const day = (n: number) => new Date(Date.now() + n * 86_400_000);

/** Placement edge cases found in the 2026-12-21 section audit. */
test.describe("Placement edge cases", () => {
  test.use({ storageState: AUTH_FILES.admin });
  test.afterAll(async () => {
    await closeDb();
  });

  async function joinedToday(page: Page) {
    const { subId, candidateName } = await arrangeOfferAccepted();
    await page.goto(`/submissions/${subId}`);
    await page
      .getByRole("button", { name: "Mark joined", exact: true })
      .click();
    const join = page.getByRole("dialog");
    await join.locator("#actualJoinDlg").click();
    await page.locator("[data-today] button").first().click();
    await join
      .getByRole("button", { name: "Mark joined", exact: true })
      .click();
    // The requirement may still be open: Joined offers to close it.
    const ask = page.getByRole("dialog", {
      name: "Joined. Close the requirement?",
    });
    await expect
      .poll(() => getPlacementStatusForSubmission(subId))
      .toBe("ACTIVE");
    if (await ask.isVisible()) {
      await page.screenshot({ path: `${SHOTS}/joined-ask.png` });
      await ask.getByRole("button", { name: "Keep it open" }).click();
    }
    await page.goto(`/placements?q=${encodeURIComponent(candidateName)}`);
    await page.getByRole("link", { name: candidateName }).first().click();
    await expect(
      page.getByRole("button", { name: "End placement" }),
    ).toBeVisible();
    return { subId, candidateName };
  }

  async function end(page: Page, date: Date, button: string) {
    await page.getByRole("button", { name: "End placement" }).click();
    const dialog = page.getByRole("dialog", { name: "End placement" });
    await dialog.locator("#endReason").click();
    await page.getByRole("option", { name: "Completed" }).click();
    await dialog.locator("#endDate").click();
    // The form may open on a planned date: today has its own marker.
    if (date.toDateString() === new Date().toDateString()) {
      // It opens on the planned date, 20 days on: back to this month if needed.
      if (day(20).getMonth() !== new Date().getMonth())
        await page.getByRole("button", { name: /previous month/i }).click();
      await page.locator("[data-today] button").first().click();
    } else {
      const now = new Date();
      const months =
        (date.getFullYear() - now.getFullYear()) * 12 +
        date.getMonth() -
        now.getMonth();
      for (let i = 0; i < months; i++)
        await page.getByRole("button", { name: /next month/i }).click();
      await page
        .locator(".rdp-pop button")
        .filter({ hasText: new RegExp(`^${date.getDate()}$`) })
        .first()
        .click();
    }
    await expect(dialog.getByRole("button", { name: button })).toBeVisible();
    await page.screenshot({
      path: `${SHOTS}/end-${button.replace(/ /g, "-")}.png`,
    });
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog).toBeHidden();
  }

  test("a future end is planned, ending can be undone", async ({ page }) => {
    const { subId, candidateName } = await joinedToday(page);

    await end(page, day(20), "Set end date");
    await expect(
      page.getByText(
        new RegExp(`Ending .* Completed\\. ${candidateName} stays Placed`),
      ),
    ).toBeVisible();
    expect(await getPlacementStatusForSubmission(subId)).toBe("ACTIVE");
    await page.screenshot({ path: `${SHOTS}/planned.png`, fullPage: true });

    await end(page, day(0), "End placement");
    await expect
      .poll(() => getPlacementStatusForSubmission(subId))
      .toBe("ENDED");
    await page.getByRole("button", { name: "Undo end" }).click();
    await page.screenshot({ path: `${SHOTS}/undo.png` });
    await page
      .getByRole("dialog", { name: "Undo the end?" })
      .getByRole("button", { name: "Undo end" })
      .click();
    await expect
      .poll(() => getPlacementStatusForSubmission(subId))
      .toBe("ACTIVE");
    // The planned end it replaced comes back.
    await expect(page.getByText(/Ending .* Completed/)).toBeHidden();
  });

  test("extending warns when pay would be above bill", async ({ page }) => {
    await joinedToday(page);
    await page.getByRole("button", { name: "Extend" }).click();
    const dialog = page.getByRole("dialog", { name: "Extend placement" });
    await dialog.locator("#newBillRate").fill("50");
    await dialog.locator("#newPayRate").fill("60");
    await expect(
      dialog.getByText("Pay is above bill, so the margin would be negative."),
    ).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/extend.png` });
  });
});
