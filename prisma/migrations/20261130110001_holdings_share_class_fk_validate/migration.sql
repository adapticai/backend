-- Validates the NOT VALID foreign key of 20261130110000 alone: VALIDATE takes
-- SHARE UPDATE EXCLUSIVE, which blocks no read or write of `holdings` (D-W4-10).
ALTER TABLE "holdings" VALIDATE CONSTRAINT "holdings_shareClassId_fkey";
