-- The Record's organisation and investor (GAP-MO-REC-04, AG-27), one approvals
-- model for a manager organisation or an allocator office (GAP-MO-DEC-01,
-- AG-17), and a fund's dealing state and holder freezes (GAP-MO-FND-03).
--
-- Additive only: two nullable audit columns, new enums and new tables. No
-- existing column, value or constraint changes, so every existing row reads as
-- before, with the two audit columns null (an unknown organisation is never
-- back-filled with a guess).
--
-- The approval invariants live here, below every writer, so they hold in every
-- mode and for the service as much as for a user:
--   - the requester never decides their own approval, and stays its requester;
--   - a person decides an approval at most once, the deadline at most once;
--   - a decided (or EXPIRED) approval takes no further decision, never reopens,
--     and keeps every column as it was decided;
--   - once anyone has decided, the terms they decided on are fixed;
--   - past its deadline only the deadline decides, and never before it;
--   - a decision is never rewritten or removed, and a decided approval is never
--     removed, except with the organisation that owns them (the cascade).
-- What the database cannot know is the caller's authority to write at all:
-- that is the mutation guard's (every generated write is the service's).

-- CreateEnum
CREATE TYPE "ApprovalWorkspace" AS ENUM ('STRATEGY', 'FUND', 'ORGANISATION', 'ALLOCATOR');

-- CreateEnum
CREATE TYPE "ApprovalState" AS ENUM ('PENDING', 'APPROVED', 'REFUSED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ApprovalVerdict" AS ENUM ('APPROVE', 'REFUSE');

-- CreateEnum
CREATE TYPE "ApprovalDecisionSource" AS ENUM ('PERSON', 'DEADLINE');

-- CreateEnum
CREATE TYPE "FundDealingStatus" AS ENUM ('NORMAL', 'HALTED', 'NAV_HELD');

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "investorId" UUID,
ADD COLUMN     "organizationId" UUID;

-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "workspace" "ApprovalWorkspace" NOT NULL,
    "kind" VARCHAR(100) NOT NULL,
    "objectType" VARCHAR(100) NOT NULL,
    "objectId" VARCHAR(255) NOT NULL,
    "investorId" UUID,
    "amount" DECIMAL(30,10),
    "currency" VARCHAR(3),
    "requesterId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "consequence" TEXT NOT NULL,
    "caseAgainst" TEXT,
    "need" JSONB NOT NULL,
    "assignedToIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "keyed" BOOLEAN NOT NULL DEFAULT false,
    "state" "ApprovalState" NOT NULL DEFAULT 'PENDING',
    "deadlineAt" TIMESTAMP(3),
    "defaultOnDeadline" "ApprovalVerdict",
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_decisions" (
    "id" UUID NOT NULL,
    "approvalId" UUID NOT NULL,
    "userId" UUID,
    "verdict" "ApprovalVerdict" NOT NULL,
    "reason" TEXT NOT NULL,
    "source" "ApprovalDecisionSource" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_dealing_states" (
    "id" UUID NOT NULL,
    "fundId" UUID NOT NULL,
    "state" "FundDealingStatus" NOT NULL,
    "byUserId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "secondApproverId" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fund_dealing_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "holder_freezes" (
    "id" UUID NOT NULL,
    "investorId" UUID NOT NULL,
    "fundId" UUID NOT NULL,
    "byUserId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "secondApproverId" UUID,

    CONSTRAINT "holder_freezes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approvals_organizationId_state_workspace_idx" ON "approvals"("organizationId", "state", "workspace");

-- CreateIndex
CREATE INDEX "approvals_investorId_idx" ON "approvals"("investorId");

-- CreateIndex
CREATE INDEX "approvals_requesterId_idx" ON "approvals"("requesterId");

-- CreateIndex
CREATE INDEX "approval_decisions_approvalId_at_idx" ON "approval_decisions"("approvalId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "approval_decisions_approvalId_userId_key" ON "approval_decisions"("approvalId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "fund_dealing_states_fundId_key" ON "fund_dealing_states"("fundId");

-- CreateIndex
CREATE INDEX "holder_freezes_fundId_releasedAt_idx" ON "holder_freezes"("fundId", "releasedAt");

-- CreateIndex
CREATE INDEX "holder_freezes_investorId_idx" ON "holder_freezes"("investorId");

-- CreateIndex
CREATE INDEX "audit_logs_organizationId_ledgerSeq_idx" ON "audit_logs"("organizationId", "ledgerSeq");

-- CreateIndex
CREATE INDEX "audit_logs_investorId_ledgerSeq_idx" ON "audit_logs"("investorId", "ledgerSeq");

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "approvals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_dealing_states" ADD CONSTRAINT "fund_dealing_states_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holder_freezes" ADD CONSTRAINT "holder_freezes_investorId_fkey" FOREIGN KEY ("investorId") REFERENCES "investors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holder_freezes" ADD CONSTRAINT "holder_freezes_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- An amount names its currency, and a currency names an amount.
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_amount_currency_check" CHECK (("amount" IS NULL) = ("currency" IS NULL));

-- A person's decision names them; the deadline's names nobody.
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_source_user_check" CHECK (("source" = 'PERSON') = ("userId" IS NOT NULL));

-- The deadline decides an approval at most once.
CREATE UNIQUE INDEX "approval_decisions_deadline_key" ON "approval_decisions"("approvalId") WHERE "source" = 'DEADLINE';

-- At most one active freeze per holder and fund.
CREATE UNIQUE INDEX "holder_freezes_active_key" ON "holder_freezes"("investorId", "fundId") WHERE "releasedAt" IS NULL;

-- A decision is taken only on a PENDING approval, never by its requester, and
-- never past the approval's deadline by a person: once the deadline has passed
-- only the deadline itself decides, and the deadline decides nothing before it
-- falls. The approval row is locked first, so a decision racing the one that
-- decides the approval waits for it and then sees the final state. The clock
-- is the database's own (`now()`, the transaction's start), so every writer
-- is judged by the same one.
CREATE FUNCTION "approval_decisions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  approval_state "ApprovalState";
  approval_requester UUID;
  approval_deadline TIMESTAMP(3);
BEGIN
  SELECT "state", "requesterId", "deadlineAt" INTO approval_state, approval_requester, approval_deadline
    FROM "approvals" WHERE "id" = NEW."approvalId" FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approval_not_found' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF approval_state <> 'PENDING' THEN
    RAISE EXCEPTION 'approval_not_pending' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."userId" IS NOT NULL AND NEW."userId" = approval_requester THEN
    RAISE EXCEPTION 'approval_requester_decides' USING ERRCODE = 'check_violation';
  END IF;
  -- deadlineAt is TIMESTAMP(3) holding UTC, as Prisma writes it.
  IF NEW."source" = 'PERSON' AND approval_deadline IS NOT NULL
     AND approval_deadline <= (now() AT TIME ZONE 'UTC') THEN
    RAISE EXCEPTION 'approval_expired' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."source" = 'DEADLINE' AND (approval_deadline IS NULL
     OR approval_deadline > (now() AT TIME ZONE 'UTC')) THEN
    RAISE EXCEPTION 'approval_deadline_not_reached' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "approval_decisions_guard" BEFORE INSERT ON "approval_decisions"
  FOR EACH ROW EXECUTE FUNCTION "approval_decisions_guard"();

-- A recorded decision is never rewritten and never removed. It goes only with
-- its approval (the cascade from a deleted approval or organisation): by the
-- time the cascade reaches the decision its approval row is already gone.
CREATE FUNCTION "approval_decisions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM "approvals" WHERE "id" = OLD."approvalId") THEN
      RAISE EXCEPTION 'approval_decision_immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'approval_decision_immutable' USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "approval_decisions_immutable" BEFORE UPDATE OR DELETE ON "approval_decisions"
  FOR EACH ROW EXECUTE FUNCTION "approval_decisions_immutable"();

-- The terms a decision was taken on are the terms it stands on. Once anyone
-- has decided an approval, every column but its state, decidedAt, assignees
-- and updatedAt is fixed; once it is decided or expired, every column but
-- updatedAt is. The requester is fixed from the start. The comparison is over
-- the whole row, so a column added later is held without editing this
-- function.
CREATE FUNCTION "approvals_final_state"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."requesterId" IS DISTINCT FROM OLD."requesterId" THEN
    RAISE EXCEPTION 'approval_requester_fixed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."state" <> 'PENDING' THEN
    IF (to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt') THEN
      RAISE EXCEPTION 'approval_final' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "approval_decisions" WHERE "approvalId" = OLD."id") THEN
    IF (to_jsonb(NEW) - ARRAY['updatedAt', 'state', 'decidedAt', 'assignedToIds'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updatedAt', 'state', 'decidedAt', 'assignedToIds']) THEN
      RAISE EXCEPTION 'approval_terms_decided' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "approvals_final_state" BEFORE UPDATE ON "approvals"
  FOR EACH ROW EXECUTE FUNCTION "approvals_final_state"();

-- A decided or expired approval is a record: it is removed only with its
-- organisation (by then the organisation row is gone).
CREATE FUNCTION "approvals_final_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."state" <> 'PENDING' AND EXISTS (SELECT 1 FROM "organizations" WHERE "id" = OLD."organizationId") THEN
    RAISE EXCEPTION 'approval_final' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "approvals_final_delete" BEFORE DELETE ON "approvals"
  FOR EACH ROW EXECUTE FUNCTION "approvals_final_delete"();
