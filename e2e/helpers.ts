import { expect, type Page } from "@playwright/test";

/** Seeded logins (from `prisma/seed-demo.ts`). All users share one password. */
export const CREDENTIALS = {
  admin: { email: "sriman@lumintrack.com", name: "Sriman Udugula" },
  // E2E_RECRUITER_EMAIL: point at another seeded-password recruiter when the
  // default one's password was changed on that DB.
  recruiter: {
    email: process.env.E2E_RECRUITER_EMAIL ?? "hrishikesh@lumintrack.com",
    name: "Hrishikesh Batta",
  },
  teamLead: { email: "vikram@lumintrack.com", name: "Vikram Reddy" },
  password: "LuminTrack2026!",
};

/** Storage-state files written by global-setup and reused by the specs. */
export const AUTH_FILES = {
  admin: "e2e/.auth/admin.json",
  recruiter: "e2e/.auth/recruiter.json",
  teamLead: "e2e/.auth/team-lead.json",
} as const;

/** An explicitly anonymous storage state for tests of the auth gate. */
export const ANON_STATE = { cookies: [], origins: [] };

/**
 * Log in through the real form and land on the dashboard. Used by global-setup
 * to mint the reusable sessions, and available to any spec that wants a fresh
 * login (e.g. the login/logout flow tests).
 */
export async function login(
  page: Page,
  email: string,
  password: string = CREDENTIALS.password,
): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  // loginAction redirects to "/" on success; wait for the dashboard heading.
  await page.waitForURL("**/");
  // Managers see "Dashboard"; team leads "My Team"; recruiters "My Work".
  await expect(
    page.getByRole("heading", {
      name: /^(Dashboard|My Team|My Work)$/,
      level: 1,
    }),
  ).toBeVisible();
}

/** Unique suffix for records a spec creates, so reruns never collide. */
export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** Marking someone Joined on an open requirement asks whether to mark it Filled.
 *  Tests that aren't about that answer "Keep it open" whenever it shows up. */
export async function keepRequirementOpen(
  page: import("@playwright/test").Page,
) {
  const ask = page.getByRole("dialog", { name: /Close the requirement\?/ });
  await page.addLocatorHandler(ask, () =>
    ask.getByRole("button", { name: "Keep it open" }).click(),
  );
}
