import { test, expect, type Page } from "@playwright/test";
import { closeDb } from "./db";
import { AUTH_FILES, uniqueSuffix } from "./helpers";

/** Requirement edge cases found in the 2026-12-21 section audit. */
const REQ_URL = /\/vendor-portal\/c[a-z0-9]{10,}$/;

async function pick(page: Page, id: string) {
  await page.locator(id).click();
  const option = page.getByRole("option").filter({ hasNotText: "+ Add" }).first();
  const name = (await option.innerText()).trim();
  await option.click();
  return name;
}

async function create(page: Page, title: string) {
  await page.goto("/vendor-portal/new");
  await page.locator("#title").fill(title);
  const client = await pick(page, "#clientId");
  await pick(page, "#vendorId");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(REQ_URL);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  return { url: page.url(), client };
}

test.describe("Requirement edge cases", () => {
  test.use({ storageState: AUTH_FILES.recruiter });
  test.afterAll(async () => {
    await closeDb();
  });

  test("two people: a stale edit can't reopen it or wipe a change", async ({ page, browser }) => {
    const title = `E2E Edges ${uniqueSuffix()}`;
    const { url } = await create(page, title);
    await page.goto(`${url}/edit`);
    await page.locator("#skills").fill("React");

    const other = await (await browser.newContext({ storageState: AUTH_FILES.admin })).newPage();
    await other.goto(`${url}/edit`);
    await other.locator("#billRate").fill("90");
    await other.getByRole("button", { name: "Save changes" }).click();
    await other.waitForURL(REQ_URL);
    await other.getByRole("button", { name: "Close", exact: true }).click();
    await other.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(other.getByRole("button", { name: "Reopen" })).toBeVisible();

    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForURL(REQ_URL);
    await expect(page.getByText("$90/hr")).toBeVisible();
    await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();

    // Same field on both sides: this user decides.
    await page.goto(`${url}/edit`);
    await other.goto(`${url}/edit`);
    await other.locator("#billRate").fill("91");
    await other.getByRole("button", { name: "Save changes" }).click();
    await other.waitForURL(REQ_URL);
    await page.locator("#billRate").fill("95");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText(/changed this requirement while you were editing/)).toBeVisible();
    await expect(page.locator("#billRate")).toHaveValue("95");
    await expect(page.getByRole("button", { name: "Save my version" })).toBeInViewport();
    await page.getByRole("button", { name: "Save my version" }).click();
    await page.waitForURL(REQ_URL);
    await expect(page.getByText("$95/hr")).toBeVisible();
    await other.context().close();
  });

  test("Mark filled asks for the start date; search finds ID and client", async ({ page }) => {
    const title = `E2E Fill ${uniqueSuffix()}`;
    const { client } = await create(page, title);
    const ref = (await page.getByText(/^VPR-\d+$/).first().innerText()).trim();

    for (const q of [ref, ref.replace("VPR-", ""), `${client}`]) {
      await page.goto(`/vendor-portal?q=${encodeURIComponent(q)}`);
      await expect(page.getByRole("link", { name: title })).toBeVisible();
    }
    await page.goto("/vendor-portal?q=VPR-99999999999");
    await expect(page.getByText(/No vendor requirements match/)).toBeVisible();

    await page.goto(`/vendor-portal?q=${ref}`);
    await page.getByRole("link", { name: title }).click();
    await page.waitForURL(REQ_URL);
    await page.getByRole("button", { name: "Mark filled" }).click();
    const dialog = page.getByRole("dialog", { name: "Mark filled?" });
    await dialog.getByRole("button", { name: "Mark filled" }).click();
    await expect(dialog.getByText("Pick the start date.")).toBeVisible();
    await dialog.locator("#fill-start").click();
    await page.locator("[data-today] button").first().click();
    await dialog.getByRole("button", { name: "Mark filled" }).click();
    await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  });
});
