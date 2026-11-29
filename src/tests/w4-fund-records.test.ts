/**
 * The database rules of the Wave 4 fund records (`20261130110000_share_classes_fund_terms`),
 * on a real Postgres migrated to head: what a share class and a terms version
 * may hold, one version number per (fund, class) including the fund-wide
 * versions, and no class of another fund.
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
let fundId: string;
let otherFundId: string;
let orgId: string;

/** `ok`, or the constraint the database named. */
async function outcome(write: Promise<unknown>): Promise<string> {
  try {
    await write;
    return 'ok';
  } catch (error: unknown) {
    const message = withoutCodeFrame(String((error as Error).message));
    const named = message.match(/(share_classes|fund_terms|holder_accounts)_[A-Za-z_]+/);
    if (named) return named[0];
    if ((error as { code?: unknown }).code === 'P2002') return 'unique_violation';
    if ((error as { code?: unknown }).code === 'P2003') return 'foreign_key_violation';
    return message.slice(-300);
  }
}

beforeAll(async () => {
  prisma = new PrismaClient({ datasourceUrl: DATABASE_URL });
  const org = await prisma.organization.create({ data: { name: 'Records', slug: `records-${randomUUID().slice(0, 8)}` } });
  orgId = org.id;
  fundId = (await prisma.fund.create({ data: { name: 'F', slug: `f-${randomUUID().slice(0, 8)}`, organizationId: org.id } })).id;
  otherFundId = (await prisma.fund.create({ data: { name: 'G', slug: `g-${randomUUID().slice(0, 8)}`, organizationId: org.id } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('share class values', () => {
  it('takes a valid class, and refuses a malformed currency, a NAV without its date, and a negative fee', async () => {
    expect(await outcome(prisma.shareClass.create({ data: { fundId, code: 'A', name: 'A', currency: 'USD', nav: '1.5', navDate: new Date() } }))).toBe('ok');
    expect(await outcome(prisma.shareClass.create({ data: { fundId, code: 'B', name: 'B', currency: 'usd' } }))).toBe('share_classes_values_check');
    expect(await outcome(prisma.shareClass.create({ data: { fundId, code: 'C', name: 'C', currency: 'USD', nav: '1' } }))).toBe('share_classes_values_check');
    expect(await outcome(prisma.shareClass.create({ data: { fundId, code: 'D', name: 'D', currency: 'USD', managementFeeBps: -1 } }))).toBe('share_classes_values_check');
    expect(await outcome(prisma.shareClass.create({ data: { fundId, code: 'A', name: 'A again', currency: 'USD' } }))).toBe('unique_violation');
  });
});

describe('fund terms versions', () => {
  const terms = (data: Record<string, unknown>): Promise<unknown> =>
    prisma.fundTermsVersion.create({ data: { fundId, version: 1, effectiveFrom: new Date(), dealingFrequency: 'MONTHLY', ...data } as never });

  it('refuses a second fund-wide version 1, which the three-column unique alone admits (NULL classes are distinct)', async () => {
    expect(await outcome(terms({}))).toBe('ok');
    expect(await outcome(terms({}))).toBe('unique_violation');
    expect(await outcome(terms({ version: 2 }))).toBe('ok');
  });

  it("refuses a class of another fund, and takes the fund's own", async () => {
    const own = await prisma.shareClass.create({ data: { fundId, code: 'T', name: 'T', currency: 'EUR' } });
    const foreign = await prisma.shareClass.create({ data: { fundId: otherFundId, code: 'T', name: 'T', currency: 'EUR' } });
    expect(await outcome(terms({ shareClassId: own.id }))).toBe('ok');
    expect(await outcome(terms({ shareClassId: own.id }))).toBe('unique_violation');
    expect(await outcome(terms({ shareClassId: foreign.id }))).toBe('fund_terms_shareClassId_fundId_fkey');
  });

  it('refuses a weekday outside 1..7, a malformed cut-off, a gate above 1 and version 0', async () => {
    expect(await outcome(terms({ version: 10, dealingWeekday: 0 }))).toBe('fund_terms_values_check');
    expect(await outcome(terms({ version: 11, cutOffLocalTime: '25:00' }))).toBe('fund_terms_values_check');
    expect(await outcome(terms({ version: 12, gate: '1.5' }))).toBe('fund_terms_values_check');
    expect(await outcome(terms({ version: 0 }))).toBe('fund_terms_values_check');
  });
});

describe('holder accounts (20261130120000_holder_accounts)', () => {
  it('one account per holder, fund and class, including a fund with no classes; never a class of another fund; a lifecycle that holds together', async () => {
    const investor = await prisma.investor.create({ data: { name: 'Holder', organizationId: orgId } });
    const own = await prisma.shareClass.create({ data: { fundId, code: 'H', name: 'H', currency: 'USD' } });
    const foreign = await prisma.shareClass.create({ data: { fundId: otherFundId, code: 'H', name: 'H', currency: 'USD' } });
    const account = (data: Record<string, unknown>): Promise<unknown> =>
      prisma.holderAccount.create({ data: { investorId: investor.id, fundId, ...data } as never });
    expect(await outcome(account({}))).toBe('ok');
    expect(await outcome(account({}))).toBe('unique_violation');
    expect(await outcome(account({ shareClassId: own.id }))).toBe('ok');
    expect(await outcome(account({ shareClassId: own.id }))).toBe('unique_violation');
    expect(await outcome(account({ shareClassId: foreign.id }))).toMatch(/holder_accounts_shareClassId_fundId_fkey|foreign_key_violation/);
    const other = await prisma.investor.create({ data: { name: 'Other holder', organizationId: orgId } });
    const lifecycle = (data: Record<string, unknown>): Promise<unknown> =>
      prisma.holderAccount.create({ data: { investorId: other.id, fundId: otherFundId, ...data } as never });
    expect(await outcome(lifecycle({ status: 'OPEN' }))).toMatch(/holder_accounts_lifecycle_check/);
    expect(await outcome(lifecycle({ status: 'CLOSED', openedAt: new Date(2026, 1, 2), closedAt: new Date(2026, 1, 1) }))).toMatch(/holder_accounts_lifecycle_check/);
    expect(await outcome(lifecycle({ status: 'PENDING', closedAt: new Date() }))).toMatch(/holder_accounts_lifecycle_check/);
    expect(await outcome(lifecycle({ status: 'OPEN', openedAt: new Date() }))).toBe('ok');
  });
});
