/**
 * The typed refusals for the approval and dealing invariants: which database
 * error names which invariant, and that the name survives the production
 * error sanitizer (which strips every other extension). The served half is
 * `src/tests/w3-backend-scope.test.ts`.
 */
import { GraphQLError } from 'graphql';
import { afterEach, describe, expect, it } from 'vitest';

import { decisionInvariantOf, DECISION_INVARIANTS } from '../decision-invariant-errors';
import { createErrorSanitizer } from '../../plugins/error-sanitizer';

const prismaUnique = (target: string[]): Error =>
  Object.assign(new Error('Unique constraint failed on the fields'), { code: 'P2002', meta: { target } });

describe('decisionInvariantOf', () => {
  it('names each trigger and check refusal by the name the migration gives it', () => {
    for (const [message, invariant] of [
      ['ERROR: approval_requester_decides', 'approval_requester_decides'],
      ['ERROR: approval_not_pending', 'approval_not_pending'],
      ['ERROR: approval_final', 'approval_final'],
      ['ERROR: approval_requester_fixed', 'approval_requester_fixed'],
      ['ERROR: approval_decision_immutable', 'approval_decision_immutable'],
      ['ERROR: approval_terms_decided', 'approval_terms_decided'],
      ['ERROR: approval_expired', 'approval_expired'],
      ['ERROR: approval_deadline_not_reached', 'approval_deadline_not_reached'],
      ['violates check constraint "approvals_amount_currency_check"', 'approval_amount_currency'],
    ] as const) {
      expect(decisionInvariantOf(new Error(message), 'createOneApprovalDecision')).toBe(invariant);
    }
  });

  it("tells a person's second decision from the deadline's second, and names a second active freeze", () => {
    expect(decisionInvariantOf(prismaUnique(['approvalId', 'userId']), 'createOneApprovalDecision')).toBe('approval_decided_by_user');
    expect(decisionInvariantOf(prismaUnique(['approvalId']), 'createOneApprovalDecision')).toBe('approval_deadline_decided');
    expect(decisionInvariantOf(prismaUnique(['investorId', 'fundId']), 'createOneHolderFreeze')).toBe('holder_freeze_active');
  });

  it('names the settle invariants (20261130100000_approval_settle_step) by the names the migration raises', () => {
    for (const [message, invariant] of [
      ['ERROR: approval_step_out_of_range', 'approval_step_out_of_range'],
      ['ERROR: approval_refused_exists', 'approval_refused_exists'],
      ['ERROR: approval_not_found', 'approval_not_found'],
      ['duplicate key value violates unique constraint "approval_decisions_step_approved_key"', 'approval_step_decided'],
    ] as const) {
      expect(decisionInvariantOf(new Error(message), 'createOneApprovalDecision')).toBe(invariant);
    }
  });

  it("names a second APPROVE of one step from Prisma's unique-violation target, not as the deadline's second", () => {
    expect(decisionInvariantOf(prismaUnique(['approvalId', 'step']), 'createOneApprovalDecision')).toBe('approval_step_decided');
    expect(decisionInvariantOf(prismaUnique(['approval_decisions_step_approved_key']), 'createOneApprovalDecision')).toBe('approval_step_decided');
  });

  it('keeps every settle invariant among the names the production sanitizer keeps', () => {
    for (const reason of ['approval_step_decided', 'approval_step_out_of_range', 'approval_refused_exists', 'approval_not_found']) {
      expect(DECISION_INVARIANTS.has(reason), reason).toBe(true);
    }
  });

  it("reads only the database's message, never the source excerpt Prisma prints above it", () => {
    const framed = [
      '',
      'Invalid `tx.approvalDecision.create()` invocation in',
      '/srv/src/resolvers/custom/approval-decision-service.ts:250:42',
      '',
      "  248   if (approval.state !== 'PENDING') throw new ApprovalDecisionRefusal('approval_not_pending');",
      "  249 |   throw new ApprovalDecisionRefusal('approval_final');",
      '→ 250   const decision = await tx.approvalDecision.create(',
      'Unique constraint failed on the fields: (`approvalId`,`step`)',
    ].join('\n');
    expect(decisionInvariantOf(Object.assign(new Error(framed), { code: 'P2002', meta: { target: ['approvalId', 'step'] } }), 'createOneApprovalDecision')).toBe('approval_step_decided');
    expect(decisionInvariantOf(new Error(`${framed.split('Unique')[0]}ERROR: approval_step_out_of_range`), 'createOneApprovalDecision')).toBe('approval_step_out_of_range');
  });

  it('passes every other error through unnamed', () => {
    expect(decisionInvariantOf(new Error('connection refused'), 'createOneApproval')).toBeNull();
    expect(decisionInvariantOf(prismaUnique(['slug']), 'createOneFund')).toBeNull();
  });
});

describe('the invariant name in production', () => {
  const previous = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = previous;
  });

  it('keeps the code and the invariant name, and drops any other extension', () => {
    process.env.NODE_ENV = 'production';
    const format = createErrorSanitizer();
    for (const reason of DECISION_INVARIANTS) {
      const error = new GraphQLError(`Refused: ${reason}`, {
        extensions: { code: 'BAD_USER_INPUT', reason, http: { status: 409 } },
      });
      expect(format({ message: error.message, extensions: error.extensions }, error)).toEqual({
        message: `Refused: ${reason}`,
        locations: undefined,
        path: undefined,
        extensions: { code: 'BAD_USER_INPUT', reason },
      });
    }
  });

  it('does not keep a reason that is not an invariant name', () => {
    process.env.NODE_ENV = 'production';
    const format = createErrorSanitizer();
    const error = new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN', reason: 'service_principal_only' } });
    expect(format({ message: error.message, extensions: error.extensions }, error).extensions).toEqual({ code: 'FORBIDDEN' });
  });
});
