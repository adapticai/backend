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

/** `ok`, or the constraint the database named. */
async function outcome(write: Promise<unknown>): Promise<string> {
  try {
    await write;
    return 'ok';
  } catch (error: unknown) {
    const message = withoutCodeFrame(String((error as Error).message));
    const named = message.match(/(share_classes|fund_terms)_[A-Za-z_]+/);
    if (named) return named[0];
    if ((error as { code?: unknown }).code === 'P2002') return 'unique_violation';
    if ((error as { code?: unknown }).code === 'P2003') return 'foreign_key_violation';
    return message.slice(-300);
  }
}

beforeAll(async () => {
  prisma = new PrismaClient({ datasourceUrl: DATABASE_URL });
  const org = await prisma.organization.create({ data: { name: 'Records', slug: `records-${randomUUID().slice(0, 8)}` } });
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
