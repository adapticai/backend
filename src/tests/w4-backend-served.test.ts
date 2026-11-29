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
  facts: {
    ids: Record<string, string>;
    item2: Record<string, string>;
    item3: Record<string, string>;
    item4: Record<string, string>;
    item5: Record<string, string>;
    item6: Record<string, string>;
    accountFilterInputs: string[];
    txAfterUser: { shareClassId: string | null; holderAccountId: string | null } | null;
    classZ: number;
  };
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

  describe('item 3: holder accounts (AG-11)', () => {
    const ids = (name: string): string[] =>
      ((step(name).data?.holderAccounts as Array<{ id: string }> | undefined) ?? []).map((row) => row.id);
    const item3 = (): Record<string, string> => report.facts.item3;
    const total = (name: string): unknown => (step(name).data?.aggregateHolderAccount as { _count: { _all: number } } | undefined)?._count._all;

    it("serves every account on the register to the manager's members and to the office's all-entities member", () => {
      for (const who of ['pm', 'olga']) {
        expect(step(`accounts_${who}`).errors, who).toEqual([]);
        expect(ids(`accounts_${who}`), who).toEqual([item3().acc1, item3().acc2]);
        expect(total(`accountCount_${who}`), who).toBe(2);
      }
    });

    it("serves an office member only the accounts of the entities in their scope, and an auditor only the grant's entities", () => {
      expect(ids('accounts_lea')).toEqual([item3().acc1]);
      expect(step('account2_lea').data).toEqual({ holderAccount: null });
      expect(total('accountCount_lea')).toBe(1);
      expect(ids('accounts_aud')).toEqual([item3().acc2]);
      expect(step('account2_aud').data).toMatchObject({ holderAccount: { id: item3().acc2 } });
      expect(total('accountCount_aud')).toBe(1);
    });

    it('serves none to a role holder, an assignment to the fund, another organisation or no identity, from any root', () => {
      for (const who of ['role', 'assignee', 'outsider', 'anonymous']) {
        expect(ids(`accounts_${who}`), who).toEqual([]);
        expect(step(`account2_${who}`).data, who).toEqual({ holderAccount: null });
        expect(total(`accountCount_${who}`), who).toBe(0);
      }
    });

    it('never counts a hidden account through a fund or a share class _count', () => {
      expect(step('fundCount_pm').data).toMatchObject({ fund: { _count: { holderAccounts: 2 } } });
      expect(step('classCount_pm').data).toMatchObject({ shareClass: { _count: { holderAccounts: 1 } } });
      // The role holder reads the fund and its class (ROLE-03) but no account.
      expect(step('fundCount_role').data).toMatchObject({ fund: { id: item3().fund } });
      expect([null, 0]).toContain((step('fundCount_role').data?.fund as { _count: { holderAccounts: number } | null })._count?.holderAccounts ?? null);
      expect(step('classCount_role').data).toMatchObject({ shareClass: { id: item3().classA, _count: { holderAccounts: 0 } } });
      // An assignment reads the fund, not its register.
      expect([null, 0]).toContain((step('fundCount_assignee').data?.fund as { _count: { holderAccounts: number } | null })._count?.holderAccounts ?? null);
      // Fund reads are staged by TENANCY_SCOPING_MODE (shadow here), so another
      // organisation may read the fund row itself; never its accounts' count.
      for (const who of ['outsider', 'anonymous']) {
        const fund = step(`fundCount_${who}`).data?.fund as { _count: { holderAccounts: number } | null } | null;
        expect([null, 0], who).toContain(fund?._count?.holderAccounts ?? null);
      }
    });

    it("tests a relation filter only on rows the reader may see, and no other root's input can filter accounts", () => {
      expect(step('accountsByInvestorFilterLea').data).toEqual({ holderAccounts: [] });
      expect(report.facts.accountFilterInputs).toEqual([]);
    });

    it("keeps writes the service's, and reads an existing holding with no account as null", () => {
      expect(step('userCreatesAccount').codes).toEqual(['FORBIDDEN']);
      expect(step('holdingAccountNull').data).toMatchObject({ holding: { holderAccountId: null } });
    });
  });

  describe('item 4: office policy and authority (AG-15, AG-16)', () => {
    const counts = (name: string): number[] => {
      const data = step(name).data ?? {};
      return ['policyVersions', 'policyAllocationRanges', 'approvalMatrixRules', 'absences'].map(
        (root) => ((data[root] as unknown[] | undefined) ?? []).length
      );
    };

    it("serves the office's policy, ranges, rules and absences to its allocator roles and auditors", () => {
      for (const who of ['olga', 'lea', 'offaud', 'aud']) {
        expect(step(`governance_${who}`).errors, who).toEqual([]);
        expect(counts(`governance_${who}`), who).toEqual([1, 1, 1, 1]);
      }
      const [policy] = step('governance_olga').data?.policyVersions as Array<Record<string, unknown>>;
      expect(policy).toMatchObject({
        id: report.facts.item4.policy,
        objectives: ['preserve capital'],
        maxDrawdownPct: '12.5',
        principalThreshold: '1000000',
        currency: 'USD',
        allocationRanges: [{ assetClass: 'equity', minPct: '30', targetPct: '45', maxPct: '60' }],
      });
    });

    it("serves none to a plain member, the manager's members or another organisation", () => {
      for (const who of ['mem', 'pm', 'outsider']) {
        expect(step(`governance_${who}`).errors, who).toEqual([]);
        expect(counts(`governance_${who}`), who).toEqual([0, 0, 0, 0]);
      }
    });

    it('refuses an unauthenticated read', () => {
      expect(step('governance_anonymous').codes).toContain('UNAUTHENTICATED');
      expect(counts('governance_anonymous')).toEqual([0, 0, 0, 0]);
    });

    it("keeps writes the service's, and refuses even the service an update in place", () => {
      expect(step('userCreatesAbsence').codes).toEqual(['FORBIDDEN']);
      expect(step('serviceCreatesAbsence').errors).toEqual([]);
      expect(step('serviceCreatesAbsence').data).toMatchObject({ createOneAbsence: { officeId: report.facts.item4.office } });
      expect(step('serviceUpdatesPolicy').codes).toEqual(['BAD_USER_INPUT']);
      expect(step('serviceUpdatesPolicy').served).toEqual([{ code: 'BAD_USER_INPUT', reason: 'office_policy_version_immutable' }]);
    });
  });

  describe('the Wave 5 writers can set every new column through the generated writes', () => {
    it('books a holding to a class and an account, and opens an account in a class', () => {
      expect(step('serviceBooksHolding').errors).toEqual([]);
      expect(step('serviceBooksHolding').data).toMatchObject({
        updateOneHolding: { shareClassId: report.facts.item3.classA, holderAccountId: report.facts.item3.acc1 },
      });
      expect(step('serviceOpensClassAccount').errors).toEqual([]);
      expect(step('serviceOpensClassAccount').data).toMatchObject({ createOneHolderAccount: { shareClassId: report.facts.item3.classA, status: 'PENDING' } });
    });
  });

  describe('item 5: proposals (AG-18)', () => {
    const ids = (name: string): string[] => ((step(name).data?.proposals as Array<{ id: string }> | undefined) ?? []).map((row) => row.id);
    const total = (name: string): unknown => (step(name).data?.aggregateProposal as { _count: { _all: number } } | undefined)?._count._all;
    const p = (): Record<string, string> => report.facts.item5;

    it("serves every proposal of the office to a member who sees all its entities", () => {
      expect(step('proposals_olga').errors).toEqual([]);
      expect(ids('proposals_olga')).toEqual([p().p1, p().p2, p().p0]);
      expect(total('proposals_olga')).toBe(3);
      const [first] = step('proposals_olga').data?.proposals as Array<Record<string, unknown>>;
      expect(first).toMatchObject({ fromAmount: '250000', toAmount: '250000', currency: 'USD', status: 'NEW', clauses: ['hold 12m'] });
    });

    it("serves a listed member and an auditor only the proposals of their entities, none naming no entity", () => {
      expect(ids('proposals_lea')).toEqual([p().p1]);
      expect(total('proposals_lea')).toBe(1);
      expect(step('proposalByIdLea').data).toEqual({ proposal: null });
      expect(ids('proposals_aud')).toEqual([p().p2]);
    });

    it("serves none to a member with no entity scope, the manager's members, another organisation or no identity", () => {
      for (const who of ['mem', 'pm', 'outsider']) {
        expect(step(`proposals_${who}`).errors, who).toEqual([]);
        expect(ids(`proposals_${who}`), who).toEqual([]);
        expect(total(`proposals_${who}`), who).toBe(0);
      }
      expect(step('proposals_anonymous').codes).toContain('UNAUTHENTICATED');
    });

    it("keeps writes the service's, and names the currency refusal", () => {
      expect(step('userCreatesProposal').codes).toEqual(['FORBIDDEN']);
      expect(step('serviceProposalNoCurrency').served).toEqual([{ code: 'BAD_USER_INPUT', reason: 'proposal_currency' }]);
    });
  });

  describe('item 6: cash balances (AG-32) and the office pause (AG-37)', () => {
    const cash = (name: string): string[] => ((step(name).data?.cashBalances as Array<{ id: string }> | undefined) ?? []).map((row) => row.id);
    const pauses = (name: string): number => ((step(name).data?.officePauses as unknown[] | undefined) ?? []).length;
    const c = (): Record<string, string> => report.facts.item6;

    it("serves an entity's cash within the reader's entity scope in its office", () => {
      expect(step('cash_olga').errors).toEqual([]);
      expect(cash('cash_olga')).toEqual([c().cash1, c().cash2]);
      const [usd] = step('cash_olga').data?.cashBalances as Array<Record<string, unknown>>;
      expect(usd).toMatchObject({ currency: 'USD', amount: '1200000.5', source: 'BANK_FEED' });
      expect(cash('cash_lea')).toEqual([c().cash1]);
      expect(cash('cash_aud')).toEqual([c().cash2]);
    });

    it("never serves an entity's cash to the manager whose register it is on, a member with no entity scope, another organisation or no identity", () => {
      for (const who of ['pm', 'mem', 'outsider']) {
        expect(step(`cash_${who}`).errors, who).toEqual([]);
        expect(cash(`cash_${who}`), who).toEqual([]);
      }
      expect(step('cash_anonymous').codes).toContain('UNAUTHENTICATED');
    });

    it("serves the office pause to its allocator roles and auditors only", () => {
      for (const who of ['olga', 'lea', 'aud', 'offaud']) expect(pauses(`cash_${who}`), who).toBe(1);
      for (const who of ['mem', 'pm', 'outsider']) expect(pauses(`cash_${who}`), who).toBe(0);
    });

    it("keeps writes the service's, and names a second active pause", () => {
      expect(step('userPauses').codes).toEqual(['FORBIDDEN']);
      expect(step('serviceSecondPause').served).toEqual([{ code: 'BAD_USER_INPUT', reason: 'office_pause_active' }]);
    });
  });

  describe('counts of root-scoped records from another row', () => {
    it("refuses a member's count of the office's policy, rules and absences, and serves the service's", () => {
      expect(step('officeCountMember').codes).toContain('FORBIDDEN');
      expect(step('officeCountMember').data).toMatchObject({ organization: { _count: null } });
      expect(step('officeCountService').errors).toEqual([]);
      expect(step('officeCountService').data).toMatchObject({ organization: { _count: { policyVersions: 1, absences: 2, approvalMatrixRules: 1 } } });
    });

    it("refuses counts of approvals, share classes, terms and freezes, and leaves an entity's records counted as before", () => {
      expect(step('managerApprovalCountPm').codes).toContain('FORBIDDEN');
      expect(step('fundClassCountPm').codes).toContain('FORBIDDEN');
      expect(step('fundHoldingCountPm').errors).toEqual([]);
      expect(step('fundHoldingCountPm').data).toMatchObject({ fund: { _count: { holdings: expect.any(Number) } } });
    });
  });

  describe('item 3: an account of an entity no office owns, and user writes through the new relations', () => {
    it("serves it to the fund organisation's members only", () => {
      expect(step('accountLegacy_pm').data).toMatchObject({ holderAccount: { id: report.facts.item3.accLegacy } });
      for (const who of ['outsider', 'role', 'anonymous']) expect(step(`accountLegacy_${who}`).data, who).toEqual({ holderAccount: null });
    });

    it("refuses a user's nested create of a class or an account in every mode, and writes none", () => {
      for (const name of ['classCreate', 'accountCreate']) {
        expect(step(`userTx_${name}`).codes, name).toEqual(['FORBIDDEN']);
        expect(step(`userTxEnforce_${name}`).codes, name).toEqual(['FORBIDDEN']);
      }
      expect(report.facts.classZ).toBe(0);
    });

    it("refuses a user's connect of a class or an account under enforcement; under shadow it is the transaction's staged rule", () => {
      for (const name of ['classConnect', 'accountConnect']) {
        expect(step(`userTxEnforce_${name}`).codes, name).toEqual(['FORBIDDEN']);
      }
      // MUTATION_AUTH_MODE unset is shadow: InvestorTransaction had live user
      // writers before the guard, so its writes (and the parent-side connect,
      // which writes only the transaction row) are logged, not refused.
      expect(step('userTx_classConnect').codes).toEqual([]);
    });
  });
});
