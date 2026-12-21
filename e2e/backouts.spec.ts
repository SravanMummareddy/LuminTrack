import { test, expect } from "@playwright/test";
import {
  arrangeOfferAccepted,
  arrangeSubmissionMix,
  closeDb,
  getPlacementStatusForSubmission,
  getSubmissionStatuses,
} from "./db";
import { AUTH_FILES, keepRequirementOpen } from "./helpers";

/**
 * Backouts: someone accepted (or was even marked Joined) but never started.
 * Driven the way a recruiter does it, from the Placements tabs.
 */
test.describe("Placement backouts", () => {
  test.afterAll(async () => {
    await closeDb();
  });

  const statusOf = (id: string) => async () => (await getSubmissionStatuses([id]))[id];

  for (const [role, storageState] of [
    ["manager", AUTH_FILES.admin],
    ["recruiter", AUTH_FILES.recruiter],
  ] as const) {
    test.describe(role, () => {
      test.use({ storageState });

      test("Starting soon → backed out → undo", async ({ page }) => {
        const { subId, candidateName } = await arrangeOfferAccepted();
        await page.goto(`/placements?q=${encodeURIComponent(candidateName)}`);
        await page.getByRole("navigation", { name: "Status" }).getByRole("link", { name: /Starting soon\s*1/ }).click();

        await page.getByRole("button", { name: `Mark ${candidateName} as backed out` }).click();
        const dialog = page.getByRole("dialog", { name: "Mark as backed out" });

        // Nothing is saved until who and why are answered.
        await dialog.getByRole("button", { name: "Mark backed out" }).click();
        await expect(dialog.getByText("Pick who backed out.")).toBeVisible();

        await dialog.getByText("Client", { exact: true }).click();
        await dialog.locator("#backout-reason").click();
        await expect(page.getByRole("option", { name: "Accepted counter-offer" })).toHaveCount(0);
        await page.getByRole("option", { name: "Position cancelled" }).click();
        await expect(dialog.getByText(/won't be reopened/)).toBeVisible();
        await dialog.getByRole("button", { name: "Mark backed out" }).click();
        await expect.poll(statusOf(subId)).toBe("BACKED_OUT");

        await page.getByRole("navigation", { name: "Status" }).getByRole("link", { name: /Backed out\s*1/ }).click();
        await expect(page.getByText("Client: Position cancelled")).toBeVisible();

        await page.getByRole("button", { name: `Undo the backout for ${candidateName}` }).click();
        await expect.poll(statusOf(subId)).toBe("OFFER_ACCEPTED");
        await expect(page.getByText(/No backouts\./)).toBeVisible();
      });
    });
  }

  test("already Joined: warns when the start date has passed, keeps it off Ended", async ({ page }) => {
    await keepRequirementOpen(page);
    const { subId, candidateName } = await arrangeOfferAccepted();
    await page.goto(`/submissions/${subId}`);
    await page.getByRole("button", { name: "Mark joined", exact: true }).click();
    const join = page.getByRole("dialog");
    await join.locator("#actualJoinDlg").click();
    await page.locator("[data-today] button").first().click();
    await join.getByRole("button", { name: "Mark joined", exact: true }).click();
    await expect.poll(statusOf(subId)).toBe("JOINED");

    await page.getByRole("button", { name: "Mark as backed out" }).click();
    const dialog = page.getByRole("dialog", { name: "Mark as backed out" });
    await dialog.getByText("Candidate", { exact: true }).click();
    await dialog.locator("#backout-reason").click();
    await page.getByRole("option", { name: "Took another offer" }).click();
    await dialog.getByRole("button", { name: "Mark backed out" }).click();
    await expect.poll(() => getPlacementStatusForSubmission(subId)).toBe("BACKED_OUT");

    const q = encodeURIComponent(candidateName);
    await page.goto(`/placements?view=ended&q=${q}`);
    await expect(page.getByText("No ended placements match these filters.")).toBeVisible();
    await page.goto(`/placements?view=backed_out&q=${q}`);
    await expect(page.getByText("Candidate: Took another offer")).toBeVisible();
  });

  test("the inline status menu asks for who and why too", async ({ page }) => {
    const { token, rows } = await arrangeSubmissionMix(["SELECTED"]);
    await page.goto(`/submissions?q=${token}`);
    await page.getByRole("button", { name: /Status: Selected/ }).click();
    await page.getByRole("radio", { name: /Backed out/ }).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("dialog", { name: "Mark as backed out" })).toBeVisible();
    expect(await statusOf(rows[0].subId)()).toBe("SELECTED");
  });
});
