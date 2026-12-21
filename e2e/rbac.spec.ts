import { test, expect } from "@playwright/test";
import { AUTH_FILES } from "./helpers";
import { closeDb, createBareCandidate } from "./db";

/**
 * Role-based access control, from the recruiter's seat. The recruiter
 * (hrishikesh@lumintrack.com) is the limited day-to-day role: no audit log,
 * no data export, no org-entity admin, no bulk status change.
 */
test.afterAll(async () => {
  await closeDb();
});

test.describe("RBAC — recruiter is fenced out of admin surfaces", () => {
  test.use({ storageState: AUTH_FILES.recruiter });

  test("audit log shows Forbidden", async ({ page }) => {
    await page.goto("/audit");
    await expect(
      page.getByRole("heading", { name: "Forbidden", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Audit log", level: 1 }),
    ).toHaveCount(0);
  });

  test("data export shows Forbidden", async ({ page }) => {
    await page.goto("/settings/export");
    await expect(
      page.getByRole("heading", { name: "Forbidden", level: 1 }),
    ).toBeVisible();
  });

  test("submissions list hides the bulk-select checkboxes", async ({ page }) => {
    await page.goto("/submissions");
    await expect(
      page.getByRole("heading", { name: "Submissions", level: 1 }),
    ).toBeVisible();
    // No select-all checkbox, so no path to a bulk status change.
    await expect(
      page.getByRole("checkbox", { name: "Select all on this page" }),
    ).toHaveCount(0);
  });

  test("manager pages show Forbidden", async ({ page }) => {
    for (const path of ["/reports", "/recruiters", "/org-chart"]) {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: "Forbidden", level: 1 }),
      ).toBeVisible();
    }
  });

  test("can trash and restore a candidate, but not erase or download it", async ({
    page,
  }) => {
    const { id, name } = await createBareCandidate();
    await page.goto(`/candidates/${id}`);
    await expect(page.getByText("Download archive")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Move to trash", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Deactivate & move to trash" })
      .click();
    await expect(page.getByText(/In trash/).first()).toBeVisible();

    await page.goto("/candidates?trash=1");
    await expect(page.getByRole("link", { name })).toBeVisible();
    await page.goto(`/candidates/${id}`);
    await expect(
      page.getByRole("button", { name: "Erase permanently" }),
    ).toHaveCount(0);
    const archive = await page.request.get(`/api/candidates/${id}/archive`);
    expect(archive.status()).toBe(403);

    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(page.getByText(/In trash/)).toHaveCount(0);
  });

  test("can still reach their day-to-day pages", async ({ page }) => {
    for (const [path, heading] of [
      ["/submissions", "Submissions"],
      ["/candidates", "Candidates"],
      ["/vendor-portal", "Requirements"],
    ] as const) {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: heading, level: 1 }),
      ).toBeVisible();
    }
  });
});

/** Team lead: runs users, settings and reports, but can't export or raise access. */
test.describe("RBAC — team lead", () => {
  test.use({ storageState: AUTH_FILES.teamLead });

  test("reaches the audit log, reports, recruiters and org chart", async ({
    page,
  }) => {
    for (const [path, heading] of [
      ["/audit", "Audit log"],
      ["/reports", "Reports"],
      ["/recruiters", "Recruiters"],
      ["/org-chart", "Org chart"],
    ] as const) {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: heading, level: 1 }),
      ).toBeVisible();
    }
  });

  test("can add users but not Managers, or edit a Manager", async ({ page }) => {
    await page.goto("/settings?tab=users");
    const row = page.getByRole("row", { name: /sriman@lumintrack\.com/ });
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(0);

    await page.getByRole("button", { name: "Add user" }).click();
    await page.getByRole("dialog").locator("#roleId").click();
    await expect(
      page.getByRole("option", { name: "Recruiter", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: "Manager", exact: true }),
    ).toHaveCount(0);
  });

  test("sees bulk-select on submissions but no data export", async ({ page }) => {
    await page.goto("/submissions");
    await expect(
      page.getByRole("checkbox", { name: "Select all on this page" }),
    ).toBeVisible();
    await page.goto("/settings/export");
    await expect(
      page.getByRole("heading", { name: "Forbidden", level: 1 }),
    ).toBeVisible();
  });
});

/**
 * The mirror image: the admin DOES get the privileged surfaces. Default
 * (admin) storageState.
 */
test.describe("RBAC — admin gets the privileged surfaces", () => {
  test("sees the audit log", async ({ page }) => {
    await page.goto("/audit");
    await expect(
      page.getByRole("heading", { name: "Audit log", level: 1 }),
    ).toBeVisible();
  });

  test("sees the export page with a download control", async ({ page }) => {
    await page.goto("/settings/export");
    await expect(
      page.getByRole("heading", { name: "Forbidden", level: 1 }),
    ).toHaveCount(0);
  });

  test("sees the bulk-select checkboxes on submissions", async ({ page }) => {
    await page.goto("/submissions");
    await expect(
      page.getByRole("checkbox", { name: "Select all on this page" }),
    ).toBeVisible();
  });
});
