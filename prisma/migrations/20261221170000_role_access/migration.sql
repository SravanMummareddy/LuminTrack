-- Role access change (owner decision 2026-12-21): split `tier:full` into finer
-- permissions and widen what the Recruiter and Team Lead system roles hold.
-- Data only. Insert-only and idempotent: no existing grant is removed.
-- The template lives in src/lib/permission-catalog.ts; keep the two in step.

INSERT INTO "Permission" ("key", "label", "category") VALUES
  ('record:trash', 'Trash & restore', 'jobs'),
  ('submission:submit_for_others', 'Submit for someone else', 'submissions'),
  ('data:export', 'Export all data', 'administration')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("organizationId", "roleId", "permissionKey")
SELECT r."organizationId", r."id", g.key
FROM "Role" r
JOIN (VALUES
  ('RECRUITER', 'record:trash'),
  ('RECRUITER', 'job:edit_rates'),
  ('RECRUITER', 'submission:submit_for_others'),
  ('RECRUITER', 'financials:view'),
  ('TEAM_LEAD', 'record:trash'),
  ('TEAM_LEAD', 'submission:submit_for_others'),
  ('TEAM_LEAD', 'tier:manager'),
  ('TEAM_LEAD', 'orgentity:manage'),
  ('TEAM_LEAD', 'user:manage'),
  ('MANAGER', 'record:trash'),
  ('MANAGER', 'submission:submit_for_others'),
  ('MANAGER', 'data:export')
) AS g(role, key) ON r."systemRole"::text = g.role
-- A key can be missing on a fresh database, where seedRbac adds it later.
JOIN "Permission" p ON p."key" = g.key
ON CONFLICT ("roleId", "permissionKey") DO NOTHING;
