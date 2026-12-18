-- PF-3: a vendor requirement can accept either engagement ("Both (W2 + C2C)").
-- Additive enum value; existing rows are untouched.
ALTER TYPE "BenchEngagement" ADD VALUE IF NOT EXISTS 'BOTH';
