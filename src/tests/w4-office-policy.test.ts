/**
 * The database rules of an allocator office's policy and authority
 * (`20261130130000_office_policy_authority`), on a real Postgres migrated to
 * head: nothing updates in place, content is written only while its mandate
 * version is drafted, each row names the right kind of mandate in its own
 * office, and the value checks hold.
 *
 * Needs `W4_IT_DATABASE_URL` (scripts/test-db/global-setup.ts provisions it).
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withoutCodeFrame } from '../middleware/decision-invariant-errors';

const DATABASE_URL = process.env.W4_IT_DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error('No database for this suite: scripts/test-db/global-setup.ts provisions one on every run.');
}

let prisma: PrismaClient;
let officeId: string;
let managerId: string;

/** `ok`, or the rule the database named. */
async function outcome(write: Promise<unknown>): Promise<string> {
  try {
    await write;
    return 'ok';
  } catch (error: unknown) {
    const message = withoutCodeFrame(String((error as Error).message));
    const named = message.match(/office_policy_[a-z_]+|proposal_reference_invalid|office_record_reference_invalid|(policy_versions|policy_allocation_ranges|approval_matrix_rules|absences|proposals|cash_balances|office_pauses)_[a-z_]+_check/);
    if (named) return named[0];
    if ((error as { code?: unknown }).code === 'P2002') return 'unique_violation';
    return message.slice(-300);
  }
}

async function mandateVersion(klass: 'RISK_POLICY' | 'APPROVAL_MATRIX', organizationId: string = officeId): Promise<string> {
  const mandate = await prisma.mandate.create({ data: { klass, name: `${klass} ${randomUUID().slice(0, 6)}`, organizationId } });
  const version = await prisma.mandateVersion.create({ data: { mandateId: mandate.id, versionLabel: 'v1', versionSeq: 1 } });
  return version.id;
}

beforeAll(async () => {
  prisma = new PrismaClient({ datasourceUrl: DATABASE_URL });
  officeId = (await prisma.organization.create({ data: { name: 'Office', slug: `office-${randomUUID().slice(0, 8)}`, kind: 'ALLOCATOR_OFFICE' } })).id;
  managerId = (await prisma.organization.create({ data: { name: 'Manager', slug: `manager-${randomUUID().slice(0, 8)}`, kind: 'MANAGER' } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('policy versions (AG-15)', () => {
  it('writes the typed policy and its ranges while the mandate version is drafted, and never updates them', async () => {
    const mandateVersionId = await mandateVersion('RISK_POLICY');
    const policy = await prisma.policyVersion.create({
      data: {
        mandateVersionId,
        officeId,
        objectives: ['preserve capital', 'grow 4% real'],
        maxDrawdownPct: '15',
        volTargetPct: '8.5',
        liquidityFloorPct: '20',
        liquidityHorizons: ['T+5'],
        exclusions: ['tobacco'],
        principalThreshold: '2500000',
        currency: 'USD',
        allocationRanges: { create: [{ assetClass: 'equity', minPct: '30', targetPct: '45', maxPct: '60' }] },
      },
    });
    expect(await outcome(prisma.policyVersion.update({ where: { id: policy.id }, data: { maxDrawdownPct: '50' } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.policyAllocationRange.updateMany({ where: { policyVersionId: policy.id }, data: { maxPct: '90' } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.policyAllocationRange.create({ data: { policyVersionId: policy.id, assetClass: 'cash', minPct: '0', targetPct: '5', maxPct: '10' } }))).toBe('ok');

    await prisma.mandateVersion.update({ where: { id: mandateVersionId }, data: { status: 'PROPOSED' } });
    expect(await outcome(prisma.policyAllocationRange.create({ data: { policyVersionId: policy.id, assetClass: 'credit', minPct: '0', targetPct: '5', maxPct: '10' } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.policyAllocationRange.deleteMany({ where: { policyVersionId: policy.id } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.policyVersion.delete({ where: { id: policy.id } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.mandateVersion.update({ where: { id: mandateVersionId }, data: { status: 'DRAFTED' } }))).toBe('office_policy_version_immutable');
    const stored = await prisma.policyVersion.findUniqueOrThrow({ where: { id: policy.id }, include: { allocationRanges: true } });
    expect(String(stored.maxDrawdownPct)).toBe('15');
    expect(stored.allocationRanges.map((range) => range.assetClass).sort()).toEqual(['cash', 'equity']);
  });

  it('refuses a policy on another kind of mandate, in another organisation, or on a manager mandate', async () => {
    const matrix = await mandateVersion('APPROVAL_MATRIX');
    expect(await outcome(prisma.policyVersion.create({ data: { mandateVersionId: matrix, officeId } }))).toBe('office_policy_mandate_mismatch');
    const own = await mandateVersion('RISK_POLICY');
    expect(await outcome(prisma.policyVersion.create({ data: { mandateVersionId: own, officeId: managerId } }))).toBe('office_policy_mandate_mismatch');
    const manager = await mandateVersion('RISK_POLICY', managerId);
    expect(await outcome(prisma.policyVersion.create({ data: { mandateVersionId: manager, officeId: managerId } }))).toBe('office_policy_mandate_mismatch');
  });

  it('refuses a range out of order and a threshold without its currency', async () => {
    const mandateVersionId = await mandateVersion('RISK_POLICY');
    expect(await outcome(prisma.policyVersion.create({ data: { mandateVersionId, officeId, principalThreshold: '10' } }))).toBe('policy_versions_values_check');
    const policy = await prisma.policyVersion.create({ data: { mandateVersionId, officeId } });
    expect(await outcome(prisma.policyAllocationRange.create({ data: { policyVersionId: policy.id, assetClass: 'equity', minPct: '50', targetPct: '40', maxPct: '60' } }))).toBe('policy_allocation_ranges_order_check');
    expect(await outcome(prisma.policyAllocationRange.create({ data: { policyVersionId: policy.id, assetClass: 'equity', minPct: '0', targetPct: '40', maxPct: '140' } }))).toBe('policy_allocation_ranges_order_check');
  });

  it('removes a policy with its mandate version (the cascade)', async () => {
    const mandateVersionId = await mandateVersion('RISK_POLICY');
    await prisma.policyVersion.create({ data: { mandateVersionId, officeId, allocationRanges: { create: [{ assetClass: 'equity', minPct: '1', targetPct: '2', maxPct: '3' }] } } });
    await prisma.mandateVersion.update({ where: { id: mandateVersionId }, data: { status: 'APPROVED' } });
    expect(await outcome(prisma.mandateVersion.delete({ where: { id: mandateVersionId } }))).toBe('ok');
    expect(await prisma.policyVersion.count({ where: { mandateVersionId } })).toBe(0);
  });
});

describe('approval-matrix rules and absences (AG-16)', () => {
  it('writes a rule on a drafted APPROVAL_MATRIX version, never updates it, and holds its values', async () => {
    const mandateVersionId = await mandateVersion('APPROVAL_MATRIX');
    const approver = randomUUID();
    const rule = await prisma.approvalMatrixRule.create({
      data: { mandateVersionId, officeId, action: 'commitment', minAmount: '0', maxAmount: '1000000', currency: 'USD', approverRole: 'ALLOCATOR_PRINCIPAL', backupUserId: approver, onDeadline: 'ESCALATE' },
    });
    expect(await outcome(prisma.approvalMatrixRule.update({ where: { id: rule.id }, data: { maxAmount: '5' } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.approvalMatrixRule.create({ data: { mandateVersionId, officeId, action: 'redemption', onDeadline: 'LAPSE' } }))).toBe('approval_matrix_rules_values_check');
    expect(await outcome(prisma.approvalMatrixRule.create({ data: { mandateVersionId, officeId, action: 'x', minAmount: '5', maxAmount: '1', currency: 'USD', approverUserId: approver, onDeadline: 'LAPSE' } }))).toBe('approval_matrix_rules_values_check');
    expect(await outcome(prisma.approvalMatrixRule.create({ data: { mandateVersionId, officeId, action: 'x', approverUserId: approver, backupUserId: approver, onDeadline: 'LAPSE' } }))).toBe('approval_matrix_rules_values_check');
    const risk = await mandateVersion('RISK_POLICY');
    expect(await outcome(prisma.approvalMatrixRule.create({ data: { mandateVersionId: risk, officeId, action: 'x', approverRole: 'OWNER', onDeadline: 'LAPSE' } }))).toBe('office_policy_mandate_mismatch');
    await prisma.mandateVersion.update({ where: { id: mandateVersionId }, data: { status: 'PROPOSED' } });
    expect(await outcome(prisma.approvalMatrixRule.create({ data: { mandateVersionId, officeId, action: 'transfer', approverRole: 'OWNER', onDeadline: 'LAPSE' } }))).toBe('office_policy_version_immutable');
  });

  it('records an absence in an office, never updates it, and holds its values', async () => {
    const userId = randomUUID();
    const from = new Date('2026-12-01T00:00:00Z');
    const to = new Date('2026-12-15T00:00:00Z');
    const absence = await prisma.absence.create({ data: { userId, officeId, delegateUserId: randomUUID(), from, to, limit: '250000', currency: 'USD' } });
    expect(await outcome(prisma.absence.update({ where: { id: absence.id }, data: { to: from } }))).toBe('office_policy_version_immutable');
    expect(await outcome(prisma.absence.create({ data: { userId, officeId, delegateUserId: userId, from, to } }))).toBe('absences_values_check');
    expect(await outcome(prisma.absence.create({ data: { userId, officeId, delegateUserId: randomUUID(), from: to, to: from } }))).toBe('absences_values_check');
    expect(await outcome(prisma.absence.create({ data: { userId, officeId: managerId, delegateUserId: randomUUID(), from, to } }))).toBe('office_policy_mandate_mismatch');
  });
});

describe('proposals (AG-18)', () => {
  it('takes a proposal with its currency, and refuses an amount without one', async () => {
    const investor = await prisma.investor.create({ data: { name: 'Entity', organizationId: managerId, officeOrganizationId: officeId } });
    const base = { officeId, investorId: investor.id, reasoning: 'rebalance', clauses: [], alternatives: [] };
    expect(await outcome(prisma.proposal.create({ data: { ...base, fromAmount: '100', toAmount: '100', currency: 'USD' } }))).toBe('ok');
    expect(await outcome(prisma.proposal.create({ data: { ...base, fromAmount: '100' } }))).toBe('proposals_currency_check');
    expect(await outcome(prisma.proposal.create({ data: { ...base, toAmount: '5' } }))).toBe('proposals_currency_check');
    expect(await outcome(prisma.proposal.create({ data: { ...base } }))).toBe('ok');
  });

  it('refuses a proposal to a manager, about another office\'s entity, or naming a fund that does not exist', async () => {
    const otherOffice = await prisma.organization.create({ data: { name: 'Other office', slug: `oo-${randomUUID().slice(0, 8)}`, kind: 'ALLOCATOR_OFFICE' } });
    const stranger = await prisma.investor.create({ data: { name: 'Stranger', organizationId: managerId, officeOrganizationId: otherOffice.id } });
    const base = { reasoning: 'r', clauses: [], alternatives: [] };
    expect(await outcome(prisma.proposal.create({ data: { ...base, officeId: managerId } }))).toBe('proposal_reference_invalid');
    expect(await outcome(prisma.proposal.create({ data: { ...base, officeId, investorId: stranger.id } }))).toBe('proposal_reference_invalid');
    expect(await outcome(prisma.proposal.create({ data: { ...base, officeId, toFundId: randomUUID() } }))).toBe('proposal_reference_invalid');
  });
});

describe('cash balances (AG-32) and office pauses (AG-37)', () => {
  it("takes an entity's balance in its own office, once per currency, instant and source; refuses another office's entity and a malformed currency", async () => {
    const investor = await prisma.investor.create({ data: { name: 'Cash entity', organizationId: managerId, officeOrganizationId: officeId } });
    const asOf = new Date('2026-11-30T00:00:00Z');
    const balance = (data: Record<string, unknown>): Promise<unknown> =>
      prisma.cashBalance.create({ data: { officeId, investorId: investor.id, currency: 'USD', amount: '1500000.25', asOf, source: 'BANK_FEED', ...data } as never });
    expect(await outcome(balance({}))).toBe('ok');
    expect(await outcome(balance({}))).toBe('unique_violation');
    expect(await outcome(balance({ source: 'STATEMENT' }))).toBe('ok');
    expect(await outcome(balance({ currency: 'usd', source: 'MANUAL' }))).toBe('cash_balances_currency_check');
    expect(await outcome(balance({ officeId: managerId, source: 'MANUAL' }))).toBe('office_record_reference_invalid');
    const legacy = await prisma.investor.create({ data: { name: 'No office', organizationId: managerId } });
    expect(await outcome(balance({ investorId: legacy.id, source: 'MANUAL' }))).toBe('office_record_reference_invalid');
  });

  it('holds at most one active pause per office, resumes after it starts, and pauses only an allocator office', async () => {
    const pause = (data: Record<string, unknown>): Promise<unknown> =>
      prisma.officePause.create({ data: { officeId, byUserId: randomUUID(), at: new Date('2026-11-30T10:00:00Z'), reason: 'review', ...data } as never });
    expect(await outcome(pause({}))).toBe('ok');
    expect(await outcome(pause({}))).toBe('unique_violation');
    expect(await outcome(pause({ resumedAt: new Date('2026-11-30T09:00:00Z') }))).toBe('office_pauses_resumed_check');
    expect(await outcome(pause({ resumedAt: new Date('2026-11-30T11:00:00Z') }))).toBe('ok');
    expect(await outcome(pause({ officeId: managerId }))).toBe('office_record_reference_invalid');
  });
});
