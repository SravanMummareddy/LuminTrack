-- PF-4: a VPR carries separate W2 and C2C pay rates. payRate becomes the W2
-- pay; payRateC2c is new. Existing C2C requirements move their pay rate over.
ALTER TABLE "VendorRequirement" ADD COLUMN "payRateC2c" DECIMAL(12,2);

UPDATE "VendorRequirement"
SET "payRateC2c" = "payRate", "payRate" = NULL
WHERE "engagement" = 'C2C';
