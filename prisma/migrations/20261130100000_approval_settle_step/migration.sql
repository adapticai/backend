-- The approvals settle (W4-BACKEND-APPROVAL-SETTLE): a decision's step, one
-- approver per step, and no approval settled APPROVED over a refusal.
--
-- Additive only: one nullable column on `approval_decisions`, one partial
-- unique index and one range check on that table, and one new BEFORE UPDATE
-- trigger on `approvals`. No existing column, value or constraint changes,
-- and every existing decision reads `step: null` (a decision recorded before
-- steps existed names none, and none is guessed). Both tables are the Wave 3
-- approvals tables, not `holdings`, `investor_transactions` or `audit_logs`,
-- so the index builds inside the migration without blocking any large table.
--
-- The invariants, below every writer and in every mode:
--   - a step is approved by one person: a second PERSON APPROVE naming the
--     same step is refused (`approval_step_decided`);
--   - a step names one of the approval's `need` steps, and a deadline
--     decision names none (`approval_step_out_of_range`);
--   - an approval never moves from PENDING to APPROVED while a REFUSE
--     decision on it exists (`approval_refused_exists`). The trigger's query
--     runs after the UPDATE has locked the row, in a statement snapshot taken
--     then, so it sees a refusal committed by a writer the update waited for.
--     That closes the window in which a settle computed before a racing
--     refusal committed would otherwise land.

-- AlterTable
ALTER TABLE "approval_decisions" ADD COLUMN "step" INTEGER;

-- One approver per step: a second person's APPROVE on a step already approved.
CREATE UNIQUE INDEX "approval_decisions_step_approved_key" ON "approval_decisions"("approvalId", "step")
  WHERE "verdict" = 'APPROVE' AND "source" = 'PERSON';

-- The decision guard of 20261128090000_record_org_approvals_dealing, with the
-- step range added: the step is read against the `need` of the approval row
-- the guard has already locked.
CREATE OR REPLACE FUNCTION "approval_decisions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  approval_state "ApprovalState";
  approval_requester UUID;
  approval_deadline TIMESTAMP(3);
  approval_need JSONB;
BEGIN
  SELECT "state", "requesterId", "deadlineAt", "need"
    INTO approval_state, approval_requester, approval_deadline, approval_need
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
  IF NEW."step" IS NOT NULL AND (
       NEW."source" = 'DEADLINE'
       OR NEW."step" < 0
       OR NEW."step" >= CASE jsonb_typeof(approval_need)
                          WHEN 'array' THEN jsonb_array_length(approval_need)
                          ELSE 0 END) THEN
    RAISE EXCEPTION 'approval_step_out_of_range' USING ERRCODE = 'check_violation';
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

-- No approval is settled APPROVED over a refusal.
CREATE FUNCTION "approvals_refused_exists"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."state" = 'PENDING' AND NEW."state" = 'APPROVED' AND EXISTS (
       SELECT 1 FROM "approval_decisions"
        WHERE "approvalId" = OLD."id" AND "verdict" = 'REFUSE') THEN
    RAISE EXCEPTION 'approval_refused_exists' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "approvals_refused_exists" BEFORE UPDATE ON "approvals"
  FOR EACH ROW EXECUTE FUNCTION "approvals_refused_exists"();
