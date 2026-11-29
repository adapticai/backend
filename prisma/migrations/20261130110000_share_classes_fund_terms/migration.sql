-- Share classes and typed, versioned fund terms (AG-12, AG-19, GAP-MO-FND-05),
-- a fund's stage, and the share class of a holding and of a transaction.
--
-- Additive only: three new enums, two new tables, and three nullable columns
-- (`funds.stage`, `holdings.shareClassId`, `investor_transactions.shareClassId`),
-- each a metadata-only change that rewrites no row. Every existing row reads
-- as before with the new column null: a stage or class that was never
-- recorded is not guessed, and `funds.terms` (untyped JSON) is left as it is.
--
-- Migration safety (D-W4-10): the two foreign keys on `holdings` and
-- `investor_transactions` are added NOT VALID, so adding them scans neither
-- table under a write-blocking lock. They are validated, and their indexes
-- built CONCURRENTLY, each in a migration directory of its own (Prisma runs a
-- one-statement file outside a transaction block; 20261130110001..04).

-- CreateEnum
CREATE TYPE "FundStage" AS ENUM ('DRAFT', 'IN_APPROVAL', 'PAPER', 'LIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "ShareClassStatus" AS ENUM ('OPEN', 'SOFT_CLOSED', 'CLOSED');

-- CreateEnum
CREATE TYPE "DealingFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL');

-- AlterTable
ALTER TABLE "funds" ADD COLUMN     "stage" "FundStage";

-- AlterTable
ALTER TABLE "holdings" ADD COLUMN     "shareClassId" UUID;

-- AlterTable
ALTER TABLE "investor_transactions" ADD COLUMN     "shareClassId" UUID;

-- CreateTable
CREATE TABLE "share_classes" (
    "id" UUID NOT NULL,
    "fundId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "status" "ShareClassStatus" NOT NULL DEFAULT 'OPEN',
    "nav" DECIMAL(30,10),
    "navDate" TIMESTAMP(3),
    "managementFeeBps" INTEGER,
    "performanceFeeBps" INTEGER,
    "hurdle" DECIMAL(30,10),
    "highWaterMark" DECIMAL(30,10),
    "minInitial" DECIMAL(30,10),
    "tokenAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "share_classes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_terms" (
    "id" UUID NOT NULL,
    "fundId" UUID NOT NULL,
    "shareClassId" UUID,
    "version" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "dealingFrequency" "DealingFrequency" NOT NULL,
    "dealingWeekday" INTEGER,
    "cutOffLocalTime" VARCHAR(5),
    "noticeDays" INTEGER,
    "settlementDays" INTEGER,
    "lockUpMonths" INTEGER,
    "gate" DECIMAL(30,10),
    "minRedemption" DECIMAL(30,10),
    "navTolerancePct" DECIMAL(30,10),
    "signedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fund_terms_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "share_classes_fundId_code_key" ON "share_classes"("fundId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "share_classes_id_fundId_key" ON "share_classes"("id", "fundId");

-- CreateIndex
CREATE INDEX "fund_terms_shareClassId_idx" ON "fund_terms"("shareClassId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_terms_fundId_shareClassId_version_key" ON "fund_terms"("fundId", "shareClassId", "version");

-- AddForeignKey
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_shareClassId_fkey" FOREIGN KEY ("shareClassId") REFERENCES "share_classes"("id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey
ALTER TABLE "investor_transactions" ADD CONSTRAINT "investor_transactions_shareClassId_fkey" FOREIGN KEY ("shareClassId") REFERENCES "share_classes"("id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

-- AddForeignKey
ALTER TABLE "share_classes" ADD CONSTRAINT "share_classes_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_terms" ADD CONSTRAINT "fund_terms_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_terms" ADD CONSTRAINT "fund_terms_shareClassId_fundId_fkey" FOREIGN KEY ("shareClassId", "fundId") REFERENCES "share_classes"("id", "fundId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A class's currency is an ISO 4217 code; its NAV and NAV date are recorded
-- together; fees, hurdle, high-water mark and minimum are never negative.
ALTER TABLE "share_classes" ADD CONSTRAINT "share_classes_values_check" CHECK (
  "currency" ~ '^[A-Z]{3}$'
  AND ("nav" IS NULL) = ("navDate" IS NULL)
  AND ("nav" IS NULL OR "nav" > 0)
  AND ("managementFeeBps" IS NULL OR "managementFeeBps" >= 0)
  AND ("performanceFeeBps" IS NULL OR "performanceFeeBps" >= 0)
  AND ("hurdle" IS NULL OR "hurdle" >= 0)
  AND ("highWaterMark" IS NULL OR "highWaterMark" > 0)
  AND ("minInitial" IS NULL OR "minInitial" >= 0));

-- Versions count from 1; a weekday is ISO (1 = Monday); a cut-off is HH:MM;
-- day and month counts are never negative; a gate is a fraction in (0, 1].
ALTER TABLE "fund_terms" ADD CONSTRAINT "fund_terms_values_check" CHECK (
  "version" >= 1
  AND ("dealingWeekday" IS NULL OR "dealingWeekday" BETWEEN 1 AND 7)
  AND ("cutOffLocalTime" IS NULL OR "cutOffLocalTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  AND ("noticeDays" IS NULL OR "noticeDays" >= 0)
  AND ("settlementDays" IS NULL OR "settlementDays" >= 0)
  AND ("lockUpMonths" IS NULL OR "lockUpMonths" >= 0)
  AND ("gate" IS NULL OR ("gate" > 0 AND "gate" <= 1))
  AND ("minRedemption" IS NULL OR "minRedemption" >= 0)
  AND ("navTolerancePct" IS NULL OR "navTolerancePct" >= 0));

-- The unique (fundId, shareClassId, version) treats two NULL classes as
-- distinct, so the fund-wide versions carry their own: one version number
-- once per fund.
CREATE UNIQUE INDEX "fund_terms_fund_wide_version_key" ON "fund_terms"("fundId", "version") WHERE "shareClassId" IS NULL;
