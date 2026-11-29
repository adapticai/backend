/**
 * The pure half of `decideApproval`: the state a set of decisions settles,
 * and the refusals made before anything is read. The database half (the
 * transaction, the trigger, the step index, two concurrent deciders) is
 * `src/tests/approval-settle-race.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import {
  ApprovalDecisionInputError,
  ApprovalDecisionRefusal,
  decideApproval,
  settledStateOf,
  stepCountOf,
  type ApprovalDecisionPrisma,
  type SettleDecision,
} from '../approval-decision-service';
import type { BackendPrincipal } from '../../../auth/token-verifier';

const approve = (step: number | null, source: 'PERSON' | 'DEADLINE' = 'PERSON'): SettleDecision => ({ verdict: 'APPROVE', source, step });
const refuse = (step: number | null = null): SettleDecision => ({ verdict: 'REFUSE', source: 'PERSON', step });

/** A client that fails the test if the operation reaches the database. */
const unreachable: ApprovalDecisionPrisma = {
  $transaction: () => {
    throw new Error('the database was reached');
  },
};
const SERVICE: BackendPrincipal = { kind: 'server', sub: 'platform:test' };
const APPROVAL = '6f1c2f0e-6a43-4f63-9a59-0d8e3c0f5a11';
const DECIDER = '0b7a1f9e-3f1a-4f5e-8d2b-8a0c6f4e2d19';

describe('settledStateOf', () => {
  it('settles REFUSED on any refusal, whatever else is recorded', () => {
    expect(settledStateOf(1, [approve(0), refuse()])).toBe('REFUSED');
    expect(settledStateOf(2, [refuse(1)])).toBe('REFUSED');
  });

  it('settles APPROVED only when every step 0..n-1 carries a PERSON APPROVE', () => {
    expect(settledStateOf(1, [approve(0)])).toBe('APPROVED');
    expect(settledStateOf(2, [approve(0)])).toBe('PENDING');
    expect(settledStateOf(2, [approve(1), approve(0)])).toBe('APPROVED');
  });

  it('never approves from a count: two approvals of one step, or approvals naming no step, leave it PENDING', () => {
    expect(settledStateOf(2, [approve(0), approve(0)])).toBe('PENDING');
    expect(settledStateOf(1, [approve(null)])).toBe('PENDING');
    expect(settledStateOf(1, [approve(0, 'DEADLINE')])).toBe('PENDING');
  });

  it('never approves an approval with no steps', () => {
    expect(settledStateOf(0, [])).toBe('PENDING');
    expect(settledStateOf(0, [approve(0)])).toBe('PENDING');
  });

  it('counts the steps of a list, and none of anything else', () => {
    expect(stepCountOf([{ roles: ['a'] }, { roles: ['b'] }])).toBe(2);
    expect(stepCountOf({ roles: ['a'] })).toBe(0);
    expect(stepCountOf(null)).toBe(0);
  });
});

describe('decideApproval refusals before any read', () => {
  it('refuses an APPROVE naming no step, and a negative or fractional step (approval_step_out_of_range)', async () => {
    for (const step of [null, -1, 0.5]) {
      await expect(
        decideApproval(unreachable, SERVICE, { approvalId: APPROVAL, deciderId: DECIDER, verdict: 'APPROVE', reason: '', step })
      ).rejects.toEqual(new ApprovalDecisionRefusal('approval_step_out_of_range'));
    }
  });

  it('refuses ids that are not UUIDs as malformed input', async () => {
    await expect(
      decideApproval(unreachable, SERVICE, { approvalId: 'x', deciderId: DECIDER, verdict: 'REFUSE', reason: '', step: null })
    ).rejects.toBeInstanceOf(ApprovalDecisionInputError);
    await expect(
      decideApproval(unreachable, SERVICE, { approvalId: APPROVAL, deciderId: 'y', verdict: 'REFUSE', reason: '', step: null })
    ).rejects.toBeInstanceOf(ApprovalDecisionInputError);
  });

  it('refuses a user and an admin FORBIDDEN, and no principal UNAUTHENTICATED', async () => {
    const input = { approvalId: APPROVAL, deciderId: DECIDER, verdict: 'REFUSE' as const, reason: '', step: null };
    for (const principal of [
      { kind: 'user', sub: DECIDER, roles: [] },
      { kind: 'admin', sub: DECIDER, roles: ['admin'] },
    ] as BackendPrincipal[]) {
      await expect(decideApproval(unreachable, principal, input)).rejects.toMatchObject({
        extensions: { code: 'FORBIDDEN', reason: 'service_principal_only' },
      });
    }
    await expect(decideApproval(unreachable, null, input)).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } });
  });
});
