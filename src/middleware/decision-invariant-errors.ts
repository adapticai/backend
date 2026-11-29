/**
 * Typed refusals for the approval and dealing invariants the database holds
 * (`20261128090000_record_org_approvals_dealing`).
 *
 * The invariants are enforced below every writer: a trigger refuses a
 * decision by the requester, on an approval that is no longer PENDING, or by
 * a person past the deadline, or naming a step outside the approval's
 * `need`; triggers hold a decided approval's row and a decided-on approval's
 * terms, refuse settling APPROVED while a refusal exists, and refuse removing
 * a decision; a unique index refuses a person's second decision and a
 * second APPROVE of one step (`20261130100000_approval_settle_step`), a check refuses an amount
 * without its currency, a partial unique index refuses a second active
 * freeze. Prisma surfaces each as an opaque request error, which the error
 * sanitizer serves in production as an internal error, so a caller could not
 * tell a refused decision from a fault. This middleware wraps the generated
 * mutations of those models and turns each known refusal into a
 * `BAD_USER_INPUT` error carrying the invariant's name in
 * `extensions.reason`; any other error passes through unchanged.
 *
 * @module middleware/decision-invariant-errors
 */

import { GraphQLError } from 'graphql';
import type { MiddlewareFn } from 'type-graphql';
import { logger } from '../utils/logger';

/** The invariant a refusal names, as `extensions.reason`. */
export type DecisionInvariant =
  | 'approval_requester_decides'
  | 'approval_not_pending'
  | 'approval_final'
  | 'approval_requester_fixed'
  | 'approval_decision_immutable'
  | 'approval_terms_decided'
  | 'approval_expired'
  | 'approval_deadline_not_reached'
  | 'approval_decided_by_user'
  | 'approval_deadline_decided'
  | 'approval_amount_currency'
  | 'approval_step_decided'
  | 'approval_step_out_of_range'
  | 'approval_refused_exists'
  | 'approval_not_found'
  | 'office_policy_version_immutable'
  | 'office_policy_mandate_mismatch'
  | 'proposal_reference_invalid'
  | 'proposal_currency'
  | 'office_record_reference_invalid'
  | 'office_pause_active'
  | 'holder_freeze_active';

/**
 * Every invariant name, which the error sanitizer keeps on a refusal in
 * production (it strips every other extension but the code): the reason is
 * the contract a caller tells one refusal from another by.
 */
export const DECISION_INVARIANTS: ReadonlySet<string> = new Set<DecisionInvariant>([
  'approval_requester_decides',
  'approval_not_pending',
  'approval_final',
  'approval_requester_fixed',
  'approval_decision_immutable',
  'approval_terms_decided',
  'approval_expired',
  'approval_deadline_not_reached',
  'approval_decided_by_user',
  'approval_deadline_decided',
  'approval_amount_currency',
  'approval_step_decided',
  'approval_step_out_of_range',
  'approval_refused_exists',
  'approval_not_found',
  'office_policy_version_immutable',
  'office_policy_mandate_mismatch',
  'proposal_reference_invalid',
  'proposal_currency',
  'office_record_reference_invalid',
  'office_pause_active',
  'holder_freeze_active',
]);

/** The database's name for each refusal, in the order they are matched. */
const REFUSALS: ReadonlyArray<readonly [RegExp, DecisionInvariant]> = [
  [/approval_requester_decides/, 'approval_requester_decides'],
  [/approval_not_pending/, 'approval_not_pending'],
  [/approval_final/, 'approval_final'],
  [/approval_requester_fixed/, 'approval_requester_fixed'],
  [/approval_decision_immutable/, 'approval_decision_immutable'],
  [/approval_terms_decided/, 'approval_terms_decided'],
  [/approval_expired/, 'approval_expired'],
  [/approval_deadline_not_reached/, 'approval_deadline_not_reached'],
  [/approval_step_out_of_range/, 'approval_step_out_of_range'],
  [/approval_refused_exists/, 'approval_refused_exists'],
  [/approval_not_found/, 'approval_not_found'],
  [/office_policy_version_immutable/, 'office_policy_version_immutable'],
  [/office_policy_mandate_mismatch/, 'office_policy_mandate_mismatch'],
  [/proposal_reference_invalid/, 'proposal_reference_invalid'],
  [/proposals_currency_check/, 'proposal_currency'],
  [/office_record_reference_invalid/, 'office_record_reference_invalid'],
  [/office_pauses_active_key/, 'office_pause_active'],
  [/approval_decisions_step_approved_key/, 'approval_step_decided'],
  [/approvals_amount_currency_check/, 'approval_amount_currency'],
  [/approval_decisions_deadline_key/, 'approval_deadline_decided'],
  [/holder_freezes_active_key/, 'holder_freeze_active'],
];

/** The mutated models whose writes meet these invariants. */
const DECISION_MODEL_SUFFIXES = [
  'ApprovalDecision',
  'Approval',
  'HolderFreeze',
  'PolicyVersion',
  'PolicyAllocationRange',
  'ApprovalMatrixRule',
  'Absence',
  'Proposal',
  'OfficePause',
  'CashBalance',
] as const;

/**
 * A Prisma client error's message without the source excerpt Prisma prints
 * above the database's own message (`  12 …`, `→ 13 …`): the excerpt
 * is the calling code, which may itself spell an invariant's name, so only
 * the database's words are matched.
 *
 * @param message - The error message.
 */
export function withoutCodeFrame(message: string): string {
  return message
    .split('\n')
    .filter((line) => !/^\s*(→\s*)?\d+(\s|$)/.test(line))
    .join('\n');
}

/**
 * The invariant an error names, or `null`. Prisma reports a unique
 * violation by the index's fields, not its name: on the decision table,
 * `(approvalId, userId)` is a person's second decision, `(approvalId, step)`
 * a second APPROVE of one step, and `(approvalId)` alone the deadline's
 * second; on the freeze table, a second active freeze.
 *
 * @param error - The error a generated resolver threw.
 * @param fieldName - The mutation field.
 */
export function decisionInvariantOf(
  error: unknown,
  fieldName: string
): DecisionInvariant | null {
  const message = withoutCodeFrame(error instanceof Error ? error.message : String(error));
  for (const [pattern, invariant] of REFUSALS) {
    if (pattern.test(message)) return invariant;
  }
  const code = (error as { code?: unknown } | null)?.code;
  const target = JSON.stringify(
    (error as { meta?: { target?: unknown } } | null)?.meta?.target ?? ''
  );
  if (code === 'P2002' && fieldName.endsWith('ApprovalDecision')) {
    if (target.includes('userId')) return 'approval_decided_by_user';
    if (target.includes('step')) return 'approval_step_decided';
    return 'approval_deadline_decided';
  }
  if (code === 'P2002' && fieldName.endsWith('HolderFreeze'))
    return 'holder_freeze_active';
  if (code === 'P2002' && fieldName.endsWith('OfficePause'))
    return 'office_pause_active';
  return null;
}

/** Whether a root mutation field writes one of the decision models. */
function writesDecisionModel(fieldName: string): boolean {
  return (
    /^(create|update|upsert|delete)/.test(fieldName) &&
    DECISION_MODEL_SUFFIXES.some((suffix) => fieldName.endsWith(suffix))
  );
}

/**
 * Create the middleware. Register it with the schema's other global
 * middlewares.
 *
 * @returns The TypeGraphQL middleware.
 */
export function createDecisionInvariantErrorsMiddleware(): MiddlewareFn {
  return async ({ info }, next) => {
    if (
      info.parentType?.name !== 'Mutation' ||
      !writesDecisionModel(info.fieldName)
    ) {
      return next() as Promise<unknown>;
    }
    try {
      return (await next()) as unknown;
    } catch (error) {
      const invariant = decisionInvariantOf(error, info.fieldName);
      if (invariant === null) throw error;
      logger.warn('[decision-invariants] write refused', {
        field: info.fieldName,
        invariant,
      });
      throw new GraphQLError(`Refused: ${invariant}`, {
        extensions: {
          code: 'BAD_USER_INPUT',
          reason: invariant,
          http: { status: 409 },
        },
      });
    }
  };
}
