/**
 * `decideApproval`: one person's decision on an approval and the state it
 * settles, written together (W4-BACKEND-APPROVAL-SETTLE).
 *
 * The generated writes record a decision (`createOneApprovalDecision`) and
 * settle the approval (`updateOneApproval`) as two transactions. Between
 * them another decider's refusal can commit, so a settle computed from the
 * decisions read before it lands APPROVED over a refusal, and two holders of
 * one step are both accepted. This operation closes both:
 *
 * - **One transaction, under the approval row lock.** The approval row is
 *   read `FOR UPDATE` first, so a concurrent decider (through this operation
 *   or a generated write, whose insert guard takes the same lock) waits for
 *   this one to commit and then meets the state it settled
 *   (`approval_not_pending`). The decision insert and the settle commit
 *   together or not at all.
 * - **The settle is computed from the rows read under the lock**, never from
 *   the incoming verdict alone: any REFUSE (a refusal recorded earlier by a
 *   generated write and never settled included) settles REFUSED; APPROVED
 *   when every step `0..n−1` of `need` carries a PERSON APPROVE; otherwise
 *   PENDING. An approval with no steps is never approved from rows.
 * - **The database still decides the invariants**, below this and every
 *   other writer: the requester never decides, a person decides once, a step
 *   is approved by one person (`approval_step_decided`), a step lies inside
 *   `need` (`approval_step_out_of_range`), and no approval moves to APPROVED
 *   while a refusal exists (`approval_refused_exists`). Each refusal reaches
 *   the caller as `BAD_USER_INPUT` with the invariant in `extensions.reason`.
 * - **An APPROVE names its step.** An APPROVE with no step counts for no
 *   step, so it is refused (`approval_step_out_of_range`) before anything is
 *   written. A REFUSE refuses the whole approval and may name its step.
 * - **The record.** The decision and, when it settles, the approval's new
 *   state are written to the audit trail in the same transaction, with the
 *   approval's organisation and investor, so the Record carries what the two
 *   generated writes recorded.
 *
 * Service-principal only: the platform calls it as the service after its own
 * four-eyes, ordered-step, wall and step-up checks, naming the decider.
 *
 * @module resolvers/custom/approval-decision-service
 */

import type { Prisma } from '@prisma/client';

import type { BackendPrincipal } from '../../auth/token-verifier';
import {
  decisionInvariantOf,
  type DecisionInvariant,
} from '../../middleware/decision-invariant-errors';
import { logger } from '../../utils/logger';
import { assertServicePrincipal } from './totp-principal';

/** A verdict, as `ApprovalVerdict`. */
export type Verdict = 'APPROVE' | 'REFUSE';

/** An approval's state, as `ApprovalState`. */
export type ApprovalStateName = 'PENDING' | 'APPROVED' | 'REFUSED' | 'EXPIRED';

/** One recorded decision, as the settle reads it. */
export interface SettleDecision {
  readonly verdict: Verdict;
  readonly source: 'PERSON' | 'DEADLINE';
  readonly step: number | null;
}

/** What `decideApproval` takes. */
export interface DecideApprovalInput {
  readonly approvalId: string;
  readonly deciderId: string;
  readonly verdict: Verdict;
  readonly reason: string;
  readonly step: number | null;
}

/** What `decideApproval` answers. */
export interface DecideApprovalOutcome {
  readonly approval: {
    readonly id: string;
    readonly state: ApprovalStateName;
    readonly decidedAt: Date | null;
  };
  readonly decision: {
    readonly id: string;
    readonly step: number | null;
    readonly verdict: Verdict;
    readonly at: Date;
  };
  /** Whether this decision moved the approval out of PENDING. */
  readonly settled: boolean;
}

/** A refusal of the decision, named by the invariant it broke. */
export class ApprovalDecisionRefusal extends Error {
  constructor(readonly reason: DecisionInvariant) {
    super(`Refused: ${reason}`);
    this.name = 'ApprovalDecisionRefusal';
  }
}

/** Malformed input (an id that is not a UUID): refused before anything is read. */
export class ApprovalDecisionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalDecisionInputError';
  }
}

/** The Prisma surface the operation uses. */
export interface ApprovalDecisionPrisma {
  $transaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { maxWait?: number; timeout?: number }
  ): Promise<T>;
}

/**
 * Test seams. `beforeSettle` runs inside the transaction, after the decision
 * is inserted and the settle computed, before the settle is written; the
 * interleaving tests start a concurrent decider there. Production callers
 * pass nothing.
 */
export interface DecideApprovalHooks {
  readonly beforeSettle?: () => Promise<void>;
}

/** The locked approval row. */
interface LockedApproval {
  id: string;
  organizationId: string;
  investorId: string | null;
  state: ApprovalStateName;
  need: unknown;
  decidedAt: Date | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The interactive transaction's bounds: the lock wait is the other decider's whole decision. */
const DECIDE_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 30_000 };

/** The number of steps in an approval's `need`, or 0 when it is not a list. */
export function stepCountOf(need: unknown): number {
  return Array.isArray(need) ? need.length : 0;
}

/**
 * The state an approval's decisions settle it in.
 *
 * @param stepCount - The number of steps in `need`.
 * @param decisions - Every decision recorded on the approval.
 * @returns REFUSED on any refusal; APPROVED when each step `0..n−1` has a
 *   PERSON APPROVE (never for zero steps); otherwise PENDING.
 */
export function settledStateOf(
  stepCount: number,
  decisions: readonly SettleDecision[]
): 'PENDING' | 'APPROVED' | 'REFUSED' {
  if (decisions.some((decision) => decision.verdict === 'REFUSE'))
    return 'REFUSED';
  if (stepCount <= 0) return 'PENDING';
  const approved = new Set(
    decisions
      .filter(
        (d) =>
          d.verdict === 'APPROVE' && d.source === 'PERSON' && d.step !== null
      )
      .map((d) => d.step)
  );
  for (let step = 0; step < stepCount; step += 1) {
    if (!approved.has(step)) return 'PENDING';
  }
  return 'APPROVED';
}

/** The decision's own invariant, or `null`, from a database error. */
function refusalOf(error: unknown): DecisionInvariant | null {
  if (error instanceof ApprovalDecisionRefusal) return error.reason;
  return decisionInvariantOf(error, 'createOneApprovalDecision');
}

function validate(input: DecideApprovalInput): void {
  if (!UUID.test(input.approvalId))
    throw new ApprovalDecisionInputError('approvalId is not a UUID');
  if (!UUID.test(input.deciderId))
    throw new ApprovalDecisionInputError('deciderId is not a UUID');
  if (input.verdict === 'APPROVE' && input.step === null) {
    throw new ApprovalDecisionRefusal('approval_step_out_of_range');
  }
  if (
    input.step !== null &&
    (!Number.isInteger(input.step) || input.step < 0)
  ) {
    throw new ApprovalDecisionRefusal('approval_step_out_of_range');
  }
}

/**
 * Record one person's decision and settle the approval in one transaction.
 *
 * @param prisma - The request's Prisma client.
 * @param principal - The verified principal; only the service may decide.
 * @param input - The approval, the decider, the verdict, the reason, the step.
 * @param hooks - Test seams; production passes none.
 * @returns The approval as settled, the decision, and whether it settled.
 * @throws GraphQLError UNAUTHENTICATED / FORBIDDEN for any caller but the service.
 * @throws ApprovalDecisionRefusal naming the invariant the decision broke;
 *   nothing is written.
 */
export async function decideApproval(
  prisma: ApprovalDecisionPrisma,
  principal: BackendPrincipal | null | undefined,
  input: DecideApprovalInput,
  hooks: DecideApprovalHooks = {}
): Promise<DecideApprovalOutcome> {
  assertServicePrincipal(principal, 'approval decisions');
  validate(input);
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedApproval[]>`
        SELECT "id"::text AS "id", "organizationId"::text AS "organizationId",
               "investorId"::text AS "investorId", "state"::text AS "state",
               "need", "decidedAt"
          FROM "approvals" WHERE "id" = ${input.approvalId}::uuid
           FOR UPDATE`;
      const approval = locked[0];
      if (!approval) throw new ApprovalDecisionRefusal('approval_not_found');
      if (approval.state !== 'PENDING')
        throw new ApprovalDecisionRefusal('approval_not_pending');

      const decision = await tx.approvalDecision.create({
        data: {
          approvalId: approval.id,
          userId: input.deciderId,
          verdict: input.verdict,
          reason: input.reason,
          source: 'PERSON',
          step: input.step,
        },
        select: { id: true, step: true, verdict: true, at: true },
      });

      const recorded = await tx.approvalDecision.findMany({
        where: { approvalId: approval.id },
        select: { verdict: true, source: true, step: true },
      });
      const state = settledStateOf(stepCountOf(approval.need), recorded);

      if (hooks.beforeSettle) await hooks.beforeSettle();

      const tenancy = {
        organizationId: approval.organizationId,
        investorId: approval.investorId,
      };
      const metadata = {
        graphqlOperationName: null,
        principalKind: 'server',
        principalSub:
          principal?.kind === 'server' ? (principal.sub ?? null) : null,
      };
      await tx.auditLog.create({
        data: {
          userId: input.deciderId,
          ...tenancy,
          operationType: 'CREATE',
          modelName: 'ApprovalDecision',
          recordId: decision.id,
          changedFields: {
            approvalId: approval.id,
            verdict: input.verdict,
            step: input.step,
            reason: input.reason,
          },
          operationName: 'decideApproval',
          metadata,
        },
      });

      let decidedAt: Date | null = approval.decidedAt;
      if (state !== 'PENDING') {
        const settledRow = await tx.approval.update({
          where: { id: approval.id },
          data: { state, decidedAt: new Date() },
          select: { decidedAt: true },
        });
        decidedAt = settledRow.decidedAt;
        await tx.auditLog.create({
          data: {
            userId: input.deciderId,
            ...tenancy,
            operationType: 'UPDATE',
            modelName: 'Approval',
            recordId: approval.id,
            changedFields: {
              state,
              decidedAt: decidedAt?.toISOString() ?? null,
            },
            operationName: 'decideApproval',
            metadata,
          },
        });
      }

      logger.info('[decide-approval] decided', {
        approvalId: approval.id,
        verdict: input.verdict,
        step: input.step,
        state,
      });
      return {
        approval: { id: approval.id, state, decidedAt },
        decision: {
          id: decision.id,
          step: decision.step,
          verdict: decision.verdict,
          at: decision.at,
        },
        settled: state !== 'PENDING',
      };
    }, DECIDE_TRANSACTION_OPTIONS);
  } catch (error: unknown) {
    const reason = refusalOf(error);
    if (reason === null) throw error;
    logger.warn('[decide-approval] refused', {
      approvalId: input.approvalId,
      verdict: input.verdict,
      step: input.step,
      reason,
    });
    throw error instanceof ApprovalDecisionRefusal
      ? error
      : new ApprovalDecisionRefusal(reason);
  }
}
