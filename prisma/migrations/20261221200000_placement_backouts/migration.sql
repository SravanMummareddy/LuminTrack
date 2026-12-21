-- Backouts: a deal that fell through before the person started. The who / why /
-- when live on the Submission (a backout can happen before any placement exists).
-- Additive only: existing BACKED_OUT rows keep NULLs ("not recorded").
ALTER TYPE "PlacementStatus" ADD VALUE IF NOT EXISTS 'BACKED_OUT';

CREATE TYPE "BackoutParty" AS ENUM ('CANDIDATE', 'CLIENT', 'VENDOR');
CREATE TYPE "BackoutReason" AS ENUM (
  'ANOTHER_OFFER', 'COUNTER_OFFER', 'PERSONAL',
  'POSITION_CANCELLED', 'BUDGET_CUT', 'CHOSE_SOMEONE_ELSE', 'BACKGROUND_CHECK',
  'LOST_REQUIREMENT', 'PAPERWORK',
  'RATE', 'OTHER'
);

ALTER TABLE "Submission"
  ADD COLUMN "backedOutBy" "BackoutParty",
  ADD COLUMN "backoutReason" "BackoutReason",
  ADD COLUMN "backoutNote" TEXT,
  ADD COLUMN "backedOutAt" TIMESTAMP(3),
  ADD COLUMN "backedOutFrom" "SubmissionStatus";
