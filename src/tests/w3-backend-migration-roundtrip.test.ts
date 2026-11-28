import { beforeAll, describe, expect, it } from 'vitest';
import { runTsNodeHarness } from '../middleware/__tests__/ts-node-harness';

/**
 * `20261128090000_record_org_approvals_dealing` on rows that predate it
 * (`w3-backend-migration-roundtrip.harness.ts`): every existing column reads
 * unchanged raw and through the generated resolvers, the new audit columns
 * read null (an unknown organisation is never back-filled), and a fund with
 * no dealing row reads as unmeasured.
 */

type Row = Record<string, unknown>;
interface Report {
  ids: Record<
    'auditPlain' | 'auditLedger' | 'fundId' | 'holdingId' | 'investorId',
    string
  >;
  before: Record<string, Row[]>;
  after: Record<string, Row[]>;
  served: { data: Record<string, unknown> | null; errors: string[] };
}

const DATABASE_URL = process.env.W3_PRE_DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    'No database for this suite: scripts/test-db/global-setup.ts provisions one on every run.'
  );
}
const HARNESS_TIMEOUT_MS = 300_000;

describe('20261128090000_record_org_approvals_dealing on pre-existing rows', () => {
  let report: Report;

  beforeAll(async () => {
    report = await runTsNodeHarness<Report>(
      'src/tests/w3-backend-migration-roundtrip.harness.ts',
      HARNESS_TIMEOUT_MS
    );
  }, HARNESS_TIMEOUT_MS + 30_000);

  it('leaves every pre-existing column of every table unchanged', () => {
    for (const table of [
      'users',
      'organizations',
      'funds',
      'investors',
      'holdings',
    ]) {
      expect(report.after[table], table).toEqual(report.before[table]);
    }
    const strip = (row: Row): Row => {
      const { organizationId: _org, investorId: _inv, ...rest } = row;
      return rest;
    };
    expect(report.after.audit_logs.map(strip)).toEqual(
      report.before.audit_logs
    );
  });

  it("adds the audit entry's organisation and investor as null on every existing row", () => {
    expect(
      report.before.audit_logs.every(
        (row) => !('organizationId' in row) && !('investorId' in row)
      )
    ).toBe(true);
    expect(report.after.audit_logs).toHaveLength(2);
    for (const row of report.after.audit_logs) {
      expect(row.organizationId).toBeNull();
      expect(row.investorId).toBeNull();
    }
  });

  it('serves the existing rows unchanged through the generated resolvers, the new columns null, and no dealing state as null', () => {
    expect(report.served.errors).toEqual([]);
    const audits = report.served.data?.auditLogs as Row[];
    expect(
      audits.map((row) => [
        row.id,
        row.workspace,
        row.fundId,
        row.organizationId,
        row.investorId,
      ])
    ).toEqual([
      [report.ids.auditLedger, null, report.ids.fundId, null, null],
      [report.ids.auditPlain, 'FUND', null, null, null],
    ]);
    expect(report.served.data?.holding).toMatchObject({
      id: report.ids.holdingId,
      investorId: report.ids.investorId,
      fundId: report.ids.fundId,
    });
    expect(String((report.served.data?.holding as Row).units)).toBe('12.5');
    expect(report.served.data?.fundDealingState).toBeNull();
    expect(report.served.data?.holderFreezes).toEqual([]);
    expect(report.served.data?.approvals).toEqual([]);
  });
});
