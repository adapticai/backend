-- Validates the NOT VALID foreign key of 20261130110000 alone: VALIDATE takes
-- SHARE UPDATE EXCLUSIVE, which blocks no read or write of `investor_transactions` (D-W4-10).
ALTER TABLE "investor_transactions" VALIDATE CONSTRAINT "investor_transactions_shareClassId_fkey";
