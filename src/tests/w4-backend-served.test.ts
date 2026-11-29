import { beforeAll, describe, expect, it } from 'vitest';
import { runTsNodeHarness } from '../middleware/__tests__/ts-node-harness';

/**
 * The Wave 4 backend surface on the served schema
 * (`w4-backend-served.harness.ts`): `decideApproval` is the service's alone,
 * it settles in the decision's transaction, and every refusal (its own and
 * the generated writes') carries its invariant in `extensions.reason`, which
 * the production error sanitizer keeps.
 */

interface StepResult {
  data: Record<string, unknown> | null;
  errors: string[];
  codes: string[];
  reasons: Array<string | null>;
  served: Array<Record<string, unknown> | undefined>;
}
interface Report {
  steps: Record<string, StepResult>;
  facts: { ids: Record<string, string> };
}

const DATABASE_URL = process.env.W4_SERVED_DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    'No database for this suite: scripts/test-db/global-setup.ts provisions one on every run.'
  );
}
const HARNESS_TIMEOUT_MS = 300_000;

describe('Wave 4 backend on the served schema', () => {
  let report: Report;
  const step = (name: string): StepResult => {
    const found = report.steps[name];
    if (!found) throw new Error(`no step ${name}`);
    return found;
  };
  const refused = (name: string, reason: string): void => {
    expect(step(name).codes, name).toEqual(['BAD_USER_INPUT']);
    expect(step(name).reasons, name).toEqual([reason]);
    expect(step(name).served, name).toEqual([
      { code: 'BAD_USER_INPUT', reason },
    ]);
  };

  beforeAll(async () => {
    report = await runTsNodeHarness<Report>(
      'src/tests/w4-backend-served.harness.ts',
      HARNESS_TIMEOUT_MS
    );
  }, HARNESS_TIMEOUT_MS + 30_000);

  describe('decideApproval: who may call it', () => {
    it('refuses a user token FORBIDDEN', () => {
      expect(step('userDecides').codes).toEqual(['FORBIDDEN']);
      expect(step('userDecides').data).toBeNull();
    });

    it('refuses an admin token FORBIDDEN (the decider is an argument)', () => {
      expect(step('adminDecides').codes).toEqual(['FORBIDDEN']);
    });

    it('refuses no token UNAUTHENTICATED', () => {
      expect(step('anonymousDecides').codes).toEqual(['UNAUTHENTICATED']);
    });

    it('writes nothing for a refused caller', () => {
      expect(step('afterRefusedCallers').data).toMatchObject({
        approval: { state: 'PENDING', decisions: [] },
      });
    });
  });

  describe('decideApproval: the service', () => {
    it('settles a one-step approval APPROVED in the decision, and answers the frozen shape', () => {
      expect(step('approveOne').errors).toEqual([]);
      const result = step('approveOne').data?.decideApproval as Record<
        string,
        Record<string, unknown> | boolean
      >;
      expect(result.settled).toBe(true);
      expect(result.approval).toMatchObject({
        id: report.facts.ids.one,
        state: 'APPROVED',
      });
      expect((result.approval as Record<string, unknown>).decidedAt).toEqual(
        expect.any(String)
      );
      expect(result.decision).toMatchObject({
        step: 0,
        verdict: 'APPROVE',
        id: expect.any(String),
        at: expect.any(String),
      });
      expect(step('readOne').data).toMatchObject({
        approval: {
          state: 'APPROVED',
          decisions: [{ verdict: 'APPROVE', step: 0, source: 'PERSON' }],
        },
      });
    });

    it('leaves a two-step approval PENDING after its first step, refuses a second holder of that step, and settles on the last', () => {
      expect(step('twoStep0').data).toMatchObject({
        decideApproval: {
          settled: false,
          approval: { state: 'PENDING', decidedAt: null },
        },
      });
      refused('twoStep0Again', 'approval_step_decided');
      expect(step('twoStep1').data).toMatchObject({
        decideApproval: { settled: true, approval: { state: 'APPROVED' } },
      });
      expect(step('readTwo').data).toMatchObject({
        approval: { state: 'APPROVED', decisions: [{ step: 0 }, { step: 1 }] },
      });
    });

    it('answers each refusal BAD_USER_INPUT with its invariant, kept by the production sanitizer', () => {
      refused('requesterDecides', 'approval_requester_decides');
      refused('approveNoStep', 'approval_step_out_of_range');
      refused('approveOutOfRange', 'approval_step_out_of_range');
      refused('decideDecided', 'approval_not_pending');
      refused('unknownApproval', 'approval_not_found');
    });

    it('answers a malformed id BAD_USER_INPUT with no invariant', () => {
      expect(step('malformedApproval').codes).toEqual(['BAD_USER_INPUT']);
      expect(step('malformedApproval').reasons).toEqual([null]);
    });
  });

  describe('the generated writes keep working and meet the new invariants by name', () => {
    it('records a decision with and without a step', () => {
      expect(step('legacyApprove').errors).toEqual([]);
      expect(step('legacyApprove').data).toMatchObject({
        createOneApprovalDecision: { step: null },
      });
      expect(step('legacyRefuse').errors).toEqual([]);
      expect(step('legacyRefuse').data).toMatchObject({
        createOneApprovalDecision: { step: 0 },
      });
    });

    it('refuses an APPROVED settle over a refusal (approval_refused_exists) and takes the REFUSED settle', () => {
      refused('legacySettleApproved', 'approval_refused_exists');
      expect(step('legacySettleRefused').errors).toEqual([]);
      expect(step('readLegacy').data).toMatchObject({
        approval: { state: 'REFUSED' },
      });
    });

    it('refuses a second APPROVE of one step and a step outside need', () => {
      expect(step('legacyStep0').errors).toEqual([]);
      refused('legacyStep0Again', 'approval_step_decided');
      refused('legacyStepOut', 'approval_step_out_of_range');
      expect(step('readThree').data).toMatchObject({
        approval: { state: 'PENDING', decisions: [{ step: 0 }] },
      });
    });

    it('still refuses a user token on the generated decision write', () => {
      expect(step('userCreatesDecision').codes).toEqual(['FORBIDDEN']);
    });
  });
});
