-- Refresh the two system-role descriptions to match the 2026-12-21 role access
-- change (src/lib/permission-catalog.ts SYSTEM_ROLES). Only rows still holding
-- the old seeded text are touched, so a description someone edited by hand stays.
UPDATE "Role"
SET "description" = 'Runs the team — users, settings, and reports. Can''t export data or change roles.'
WHERE "isSystem" AND "systemRole" = 'TEAM_LEAD'
  AND "description" = 'Operational surface plus VPR, sensitive docs, and rates — no analytics.';

UPDATE "Role"
SET "description" = 'Day-to-day recruiting — requirements, candidates, and submissions.'
WHERE "isSystem" AND "systemRole" = 'RECRUITER'
  AND "description" = 'The operational surface — their own pipeline.';
