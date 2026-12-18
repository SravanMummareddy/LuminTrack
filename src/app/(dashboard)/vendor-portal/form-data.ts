import {
  listClients,
  listVendors,
  listSisterCompanies,
  listReferrers,
  listUsers,
  listTeamLeadOptions,
} from "@/server/queries/org";
import { listLookupValues } from "@/server/queries/lookups";
import { listRoleOptions } from "@/server/queries/roles";
import { teamLeadByRecruiter } from "@/server/team-lead";
import { getCurrentUser } from "@/lib/session";
import {
  canQuickAddOrgEntities,
  canEditJobRatesAndAssignment,
  canManageUsers,
  canGrantManagerRole,
} from "@/lib/permissions";

/** Everything the merged Requirement form (job + terms) needs — new + edit. */
export async function loadRequirementFormData() {
  const user = await getCurrentUser();
  const canAddUser = canManageUsers(user ?? undefined);
  const [
    clients,
    vendors,
    sources,
    referrers,
    jobBoards,
    users,
    teamLeads,
    roles,
    recruiterLead,
  ] = await Promise.all([
    listClients(),
    listVendors(),
    listSisterCompanies(),
    listReferrers(),
    listLookupValues("JOB_BOARD"),
    listUsers(),
    listTeamLeadOptions(),
    canAddUser ? listRoleOptions() : Promise.resolve([]),
    teamLeadByRecruiter(),
  ]);
  return {
    user,
    job: {
      clients,
      vendors,
      sources,
      referrers,
      jobBoards,
      todayIso: new Date().toISOString().slice(0, 10),
      canQuickAdd: canQuickAddOrgEntities(user),
      canManageRatesAndAssignment: canEditJobRatesAndAssignment(user),
    },
    terms: {
      recruiters: users.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        isActive: r.isActive,
      })),
      teamLeads,
      roles,
      canAddUser,
      canGrantManager: canGrantManagerRole(user ?? undefined),
      recruiterLead,
    },
  };
}
