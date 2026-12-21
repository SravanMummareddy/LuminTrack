import { describe, it, expect } from "vitest";
import {
  isSensitiveCategory,
  canViewSensitiveDocs,
  canManageSensitiveDocs,
  canViewBenchCredentials,
  canManageRequirements,
  canEditJobRatesAndAssignment,
  hasFullAccess,
  isManagerTier,
  canManageOrgEntities,
  canManageUsers,
  canQuickAddOrgEntities,
  canTrashRecords,
  canSubmitForOthers,
  canViewFinancials,
  canReattributeSubmission,
  canExportData,
  canGrantManagerRole,
  canManageRoles,
} from "@/lib/permissions";
import { DocumentCategory, UserRole } from "@/generated/prisma/enums";

const MANAGER = { role: UserRole.MANAGER };
const TEAM_LEAD = { role: UserRole.TEAM_LEAD };
const RECRUITER = { role: UserRole.RECRUITER };

describe("permissions — sensitive document categories", () => {
  it("classifies Identity and Work Auth as sensitive", () => {
    expect(isSensitiveCategory("IDENTITY")).toBe(true);
    expect(isSensitiveCategory("WORK_AUTH")).toBe(true);
  });

  it("classifies Education, Employment, Other as NOT sensitive", () => {
    expect(isSensitiveCategory("EDUCATION")).toBe(false);
    expect(isSensitiveCategory("EMPLOYMENT")).toBe(false);
    expect(isSensitiveCategory("OTHER")).toBe(false);
  });

  // Meta-test: every DocumentCategory must be classifiable without throwing, so a
  // future category addition forces a conscious sensitive/not-sensitive decision.
  it("classifies every DocumentCategory deterministically", () => {
    for (const cat of Object.values(DocumentCategory)) {
      expect(typeof isSensitiveCategory(cat)).toBe("boolean");
    }
  });
});

describe("permissions — gates default to deny", () => {
  // The credential-wipe bug taught us: the boundary must live in the gate, and a
  // null/undefined/role-less viewer must NEVER pass. These assertions lock that in.
  const gates = {
    canViewSensitiveDocs,
    canManageSensitiveDocs,
    canManageRequirements,
    canEditJobRatesAndAssignment,
    hasFullAccess,
  };

  for (const [name, gate] of Object.entries(gates)) {
    describe(name, () => {
      it("allows managers", () => {
        expect(gate(MANAGER)).toBe(true);
      });
      it("allows team leads", () => {
        expect(gate(TEAM_LEAD)).toBe(true);
      });
      it("allows or denies recruiters per the owner grants", () => {
        // Recruiters now hold requirement:manage (VPRs) and both sensitive-doc
        // keys (attach/see identity + work-auth for their own candidates — owner
        // decision 2026-07-13), plus job rates (2026-12-21). Full access is denied.
        const recruiterAllowed = new Set([
          "canManageRequirements",
          "canViewSensitiveDocs",
          "canManageSensitiveDocs",
          "canEditJobRatesAndAssignment",
        ]);
        expect(gate(RECRUITER)).toBe(recruiterAllowed.has(name));
      });
      it("denies null / undefined / role-less viewers", () => {
        expect(gate(null)).toBe(false);
        expect(gate(undefined)).toBe(false);
        expect(gate({})).toBe(false);
      });
    });
  }

  // Bench credentials are the exception: ANY signed-in user (incl. recruiters)
  // may view/edit them so they can reach out to and market consultants (owner
  // decision 2026-07-08). Still denies null/undefined/role-less viewers.
  describe("canViewBenchCredentials", () => {
    it("allows managers, team leads, AND recruiters", () => {
      expect(canViewBenchCredentials(MANAGER)).toBe(true);
      expect(canViewBenchCredentials(TEAM_LEAD)).toBe(true);
      expect(canViewBenchCredentials(RECRUITER)).toBe(true);
    });
    it("denies null / undefined / role-less viewers", () => {
      expect(canViewBenchCredentials(null)).toBe(false);
      expect(canViewBenchCredentials(undefined)).toBe(false);
      expect(canViewBenchCredentials({})).toBe(false);
    });
  });
});

// Owner decision 2026-12-21: who holds what beyond the shared day-to-day work.
describe("permissions — role matrix", () => {
  const matrix = [
    // gate, manager, team lead, recruiter
    ["canTrashRecords", canTrashRecords, true, true, true],
    ["canSubmitForOthers", canSubmitForOthers, true, true, true],
    ["canViewFinancials", canViewFinancials, true, true, true],
    ["hasFullAccess (erase, bulk)", hasFullAccess, true, true, false],
    ["canReattributeSubmission", canReattributeSubmission, true, true, false],
    ["isManagerTier", isManagerTier, true, true, false],
    ["canManageOrgEntities", canManageOrgEntities, true, true, false],
    ["canManageUsers", canManageUsers, true, true, false],
    ["canExportData", canExportData, true, false, false],
    ["canGrantManagerRole", canGrantManagerRole, true, false, false],
    ["canManageRoles", canManageRoles, true, false, false],
  ] as const;
  for (const [name, gate, manager, lead, recruiter] of matrix) {
    it(name, () => {
      expect(gate(MANAGER)).toBe(manager);
      expect(gate(TEAM_LEAD)).toBe(lead);
      expect(gate(RECRUITER)).toBe(recruiter);
      expect(gate(null)).toBe(false);
      expect(gate(undefined)).toBe(false);
      expect(gate({})).toBe(false);
    });
  }
});

// Quick-add is the escape hatch: recruiters/TL can CREATE a client/vendor inline
// while working, even though curation is manager-only.
describe("canQuickAddOrgEntities", () => {
  it("allows managers, team leads, AND recruiters", () => {
    expect(canQuickAddOrgEntities(MANAGER)).toBe(true);
    expect(canQuickAddOrgEntities(TEAM_LEAD)).toBe(true);
    expect(canQuickAddOrgEntities(RECRUITER)).toBe(true);
  });
  it("denies null / undefined / role-less viewers", () => {
    expect(canQuickAddOrgEntities(null)).toBe(false);
    expect(canQuickAddOrgEntities(undefined)).toBe(false);
    expect(canQuickAddOrgEntities({})).toBe(false);
  });
});
