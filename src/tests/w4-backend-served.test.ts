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
  facts: { ids: Record<string, string>; item2: Record<string, string> };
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

  describe('item 2: share classes and fund terms (AG-12, AG-19, GAP-MO-FND-05)', () => {
    const fundOf = (name: string, root: string): string[] =>
      ((step(name).data?.[root] as Array<{ fundId: string }> | undefined) ?? []).map((row) => row.fundId);
    const item2 = (): Record<string, string> => report.facts.item2;

    it("serves the fund's classes and terms to its organisation's members", () => {
      for (const who of ['owner', 'pm']) {
        expect(step(`classes_${who}`).errors, who).toEqual([]);
        expect(fundOf(`classes_${who}`, 'shareClasses'), who).toEqual([item2().fund]);
        expect(fundOf(`terms_${who}`, 'fundTermsVersions'), who).toEqual([item2().fund, item2().fund]);
      }
    });

    it('serves them to an in-force role holder (ROLE-03), read-only', () => {
      expect(fundOf('classes_role', 'shareClasses')).toEqual([item2().fund]);
      expect(fundOf('terms_role', 'fundTermsVersions')).toEqual([item2().fund, item2().fund]);
    });

    it('serves none to an ended role, an assignment to the fund alone, or another organisation', () => {
      for (const who of ['ended', 'assignee']) {
        expect(step(`classes_${who}`).errors, who).toEqual([]);
        expect(fundOf(`classes_${who}`, 'shareClasses'), who).toEqual([]);
        expect(fundOf(`terms_${who}`, 'fundTermsVersions'), who).toEqual([]);
      }
      // The other organisation's owner reads its own fund's rows only.
      expect(fundOf('classes_outsider', 'shareClasses')).toEqual([item2().otherFund]);
      expect(fundOf('terms_outsider', 'fundTermsVersions')).toEqual([item2().otherFund]);
      expect(step('classByIdOutsider').data).toEqual({ shareClass: null });
      expect(step('classCountOutsider').data).toEqual({ aggregateShareClass: { _count: { _all: 1 } } });
    });

    it('refuses an unauthenticated read', () => {
      expect(step('classes_anonymous').codes).toEqual(['UNAUTHENTICATED']);
      expect(step('terms_anonymous').codes).toEqual(['UNAUTHENTICATED']);
    });

    it('serves money as decimal strings and an unrecorded value as null', () => {
      const [cls] = step('classes_owner').data?.shareClasses as Array<Record<string, unknown>>;
      expect(cls).toMatchObject({ code: 'A', currency: 'USD', status: 'OPEN', nav: '101.2500000001', managementFeeBps: 150, minInitial: '100000' });
      const terms = step('terms_owner').data?.fundTermsVersions as Array<Record<string, unknown>>;
      expect(terms[0]).toMatchObject({ shareClassId: null, version: 1, dealingFrequency: 'MONTHLY', cutOffLocalTime: '17:00', noticeDays: 30, gate: '0.25', dealingWeekday: null });
    });

    it("keeps every write the service's: a member is refused, the service writes", () => {
      expect(step('userCreatesClass').codes).toEqual(['FORBIDDEN']);
      expect(step('userUpdatesTerms').codes).toEqual(['FORBIDDEN']);
      expect(step('serviceCreatesClass').errors).toEqual([]);
      expect(step('serviceCreatesClass').data).toMatchObject({ createOneShareClass: { code: 'I', status: 'OPEN' } });
    });

    it('reads an existing holding with no class, and a fund with no stage, as null', () => {
      expect(step('holdingClassNull').data).toMatchObject({ holding: { id: item2().legacyHolding, shareClassId: null } });
      expect(step('fundStageNull').data).toMatchObject({ fund: { id: item2().fund, stage: null } });
    });
  });
});
