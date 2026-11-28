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
