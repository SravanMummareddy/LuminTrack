import { describe, it, expect } from "vitest";
import { can } from "@/lib/permissions";
import {
  PERMISSION_KEYS,
  SYSTEM_ROLE_GRANTS,
  permissionsForRole,
  deriveEnumTier,
} from "@/lib/permission-catalog";

// Locks the catalog ↔ system-role-template mapping so seeded roles reproduce
// today's grants exactly, and the can() bridge (hydrated set vs enum fallback).
describe("permission catalog + templates", () => {
  it("Manager grants every permission in the catalog", () => {
    expect(new Set(SYSTEM_ROLE_GRANTS.MANAGER)).toEqual(new Set(PERMISSION_KEYS));
  });

  it("Recruiter grants day-to-day work + oversight, minus bulk/erase and re-attribution", () => {
    expect(SYSTEM_ROLE_GRANTS.RECRUITER.sort()).toEqual(
      [
        "bench:view_credentials",
        "orgentity:quickadd",
        "requirement:manage",
        "document:view_sensitive",
        "document:manage_sensitive",
        "record:trash",
        "job:edit_rates",
        "submission:submit_for_others",
        "financials:view",
      ].sort(),
    );
  });

  it("Team Lead holds everything except export, granting Manager, and editing roles", () => {
    const managerOnly = ["data:export", "user:grant_manager", "role:manage"];
    expect(new Set(SYSTEM_ROLE_GRANTS.TEAM_LEAD)).toEqual(
      new Set(PERMISSION_KEYS.filter((k) => !managerOnly.includes(k))),
    );
  });
});

describe("can() bridge", () => {
  it("reads a hydrated permission set when present", () => {
    const viewer = { role: "RECRUITER" as const, permissions: new Set(["role:manage"]) };
    // The hydrated set wins over the enum fallback.
    expect(can(viewer, "role:manage")).toBe(true);
    expect(can(viewer, "tier:full")).toBe(false);
  });

  it("falls back to the enum template when no permission set is hydrated", () => {
    expect(can({ role: "MANAGER" }, "tier:manager")).toBe(true);
    expect(can({ role: "TEAM_LEAD" }, "tier:full")).toBe(true);
    expect(can({ role: "TEAM_LEAD" }, "tier:manager")).toBe(true);
    expect(can({ role: "TEAM_LEAD" }, "role:manage")).toBe(false);
    expect(can({ role: "RECRUITER" }, "tier:full")).toBe(false);
  });

  it("accepts a permission array as well as a Set", () => {
    expect(can({ permissions: ["financials:view"] }, "financials:view")).toBe(true);
  });

  it("denies null / empty viewers", () => {
    expect(can(null, "tier:full")).toBe(false);
    expect(can({}, "tier:full")).toBe(false);
  });

  it("permissionsForRole matches the template exactly", () => {
    expect(permissionsForRole("TEAM_LEAD")).toEqual(
      new Set(SYSTEM_ROLE_GRANTS.TEAM_LEAD),
    );
    expect(permissionsForRole(null).size).toBe(0);
  });
});

describe("deriveEnumTier — legacy enum from a role's permissions", () => {
  it("maps the three system-role templates back to their enum", () => {
    expect(deriveEnumTier(SYSTEM_ROLE_GRANTS.MANAGER)).toBe("MANAGER");
    expect(deriveEnumTier(SYSTEM_ROLE_GRANTS.TEAM_LEAD)).toBe("TEAM_LEAD");
    expect(deriveEnumTier(SYSTEM_ROLE_GRANTS.RECRUITER)).toBe("RECRUITER");
  });

  it("classifies a custom role by its highest power", () => {
    // Anything that can hand out access is manager-level (governance keys off it).
    expect(deriveEnumTier(["user:grant_manager"])).toBe("MANAGER");
    expect(deriveEnumTier(["role:manage"])).toBe("MANAGER");
    // Seeing analytics alone must not drop someone from the rankings.
    expect(deriveEnumTier(["tier:manager", "job:edit_rates"])).toBe("TEAM_LEAD");
    expect(deriveEnumTier(["tier:full", "requirement:manage"])).toBe("TEAM_LEAD");
    expect(deriveEnumTier(["orgentity:quickadd"])).toBe("RECRUITER");
    expect(deriveEnumTier([])).toBe("RECRUITER");
  });
});
