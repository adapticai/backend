import { beforeAll, describe, expect, it } from 'vitest';
import { runTsNodeHarness } from '../middleware/__tests__/ts-node-harness';

/**
 * Wave 3 backend on the served schema, against the database
 * scripts/test-db/global-setup.ts provisions (`w3-backend-scope.harness.ts`
 * has the cast): the audit entry's organisation and investor through the real
 * Apollo pipeline (GAP-MO-REC-04, AG-27), the office entity scope on relation
 * reads and counts (the three investor leaks), the organisation read for a
 * workspace-role holder (GAP-MO-ROLE-03), the approvals model (GAP-MO-DEC-01,
 * AG-17) and a fund's dealing state (GAP-MO-FND-03). Every staged mode is at
 * its default (shadow) except where a step says enforce.
 */

interface StepResult {
  data: Record<string, unknown> | null;
  errors: string[];
  codes: string[];
}

interface Report {
  steps: Record<string, StepResult>;
  facts: {
    ids: Record<
      | 'manager'
      | 'office'
      | 'fund'
      | 'other'
      | 'inv1'
      | 'inv2'
      | 'legacy'
      | 'h1'
      | 'h2'
      | 'hLegacy',
      string
    >;
    auditRows: Array<{
      modelName: string;
      operationName: string;
      organizationId: string | null;
      investorId: string | null;
    }>;
    aliasRows: Array<{ modelName: string; recordId: string; organizationId: string | null; investorId: string | null }>;
    decisionAuditRows: Array<{ organizationId: string | null; investorId: string | null }>;
    malloryAuditRows: number;
    auditWhereReach: string[];
    afterOvaWrites: { organization: string; fund: string | null };
    approvals: Record<
      | 'strategy'
      | 'fund'
      | 'organisation'
      | 'officeOpen'
      | 'officeEntity2'
      | 'officeEntity1',
      string
    >;
    rawInvariants: Record<
      'requester' | 'duplicate' | 'expired' | 'rewrite' | 'secondDeadline',
      string
    >;
    storedAmount: string | null;
    secondActiveFreeze: string;
    permanence: Record<string, string>;
    bench: {
      funds: number;
      listStatements: number;
      listMsP50: number;
      counts: number[];
      writeMsP50: number;
      writeMsP95: number;
      tenancyMsP50: number;
      tenancyMsP95: number;
      tenancyStatementsMax: number;
      tenancyStatementsTotal: number;
      writeRuns: number;
    };
    organisationCascade: string;
    cascadeLeft: number;
  };
}

const DATABASE_URL = process.env.W3_IT_DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    'No database for this suite: scripts/test-db/global-setup.ts provisions one on every run.'
  );
}
// Generous: a loaded machine or a hosted runner takes several times a quiet run's 30 s.
const HARNESS_TIMEOUT_MS = 600_000;

const rows = (
  step: StepResult,
  field: string
): Array<Record<string, unknown>> =>
  ((step.data?.[field] ?? []) as Array<Record<string, unknown>>) ?? [];
const ids = (step: StepResult, field: string): string[] =>
  rows(step, field).map((row) => String(row.id));
const firstCount = (
  step: StepResult,
  root: string,
  relation: string
): unknown =>
  (rows(step, root)[0]?._count as Record<string, unknown> | undefined)?.[
    relation
  ];

describe('Wave 3 backend on the served schema', () => {
  let report: Report;

  beforeAll(async () => {
    report = await runTsNodeHarness<Report>(
      'src/tests/w3-backend-scope.harness.ts',
      HARNESS_TIMEOUT_MS
    );
  }, HARNESS_TIMEOUT_MS + 30_000);

  describe('the audit entry names its organisation and investor (GAP-MO-REC-04, AG-27)', () => {
    it("sets organizationId from the mutated record: a fund's own, an office entity's office, a holding's fund's; investorId from the entity", () => {
      const { manager, office, inv1 } = report.facts.ids;
      for (const key of [
        'audit.fund',
        'audit.investor',
        'audit.holding',
        'audit.many',
      ]) {
        expect(report.steps[key].errors, key).toEqual([]);
      }
      expect(report.facts.auditRows).toEqual([
        {
          modelName: 'Fund',
          operationName: 'updateOneFund',
          organizationId: manager,
          investorId: null,
        },
        {
          modelName: 'Investor',
          operationName: 'updateOneInvestor',
          organizationId: office,
          investorId: inv1,
        },
        {
          modelName: 'Holding',
          operationName: 'updateOneHolding',
          organizationId: manager,
          investorId: inv1,
        },
        // A multi-row write names no record, so its organisation is unknown, never guessed.
        {
          modelName: 'Fund',
          operationName: 'updateManyFund',
          organizationId: null,
          investorId: null,
        },
      ]);
    });

    it('never takes an aliased response key for the record or its organisation', () => {
      const { manager, fund } = report.facts.ids;
      for (const key of ['audit.aliasUuid', 'audit.aliasText', 'audit.aliasId']) {
        expect(report.steps[key].errors, key).toEqual([]);
      }
      expect(report.facts.aliasRows).toEqual([
        // `organizationId: id` does not stamp the fund's id as the organisation.
        { modelName: 'Fund', recordId: fund, organizationId: manager, investorId: null },
        // `organizationId: name` neither forges a value nor loses the entry.
        { modelName: 'Fund', recordId: fund, organizationId: manager, investorId: null },
        // `id: fundId` is not taken as the holding's id: the record is unknown, not wrong.
        { modelName: 'Holding', recordId: 'unknown', organizationId: null, investorId: null },
      ]);
    });

    it("names a decision's organisation and investor through its approval, one hop", () => {
      expect(report.steps['audit.decision'].errors).toEqual([]);
      // The approval names entity 2 by a bare investorId column (no foreign key).
      expect(report.facts.decisionAuditRows).toEqual([{ organizationId: report.facts.ids.office, investorId: report.facts.ids.inv2 }]);
    });

    it('serves AuditLogWhereInput filters on both columns', () => {
      const step = report.steps['audit.filter'];
      expect(step.errors).toEqual([]);
      expect(rows(step, 'byOrg').map((row) => row.modelName)).toEqual([
        'Fund',
        'Holding',
      ]);
      expect(rows(step, 'byInvestor').map((row) => row.modelName)).toEqual([
        'Investor',
        'Holding',
      ]);
    });

    it('refuses a user-authored entry that sets either column, in every mode, and keeps a plain one', () => {
      expect(report.steps['audit.userSetsOrganization'].codes).toEqual([
        'FORBIDDEN',
      ]);
      expect(report.steps['audit.userSetsInvestor'].codes).toEqual([
        'FORBIDDEN',
      ]);
      expect(report.steps['audit.userPlain'].errors).toEqual([]);
      expect(report.facts.malloryAuditRows).toBe(1);
    });

    it('takes the columns as a filter only at the audit roots: no other field reaches AuditLogWhereInput', () => {
      expect(report.facts.auditWhereReach).toEqual([
        'Mutation.deleteManyAuditLog',
        'Mutation.deleteOneAuditLog',
        'Mutation.updateManyAuditLog',
        'Mutation.updateOneAuditLog',
        'Mutation.upsertOneAuditLog',
        'Query.aggregateAuditLog',
        'Query.auditLog',
        'Query.auditLogs',
        'Query.findFirstAuditLog',
        'Query.findFirstAuditLogOrThrow',
        'Query.getAuditLog',
        'Query.groupByAuditLog',
      ]);
    });
  });

  describe('the office entity scope on relation counts and reads (the three investor leaks)', () => {
    it("(a) counts an organisation's investors, and a fund's holdings, only as far as the reader sees them", () => {
      const expected: Record<string, [number, number]> = {
        // Lea sees entity 1 and the legacy investor; entity 2 is hidden from her.
        lea: [2, 2],
        mallory: [1, 1],
        anonymous: [1, 1],
        owen: [3, 3],
        service: [3, 3],
      };
      for (const [who, [investors, holdings]] of Object.entries(expected)) {
        const step = report.steps[`count.${who}`];
        expect(step.errors, who).toEqual([]);
        expect(firstCount(step, 'organizations', 'investors'), who).toBe(
          investors
        );
        expect(firstCount(step, 'funds', 'holdings'), who).toBe(holdings);
      }
    });

    it("(b, c) serves a fund's holdings only within the reader's entity scope, so no hidden investorId and no null investor error", () => {
      const { h1, h2, hLegacy, inv1, legacy } = report.facts.ids;
      const holdings = (who: string): Array<Record<string, unknown>> => {
        const step = report.steps[`fundHoldings.${who}`];
        expect(step.errors, who).toEqual([]);
        return (rows(step, 'funds')[0]?.holdings ?? []) as Array<
          Record<string, unknown>
        >;
      };
      // A FundAssignment-only reader sees no office entity: only the legacy holding.
      expect(holdings('asa')).toEqual([
        { id: hLegacy, investorId: legacy, investor: { id: legacy } },
      ]);
      expect(
        holdings('lea')
          .map((h) => h.id)
          .sort()
      ).toEqual([h1, hLegacy].sort());
      expect(
        holdings('lea').every(
          (h) => (h.investor as { id: string } | null)?.id === h.investorId
        )
      ).toBe(true);
      expect(holdings('lea').map((h) => h.investorId)).toContain(inv1);
      expect(
        holdings('owen')
          .map((h) => h.id)
          .sort()
      ).toEqual([h1, h2, hLegacy].sort());
      expect(
        holdings('service')
          .map((h) => h.id)
          .sort()
      ).toEqual([h1, h2, hLegacy].sort());
    });

    it('tests a relation filter only against the entities the reader may see, at every depth, and refuses ordering by their count', () => {
      const { fund, inv1 } = report.facts.ids;
      const lea = (key: string): string[] => {
        const step = report.steps[`filter.${key}.lea`];
        expect(step.errors, key).toEqual([]);
        return ids(step, 'funds');
      };
      const service = (key: string): string[] => ids(report.steps[`filter.${key}.service`], 'funds');
      // The hidden entity matches nothing for Lea, whatever the operator.
      expect(lea('someHidden')).toEqual([]);
      expect(lea('noneHidden')).toEqual([fund]);
      expect(lea('everyNotHidden')).toEqual([fund]);
      // What Lea may see answers as before (and as the service reads it).
      expect(lea('someVisible')).toEqual([fund]);
      expect(lea('someLegacy')).toEqual([fund]);
      expect(lea('noneVisible')).toEqual([]);
      expect(lea('everyNotVisible')).toEqual([]);
      // The service reads every row, the hidden entity included.
      expect(service('someHidden')).toEqual([fund]);
      expect(service('noneHidden')).toEqual([]);
      expect(service('everyNotHidden')).toEqual([]);
      const roundTrip = report.steps['filter.roundTrip.lea'];
      expect(roundTrip.errors).toEqual([]);
      expect(ids(roundTrip, 'investors')).toEqual([]);
      expect(inv1).toBeTruthy();
      expect(report.steps['filter.orderByCount.lea'].codes).toEqual(['FORBIDDEN']);
    });

    it('(d) under enforcement, an in-force workspace role alone reads the organisation and its funds, read-only', () => {
      const { manager, fund, other } = report.facts.ids;
      const ova = report.steps['orgRead.ova'];
      expect(ova.errors).toEqual([]);
      expect(ids(ova, 'organizations')).toEqual([manager]);
      expect(ids(ova, 'funds').sort()).toEqual([fund, other].sort());
      // Only the organisation and its funds: not its memberships.
      expect(ids(ova, 'orgMemberships')).toEqual([]);
      for (const who of ['exa', 'mallory']) {
        const step = report.steps[`orgRead.${who}`];
        expect(ids(step, 'organizations'), who).toEqual([]);
        expect(ids(step, 'funds'), who).toEqual([]);
      }
      expect(ids(report.steps['orgRead.owen'], 'organizations')).toEqual([
        manager,
      ]);
      // No write authority comes with the read.
      expect(report.steps['orgWrite.ova'].errors.length).toBeGreaterThan(0);
      expect(report.steps['fundWrite.ova'].errors.length).toBeGreaterThan(0);
      expect(report.facts.afterOvaWrites.organization).not.toBe('taken');
      expect(report.facts.afterOvaWrites.fund).not.toBe('taken');
    });
  });

  describe('below an organisation or fund row the reader is not a member of', () => {
    type Deep = Record<string, unknown>;
    const first = (step: StepResult, field: string): Deep => rows(step, field)[0] as Deep;

    it("under enforcement, a role holder reads the organisation and its funds list, and none of its people, investors, fund assignments, holdings or counts", () => {
      const step = report.steps['deepOrg.ova'];
      expect(step.errors).toEqual([]);
      const org = first(step, 'organizations');
      expect(org.members).toEqual([]);
      expect(org.investors).toEqual([]);
      expect(org._count).toBeNull();
      const funds = org.funds as Deep[];
      expect(funds.map((f) => f.id).sort()).toEqual([report.facts.ids.fund, report.facts.ids.other].sort());
      for (const f of funds) {
        expect(f).toMatchObject({ assignments: [], holdings: [], _count: null, manager: null });
      }
    });

    it("under enforcement, a fund's assignee reads its organisation's row and only the funds they could read at the root", () => {
      const step = report.steps['deepFund.asa'];
      expect(step.errors).toEqual([]);
      const fund = first(step, 'funds');
      expect((fund.assignments as Deep[]).length).toBe(1);
      expect(fund.organization).toEqual({
        id: report.facts.ids.manager,
        members: [],
        investors: [],
        funds: [{ id: report.facts.ids.fund }],
        _count: null,
      });
    });

    it("serves a member everything below their own organisation and fund, and shadow serves what it served before", () => {
      const owen = first(report.steps['deepOrg.owen'], 'organizations');
      expect((owen.members as Deep[]).length).toBe(3);
      expect((owen.investors as Deep[]).length).toBe(3);
      expect(owen._count).toEqual({ investors: 3, members: 3 });
      expect((owen.funds as Deep[]).length).toBe(2);
      const owenFund = first(report.steps['deepFund.owen'], 'funds').organization as Deep;
      expect((owenFund.members as Deep[]).length).toBe(3);
      expect((owenFund.funds as Deep[]).length).toBe(2);
      const ovaShadow = first(report.steps['deepOrg.ova.shadow'], 'organizations');
      expect((ovaShadow.members as Deep[]).length).toBe(3);
      const asaShadow = first(report.steps['deepFund.asa.shadow'], 'funds').organization as Deep;
      expect((asaShadow.funds as Deep[]).length).toBe(2);
    });
  });

  describe('the cost of the scoped recount and the audit tenancy reads', () => {
    it("recounts a list's scoped relation counts in one statement, not one per row, with each count exact", () => {
      const { bench } = report.facts;
      process.stdout.write(`[w3-backend bench] ${JSON.stringify(bench)}\n`);
      // Lea sees the legacy holding of each fund, never entity 2's.
      expect(bench.counts).toEqual(Array.from({ length: bench.funds }, () => 1));
      // The root read, the office scope and one recount statement for every row (Prisma
      // batches a turn's findUnique calls): a constant, far below one per fund.
      expect(bench.listStatements).toBeLessThan(12);
      // An audited single-row write adds at most a record read and its fund's.
      // A Holding's: the record, then its fund. Two per write, every write.
      expect(bench.tenancyStatementsTotal).toBe(2 * bench.writeRuns);
    });
  });

  describe('one approvals model (GAP-MO-DEC-01, AG-17)', () => {
    it('keeps the amount as an exact decimal and refuses an amount without a currency', () => {
      expect(
        report.steps['approval.create.strategy'].data?.createOneApproval
      ).toMatchObject({
        amount: '1234567.0123456789',
        currency: 'USD',
        state: 'PENDING',
      });
      expect(report.facts.storedAmount).toBe('1234567.0123456789');
      expect(report.steps['approval.amountCurrencyMismatch'].codes).toEqual(['BAD_USER_INPUT']);
      expect(report.steps['approval.amountCurrencyMismatch'].errors).toEqual(['Refused: approval_amount_currency']);
    });

    it('never lets the requester decide, takes one decision per person, and none after the approval is decided or expired', () => {
      const refused = (key: string): string => {
        expect(report.steps[key].codes, key).toEqual(['BAD_USER_INPUT']);
        return report.steps[key].errors.join(' ');
      };
      expect(refused('decide.requester')).toBe('Refused: approval_requester_decides');
      expect(report.steps['decide.owen'].errors).toEqual([]);
      expect(refused('decide.owenAgain')).toBe('Refused: approval_decided_by_user');
      expect(report.steps['approval.decide'].errors).toEqual([]);
      expect(refused('decide.afterDecided')).toBe('Refused: approval_not_pending');
      expect(refused('approval.reopen')).toBe('Refused: approval_final');
      // Below the API too: the database refuses every writer, the service's raw client included.
      expect(report.facts.rawInvariants).toEqual({
        requester: 'approval_requester_decides',
        duplicate: 'Unique constraint failed',
        expired: 'approval_not_pending',
        rewrite: 'approval_decision_immutable',
        secondDeadline: 'Unique constraint failed',
      });
    });

    it("holds a decision and a decided approval's terms against every writer, and lets only the deadline decide once it has passed", () => {
      expect(report.facts.permanence).toEqual({
        deleteDecision: 'approval_decision_immutable',
        deleteDecided: 'approval_final',
        decidedAmount: 'approval_final',
        decidedWorkspace: 'approval_final',
        decidedTouch: 'ok',
        termsAfterDecision: 'approval_terms_decided',
        assigneesAfterDecision: 'ok',
        termsBeforeDecision: 'ok',
        personPastDeadline: 'approval_expired',
        deadlinePastDeadline: 'ok',
        personBeforeDeadline: 'ok',
        deadlineBeforeDeadline: 'approval_deadline_not_reached',
        deletePending: 'ok',
      });
      expect(report.facts.storedAmount).toBe('1234567.0123456789');
      expect(report.facts.organisationCascade).toBe('ok');
      expect(report.facts.cascadeLeft).toBe(0);
    });

    it('holds every generated approval write to the service, in every mode', () => {
      expect(report.steps['approval.userCreate'].codes).toEqual(['FORBIDDEN']);
      expect(report.steps['decide.userWrites'].codes).toEqual(['FORBIDDEN']);
    });

    it("serves each reader only the approvals of the workspaces they hold in each organisation, and an office's within the entity scope", () => {
      const { strategy, fund, organisation, officeOpen, officeEntity1 } =
        report.facts.approvals;
      const seen = (who: string): string[] => {
        const step = report.steps[`approvals.${who}`];
        expect(step.errors, who).toEqual([]);
        return ids(step, 'approvals').sort();
      };
      expect(seen('owen')).toEqual([strategy, fund, organisation].sort());
      expect(seen('pat')).toEqual([strategy]);
      expect(seen('cora')).toEqual([fund]);
      expect(seen('ova')).toEqual([strategy]);
      expect(seen('exa')).toEqual([]);
      expect(seen('lea')).toEqual([officeOpen, officeEntity1].sort());
      expect(seen('asa')).toEqual([]);
      expect(seen('mallory')).toEqual([]);
      expect(report.steps['approvals.anonymous'].codes).toContain(
        'UNAUTHENTICATED'
      );
      // Decisions are read through their approval.
      const decisionApprovals = (who: string): string[] =>
        rows(report.steps[`approvals.${who}`], 'approvalDecisions').map((row) =>
          String(row.approvalId)
        );
      expect(decisionApprovals('pat').every((id) => id === strategy)).toBe(
        true
      );
      expect(decisionApprovals('cora').every((id) => id === fund)).toBe(true);
      expect(decisionApprovals('mallory')).toEqual([]);
    });
  });

  describe("a fund's dealing state (GAP-MO-FND-03)", () => {
    it('reads a fund with no row as unmeasured (null), never NORMAL', () => {
      expect(report.steps['dealing.before.owen'].errors).toEqual([]);
      expect(report.steps['dealing.before.owen'].data).toEqual({
        fundDealingState: null,
        holderFreezes: [],
      });
      expect(report.steps['dealing.other.owen'].data).toEqual({
        fundDealingState: null,
        holderFreezes: [],
      });
    });

    it("serves the state and freezes to the fund organisation's members only", () => {
      const { fund, inv1 } = report.facts.ids;
      expect(report.steps['dealing.serviceWrite'].errors).toEqual([]);
      for (const who of ['owen', 'pat']) {
        const step = report.steps[`dealing.${who}`];
        expect(step.errors, who).toEqual([]);
        expect(step.data?.fundDealingState, who).toEqual({
          fundId: fund,
          state: 'HALTED',
          reason: 'halt',
        });
        expect(
          rows(step, 'holderFreezes').map((row) => row.investorId),
          who
        ).toEqual([inv1]);
      }
      // A fund assignment alone, another organisation's member, a stranger: nothing.
      for (const who of ['asa', 'lea', 'mallory']) {
        expect(report.steps[`dealing.${who}`].data, who).toEqual({
          fundDealingState: null,
          holderFreezes: [],
        });
      }
      expect(report.steps['dealing.anonymous'].codes).toEqual([
        'UNAUTHENTICATED',
        'UNAUTHENTICATED',
      ]);
    });

    it('holds the writes to the service and allows one active freeze per holder and fund', () => {
      expect(report.steps['dealing.userWrite'].codes).toEqual(['FORBIDDEN']);
      expect(report.facts.secondActiveFreeze).toBe('Unique constraint failed');
    });
  });
});
