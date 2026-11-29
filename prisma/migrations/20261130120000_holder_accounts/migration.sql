-- Holder accounts (AG-11, the MO-shared investor register): an entity's
-- account on a fund's register, per share class, and the account a holding
-- or a transaction is booked to.
--
-- Additive only: one new enum, one new table, and two nullable columns
-- (`holdings.holderAccountId`, `investor_transactions.holderAccountId`), each a
-- metadata-only change. Every existing row reads as before with the new
-- column null; no account is guessed for a record that predates accounts.
--
-- Migration safety (D-W4-10): the two foreign keys on `holdings` and
-- `investor_transactions` are added NOT VALID; each validation and each
-- index (CONCURRENTLY) is a one-statement migration of its own
-- (20261130120001..04).

-- CreateEnum
CREATE TYPE "HolderAccountStatus" AS ENUM ('PENDING', 'OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "holdings" ADD COLUMN     "holderAccountId" UUID;

-- AlterTable
ALTER TABLE "investor_transactions" ADD COLUMN     "holderAccountId" UUID;

-- CreateTable
CREATE TABLE "holder_accounts" (
    "id" UUID NOT NULL,
    "investorId" UUID NOT NULL,
    "fundId" UUID NOT NULL,
    "shareClassId" UUID,
    "registryRef" TEXT,
    "status" "HolderAccountStatus" NOT NULL DEFAULT 'PENDING',
    "openedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "holder_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "holder_accounts_fundId_idx" ON "holder_accounts"("fundId");

-- CreateIndex
CREATE INDEX "holder_accounts_shareClassId_idx" ON "holder_accounts"("shareClassId");

-- CreateIndex
CREATE UNIQUE INDEX "holder_accounts_investorId_fundId_shareClassId_key" ON "holder_accounts"("investorId", "fundId", "shareClassId");

-- AddForeignKey
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_holderAccountId_fkey" FOREIGN KEY ("holderAccountId") REFERENCES "holder_accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey
ALTER TABLE "investor_transactions" ADD CONSTRAINT "investor_transactions_holderAccountId_fkey" FOREIGN KEY ("holderAccountId") REFERENCES "holder_accounts"("id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey
ALTER TABLE "holder_accounts" ADD CONSTRAINT "holder_accounts_investorId_fkey" FOREIGN KEY ("investorId") REFERENCES "investors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holder_accounts" ADD CONSTRAINT "holder_accounts_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holder_accounts" ADD CONSTRAINT "holder_accounts_shareClassId_fundId_fkey" FOREIGN KEY ("shareClassId", "fundId") REFERENCES "share_classes"("id", "fundId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- One account per holder, fund and class; the three-column unique treats two
-- NULL classes as distinct, so a fund with no classes carries its own.
CREATE UNIQUE INDEX "holder_accounts_classless_key" ON "holder_accounts"("investorId", "fundId") WHERE "shareClassId" IS NULL;

-- An open account says when it opened, a closed one when it closed, and it
-- never closes before it opens.
ALTER TABLE "holder_accounts" ADD CONSTRAINT "holder_accounts_lifecycle_check" CHECK (
  ("status" <> 'OPEN' OR "openedAt" IS NOT NULL)
  AND ("status" = 'CLOSED') = ("closedAt" IS NOT NULL)
  AND ("closedAt" IS NULL OR "openedAt" IS NULL OR "closedAt" >= "openedAt"));
