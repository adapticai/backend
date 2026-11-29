-- An entity's cash balances (AG-32) and an allocator office's allocation
-- pause (AG-37).
--
-- Additive only: one enum and two new tables; no existing table is altered.
-- Each table names its office (and a balance its entity) by column, held by
-- a trigger, rather than by a Prisma relation, so no `_count` on an
-- organisation or an entity counts rows outside the reader's scope; both go
-- with their office.

-- CreateEnum
CREATE TYPE "CashBalanceSource" AS ENUM ('BANK_FEED', 'STATEMENT', 'MANUAL');

-- CreateTable
CREATE TABLE "cash_balances" (
    "id" UUID NOT NULL,
    "officeId" UUID NOT NULL,
    "investorId" UUID NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amount" DECIMAL(30,10) NOT NULL,
    "asOf" TIMESTAMP(3) NOT NULL,
    "source" "CashBalanceSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "office_pauses" (
    "id" UUID NOT NULL,
    "officeId" UUID NOT NULL,
    "byUserId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "resumedAt" TIMESTAMP(3),

    CONSTRAINT "office_pauses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cash_balances_officeId_asOf_idx" ON "cash_balances"("officeId", "asOf");

-- CreateIndex
CREATE UNIQUE INDEX "cash_balances_investorId_currency_asOf_source_key" ON "cash_balances"("investorId", "currency", "asOf", "source");

-- CreateIndex
CREATE INDEX "office_pauses_officeId_at_idx" ON "office_pauses"("officeId", "at");

-- A balance names an ISO 4217 currency.
ALTER TABLE "cash_balances" ADD CONSTRAINT "cash_balances_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

-- A pause resumes after it starts.
ALTER TABLE "office_pauses" ADD CONSTRAINT "office_pauses_resumed_check" CHECK ("resumedAt" IS NULL OR "resumedAt" >= "at");

-- At most one active pause per office.
CREATE UNIQUE INDEX "office_pauses_active_key" ON "office_pauses"("officeId") WHERE "resumedAt" IS NULL;

-- A balance is an entity's of the allocator office it names.
CREATE FUNCTION "cash_balances_references_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM "investors" i JOIN "organizations" o ON o."id" = i."officeOrganizationId"
        WHERE i."id" = NEW."investorId" AND i."officeOrganizationId" = NEW."officeId" AND o."kind" = 'ALLOCATOR_OFFICE') THEN
    RAISE EXCEPTION 'office_record_reference_invalid' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "cash_balances_references_guard" BEFORE INSERT OR UPDATE OF "officeId", "investorId" ON "cash_balances"
  FOR EACH ROW EXECUTE FUNCTION "cash_balances_references_guard"();

-- A pause is an allocator office's.
CREATE FUNCTION "office_pauses_references_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "organizations" WHERE "id" = NEW."officeId" AND "kind" = 'ALLOCATOR_OFFICE') THEN
    RAISE EXCEPTION 'office_record_reference_invalid' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "office_pauses_references_guard" BEFORE INSERT OR UPDATE OF "officeId" ON "office_pauses"
  FOR EACH ROW EXECUTE FUNCTION "office_pauses_references_guard"();

-- Balances go with their entity; balances and pauses go with their office.
CREATE FUNCTION "cash_balances_investor_cascade"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "cash_balances" WHERE "investorId" = OLD."id";
  RETURN OLD;
END;
$$;

CREATE TRIGGER "cash_balances_investor_cascade" AFTER DELETE ON "investors"
  FOR EACH ROW EXECUTE FUNCTION "cash_balances_investor_cascade"();

CREATE FUNCTION "office_records_office_cascade"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "cash_balances" WHERE "officeId" = OLD."id";
  DELETE FROM "office_pauses" WHERE "officeId" = OLD."id";
  RETURN OLD;
END;
$$;

CREATE TRIGGER "office_records_office_cascade" AFTER DELETE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION "office_records_office_cascade"();
