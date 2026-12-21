import { test, expect } from "@playwright/test";
import { closeDb, createBareCandidate } from "./db";
import { AUTH_FILES } from "./helpers";

/** Candidate edge cases found in the 2026-12-21 section audit. */
test.describe("Candidate edge cases", () => {
  test.use({ storageState: AUTH_FILES.recruiter });
  test.afterAll(async () => {
    await closeDb();
  });

  test("editing: nobody's change is lost, and duplicates link to the person", async ({ page, browser }) => {
    test.setTimeout(90_000);
    const { id } = await createBareCandidate();
    const { id: otherId } = await createBareCandidate();
    const digits = `919${String(Date.now()).slice(-7)}`;
    const pretty = `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    const save = (p: typeof page) => p.getByRole("button", { name: "Save changes" }).click();
    const fill = async (p: typeof page, cid: string, phone: string) => {
      await p.goto(`/candidates/${cid}/edit`);
      await p.locator("#firstName").fill("E2E");
      await p.locator("#lastName").fill(cid.slice(-6));
      await p.locator("#email").fill(`${cid.toLowerCase()}@example.com`);
      await p.locator("#phone").fill(phone);
      await p.locator("#currentLocation").fill("Dallas, TX");
      await p.locator("#workAuthorization").fill("H-1B");
      await p.locator("#totalExperienceYears").fill("5");
      await p.locator("#skills").fill("Java, AWS");
      await p.locator("#technology").fill("Java");
      await p.locator("#referrerId").click();
      await p.getByRole("option", { name: "Hrishikesh Batta" }).click();
      await p.locator("#discipline").click();
      await p.getByRole("option", { name: "IT", exact: true }).click();
    };
    await fill(page, otherId, digits);
    await save(page);
    await page.waitForURL((u) => u.pathname === `/candidates/${otherId}`);

    await fill(page, id, pretty);
    await save(page);
    await expect(page.locator(`form a[href="/candidates/${otherId}"]`)).toBeVisible();
    await page.getByRole("button", { name: "Save anyway" }).click();
    await page.waitForURL((u) => u.pathname === `/candidates/${id}`);

    const other = await (await browser.newContext({ storageState: AUTH_FILES.admin })).newPage();
    await page.goto(`/candidates/${id}/edit`);
    await other.goto(`/candidates/${id}/edit`);
    await other.locator("#currentLocation").fill("Austin, TX");
    await other.locator("#notes").fill("from the manager");
    await save(other);
    await other.getByRole("button", { name: "Save anyway" }).click();
    await other.waitForURL((u) => u.pathname === `/candidates/${id}`);

    // Same field, plus the duplicate prompt: both get answered, then it saves.
    await page.locator("#notes").fill("from the recruiter");
    await save(page);
    await page.getByRole("button", { name: "Save anyway" }).click();
    await expect(page.getByText(/changed this candidate while you were editing/)).toBeVisible();
    await page.getByRole("button", { name: "Save my version" }).click();
    await page.waitForURL((u) => u.pathname === `/candidates/${id}`);
    await expect(page.getByText("from the recruiter")).toBeVisible();
    await expect(page.getByText("Austin, TX")).toBeVisible();
    await other.context().close();

    await page.goto(`/candidates?q=${digits}`);
    await expect(page.getByText("2 candidates")).toBeVisible();
    await page.getByRole("checkbox", { name: "Select all on this page" }).check();
    await expect(page.getByRole("button", { name: "Add tag" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Archive", exact: true })).toHaveCount(0);
  });

  test("Do not contact is visible and off the bench; Deactivate asks first", async ({ page }) => {
    const { id, name } = await createBareCandidate("DO_NOT_CONTACT");
    await page.goto(`/candidates?q=${encodeURIComponent(name)}`);
    await expect(page.locator("tbody").getByText("Do not contact")).toBeVisible();
    await page.goto(`/candidates/${id}`);
    await expect(page.getByText("Not on bench. Marked Do not contact.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add to bench" })).toHaveCount(0);

    await page.getByRole("button", { name: "Deactivate" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Deactivate ${name}?`);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Reactivate" })).toHaveCount(0);
    await page.getByRole("button", { name: "Deactivate" }).click();
    await dialog.getByRole("button", { name: "Deactivate" }).click();
    await expect(page.getByRole("button", { name: "Reactivate" })).toBeVisible();
  });
});
