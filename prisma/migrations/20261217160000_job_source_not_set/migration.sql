-- Phase 1 (requirement merge): source is optional; a blank source is NOT_SET so
-- it doesn't inflate "Other" in source analytics. DB default stays OTHER (an enum
-- value can't be used in the transaction that adds it); the app sets NOT_SET.
ALTER TYPE "JobSourceType" ADD VALUE IF NOT EXISTS 'NOT_SET';
