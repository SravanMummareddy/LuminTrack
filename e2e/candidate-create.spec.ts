import { test, expect } from "@playwright/test";
import { uniqueSuffix } from "./helpers";
import { hasBenchEntry, closeDb } from "./db";

/**
 * A real browser-driven create: fill the new-candidate form, submit, and prove
 * the record persisted — it redirects to the detail page and shows up in the
 * filtered list. This exercises the full stack: form → server action → DB →
 * revalidate → redirect → re-render.
 */
test.describe("candidate create (admin)", () => {
  test.afterAll(closeDb);
  test("creating a candidate persists and appears in the list", async ({
    page,
  }) => {
    const last = `Candidate ${uniqueSuffix()}`;
    const name = `E2E ${last}`;

    await page.goto("/candidates/new");
    await expect(
      page.getByRole("heading", { name: "Add candidate", level: 1 }),
    ).toBeVisible();

    // The form splits the name; the record's full name is "First Last".
    await page.getByLabel("First name").fill("E2E");
    await page.getByLabel("Last name").fill(last);
    // The schema requires at least an email OR a phone.
    await page.getByLabel("Email").fill(`e2e-${Date.now()}@example.com`);
    // Also required now: phone, location, work auth, technology, IT/Non-IT.
    // Unique per run — the form warns on a duplicate email/phone.
    await page.locator("#phone").fill(`+1 555-${String(Date.now()).slice(-7)}`);
    await page.locator("#currentLocation").fill("Austin, TX");
    await page.locator("#workAuthorization").fill("H1B");
    await page.locator("#technology").fill("Java");
    await page.locator("#totalExperienceYears").fill("5");
    await page.locator("#discipline").click();
    await page.getByRole("option", { name: "IT", exact: true }).click();
    await page.getByPlaceholder("Search sources…").click();
    await page.getByRole("option").first().click();
    await page.getByRole("button", { name: "Create candidate" }).click();

    // Redirected to the new candidate's detail page (cuid id), which shows the name.
    await expect(page).toHaveURL(/\/candidates\/[a-z0-9]{16,}$/);
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();

    // PF-6: a new (Available) candidate is NOT put on the bench automatically.
    const id = page.url().split("/").pop()!;
    expect(await hasBenchEntry(id)).toBe(false);

    // And it's findable in the list via the server-side name filter.
    await page.goto(`/candidates?q=${encodeURIComponent(name)}`);
    await expect(page.getByRole("link", { name }).first()).toBeVisible();
  });

  test("the form validates a required name", async ({ page }) => {
    await page.goto("/candidates/new");
    // Submit empty — the native `required` on First/Last name blocks the post, so we
    // stay on /new (no redirect to a detail page).
    await page.getByRole("button", { name: "Create candidate" }).click();
    await expect(page).toHaveURL(/\/candidates\/new$/);
  });
});
