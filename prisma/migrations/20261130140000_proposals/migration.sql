-- Allocation proposals to an allocator office (AG-18).
--
-- Additive only: one enum and one new table; no existing table is altered.
-- `officeId`, `investorId` and the two fund ids are held by a trigger rather
-- than foreign keys declared in the schema: a Prisma relation to
-- Organization or Investor would add a `_count.proposals` that counts rows
-- outside the reader's entity scope.

-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('NEW', 'SENT', 'APPROVED', 'REFUSED', 'EXPIRED', 'ADJUSTED');

-- CreateTable
CREATE TABLE "proposals" (
    "id" UUID NOT NULL,
    "officeId" UUID NOT NULL,
    "investorId" UUID,
    "fromFundId" UUID,
    "fromAmount" DECIMAL(30,10),
    "toFundId" UUID,
    "toAmount" DECIMAL(30,10),
    "currency" VARCHAR(3),
    "reasoning" TEXT NOT NULL,
    "clauses" JSONB NOT NULL,
    "alternatives" JSONB NOT NULL,
    "exposureBefore" JSONB,
    "exposureAfter" JSONB,
    "status" "ProposalStatus" NOT NULL DEFAULT 'NEW',
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "proposals_officeId_status_idx" ON "proposals"("officeId", "status");

-- CreateIndex
CREATE INDEX "proposals_investorId_idx" ON "proposals"("investorId");

-- An amount names its currency; amounts are positive; clauses and
-- alternatives are lists.
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_currency_check" CHECK (
  (("fromAmount" IS NULL AND "toAmount" IS NULL) OR "currency" IS NOT NULL)
  AND ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$')
  AND ("fromAmount" IS NULL OR "fromAmount" > 0)
  AND ("toAmount" IS NULL OR "toAmount" > 0)
  AND jsonb_typeof("clauses") = 'array'
  AND jsonb_typeof("alternatives") = 'array');

-- A proposal is made to an existing allocator office, about one of its own
-- entities, between existing funds.
CREATE FUNCTION "proposals_references_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "organizations" WHERE "id" = NEW."officeId" AND "kind" = 'ALLOCATOR_OFFICE') THEN
    RAISE EXCEPTION 'proposal_reference_invalid' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."investorId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "investors" WHERE "id" = NEW."investorId" AND "officeOrganizationId" = NEW."officeId") THEN
    RAISE EXCEPTION 'proposal_reference_invalid' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."fromFundId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "funds" WHERE "id" = NEW."fromFundId"))
     OR (NEW."toFundId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "funds" WHERE "id" = NEW."toFundId")) THEN
    RAISE EXCEPTION 'proposal_reference_invalid' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "proposals_references_guard" BEFORE INSERT OR UPDATE OF "officeId", "investorId", "fromFundId", "toFundId" ON "proposals"
  FOR EACH ROW EXECUTE FUNCTION "proposals_references_guard"();

-- A proposal goes with its office.
CREATE FUNCTION "proposals_office_cascade"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "proposals" WHERE "officeId" = OLD."id";
  RETURN OLD;
END;
$$;

CREATE TRIGGER "proposals_office_cascade" AFTER DELETE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION "proposals_office_cascade"();
