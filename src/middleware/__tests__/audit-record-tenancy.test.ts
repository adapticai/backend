/**
 * The organisation and investor an audit entry names (GAP-MO-REC-04, AG-27),
 * the pure half: which columns of each model the writer reads, the order it
 * reads them in, and what stays unknown. The served half, through the real
 * Apollo pipeline and the audit plugin on a database, is
 * `src/tests/w3-backend-scope.test.ts`.
 */
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import {
  modelsWithoutOrganization,
  resolveAuditTenancy,
  tenancyColumnsByModel,
  tenancyColumnsOf,
  type DataModelModel,
  type TenancyPrismaClient,
} from '../audit-record-tenancy';

const MODELS = Prisma.dmmf.datamodel
  .models as unknown as readonly DataModelModel[];
const model = (name: string): DataModelModel => {
  const found = MODELS.find((m) => m.name === name);
  if (!found) throw new Error(`no model ${name}`);
  return found;
};

const ORG = '11111111-1111-1111-1111-111111111111';
const OFFICE = '22222222-2222-2222-2222-222222222222';
const FUND = '33333333-3333-3333-3333-333333333333';
const INV = '44444444-4444-4444-4444-444444444444';
const ROW = '55555555-5555-5555-5555-555555555555';

/** A client whose lookups answer from fixed rows and record what they were asked. */
function client(
  rows: {
    fund?: { organizationId: string } | null;
    investor?: {
      officeOrganizationId: string | null;
      organizationId: string | null;
    } | null;
    record?: Record<string, unknown> | null;
  } = {}
) {
  const calls: Array<{ delegate: string; args: unknown }> = [];
  const reader = (delegate: string, value: unknown) =>
    vi.fn(async (args: unknown) => {
      calls.push({ delegate, args });
      return value;
    });
  const prisma = {
    fund: { findUnique: reader('fund', rows.fund ?? null) },
    investor: { findUnique: reader('investor', rows.investor ?? null) },
    holding: { findUnique: reader('holding', rows.record ?? null) },
    orgMembership: { findUnique: reader('orgMembership', rows.record ?? null) },
    equityBar: { findUnique: reader('equityBar', rows.record ?? null) },
  };
  return { prisma: prisma as unknown as TenancyPrismaClient, calls };
}

describe('tenancyColumnsOf', () => {
  it("reads an entity's owning office before the register it is on, and no investor column on Investor itself", () => {
    expect(tenancyColumnsOf(model('Investor'))).toEqual({
      organization: ['officeOrganizationId', 'organizationId'],
      fund: null,
      investor: null,
    });
  });

  it('reads a holding through its fund and names its investor', () => {
    expect(tenancyColumnsOf(model('Holding'))).toEqual({
      organization: [],
      fund: 'fundId',
      investor: 'investorId',
    });
  });

  it('reads the new approval and dealing models by their organisation, fund and investor', () => {
    // An approval names its investor by a bare column (no foreign key).
    expect(tenancyColumnsOf(model('Approval'))).toEqual({
      organization: ['organizationId'],
      fund: null,
      investor: 'investorId',
    });
    // An audit entry's own investorId is its subject, never its tenancy.
    expect(tenancyColumnsOf(model('AuditLog')).investor).toBeNull();
    expect(tenancyColumnsOf(model('HolderFreeze'))).toEqual({
      organization: [],
      fund: 'fundId',
      investor: 'investorId',
    });
    expect(tenancyColumnsOf(model('FundDealingState'))).toEqual({
      organization: [],
      fund: 'fundId',
      investor: null,
    });
  });

  it("takes a model's organisation from its required parent when its own row names none, one hop", () => {
    const columns = tenancyColumnsByModel(MODELS);
    expect(columns.get('ApprovalDecision')?.parent).toEqual({ column: 'approvalId', model: 'Approval' });
    expect(columns.get('AdaMessage')?.parent).toEqual({ column: 'conversationId', model: 'AdaConversation' });
    expect(columns.get('Holding')?.parent ?? null).toBeNull();
  });

  it('lists the models whose entries can never name an organisation', () => {
    const none = modelsWithoutOrganization(MODELS);
    expect(none).toContain('EquityBar');
    expect(none).not.toContain('Fund');
    expect(none).not.toContain('Holding');
    expect(none).not.toContain('Organization');
    expect(none).not.toContain('Investor');
  });
});

describe('resolveAuditTenancy', () => {
  it("names an organisation's own id", async () => {
    const { prisma } = client();
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Organization', recordId: ORG, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: ORG, investorId: null });
  });

  it("reads a surviving record's columns back from the database, never from the mutation result", async () => {
    const { prisma, calls } = client({ record: { organizationId: ORG } });
    await expect(
      resolveAuditTenancy(prisma, {
        modelName: 'OrgMembership',
        recordId: ROW,
        deleted: false,
        // A result the caller shaped: the database's value wins.
        result: { id: ROW, organizationId: OFFICE },
      })
    ).resolves.toEqual({ organizationId: ORG, investorId: null });
    expect(calls).toEqual([
      { delegate: 'orgMembership', args: { where: { id: ROW }, select: { organizationId: true } } },
    ]);
  });

  it("reads a holding's fund and investor from the database, then the fund's organisation", async () => {
    const { prisma, calls } = client({ record: { fundId: FUND, investorId: INV }, fund: { organizationId: ORG } });
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Holding', recordId: ROW, deleted: false, result: { id: ROW } })
    ).resolves.toEqual({ organizationId: ORG, investorId: INV });
    expect(calls).toEqual([
      { delegate: 'holding', args: { where: { id: ROW }, select: { fundId: true, investorId: true } } },
      { delegate: 'fund', args: { where: { id: FUND }, select: { organizationId: true } } },
    ]);
  });

  it("names an office entity's office and the entity itself", async () => {
    const { prisma } = client({ record: { officeOrganizationId: OFFICE, organizationId: ORG } });
    const investor = {
      findUnique: vi.fn(async () => ({ officeOrganizationId: OFFICE, organizationId: ORG })),
    };
    await expect(
      resolveAuditTenancy({ ...prisma, investor } as unknown as TenancyPrismaClient, {
        modelName: 'Investor',
        recordId: INV,
        deleted: false,
        result: null,
      })
    ).resolves.toEqual({ organizationId: OFFICE, investorId: INV });
  });

  it("takes a deleted record's columns from its result, and falls back to the investor's office", async () => {
    const { prisma, calls } = client({ investor: { officeOrganizationId: OFFICE, organizationId: ORG } });
    await expect(
      resolveAuditTenancy(prisma, {
        modelName: 'Holding',
        recordId: ROW,
        deleted: true,
        result: { id: ROW, fundId: null, investorId: INV },
      })
    ).resolves.toEqual({ organizationId: OFFICE, investorId: INV });
    expect(calls.map((call) => call.delegate)).toEqual(['investor']);
  });

  it('leaves both unknown for a multi-row write, a deleted row whose result names none, and a model with no path', async () => {
    const { prisma, calls } = client({ record: { fundId: FUND } });
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Holding', recordId: 'unknown', deleted: false, result: null })
    ).resolves.toEqual({ organizationId: null, investorId: null });
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Holding', recordId: ROW, deleted: true, result: { id: ROW } })
    ).resolves.toEqual({ organizationId: null, investorId: null });
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'EquityBar', recordId: ROW, deleted: false, result: { id: ROW } })
    ).resolves.toEqual({ organizationId: null, investorId: null });
    expect(calls).toEqual([]);
  });

  it('leaves the organisation unknown when the record or its fund is gone, never guessing one', async () => {
    const { prisma } = client({ record: { fundId: FUND, investorId: INV }, fund: null });
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Holding', recordId: ROW, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: null, investorId: INV });
    const gone = client({ record: null });
    await expect(
      resolveAuditTenancy(gone.prisma, { modelName: 'Holding', recordId: ROW, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: null, investorId: null });
  });

  it("reads a decision's approval, then the approval's organisation", async () => {
    const calls: string[] = [];
    const prisma = {
      approvalDecision: { findUnique: vi.fn(async () => { calls.push('approvalDecision'); return { approvalId: ROW }; }) },
      approval: { findUnique: vi.fn(async () => { calls.push('approval'); return { organizationId: OFFICE }; }) },
      fund: { findUnique: vi.fn() },
      investor: { findUnique: vi.fn() },
    } as unknown as TenancyPrismaClient;
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'ApprovalDecision', recordId: INV, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: OFFICE, investorId: null });
    expect(calls).toEqual(['approvalDecision', 'approval']);
  });

  it("names an approval's investor from its bare investorId column, and a decision names its approval's", async () => {
    const asked: unknown[] = [];
    const prisma = {
      approvalDecision: { findUnique: vi.fn(async () => ({ approvalId: ROW })) },
      approval: {
        findUnique: vi.fn(async (args: unknown) => {
          asked.push(args);
          return { organizationId: OFFICE, investorId: INV };
        }),
      },
      fund: { findUnique: vi.fn() },
      investor: { findUnique: vi.fn() },
    } as unknown as TenancyPrismaClient;
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Approval', recordId: ROW, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: OFFICE, investorId: INV });
    expect(asked[0]).toEqual({ where: { id: ROW }, select: { organizationId: true, investorId: true } });
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'ApprovalDecision', recordId: INV, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: OFFICE, investorId: INV });
  });

  it("changes the tenancy columns of no model but Approval and the Wave 4 office records, whose relation-less investorId is the record's investor", () => {
    const changed = MODELS.filter((m) => {
      const columns = tenancyColumnsOf(m);
      const viaRelation = m.fields.some(
        (f) => f.kind === 'object' && f.type === 'Investor' && !f.isList && (f.relationFromFields ?? []).length === 1
      );
      return m.name !== 'Investor' && columns.investor !== null && !viaRelation;
    }).map((m) => m.name);
    expect(changed).toEqual(['Approval', 'Proposal', 'CashBalance']);
  });

  it('keeps both unknown, and does not throw, when a lookup fails', async () => {
    const prisma = {
      holding: { findUnique: vi.fn().mockRejectedValue(new Error('db down')) },
      fund: { findUnique: vi.fn() },
      investor: { findUnique: vi.fn() },
    } as unknown as TenancyPrismaClient;
    await expect(
      resolveAuditTenancy(prisma, { modelName: 'Holding', recordId: ROW, deleted: false, result: null })
    ).resolves.toEqual({ organizationId: null, investorId: null });
  });
});
