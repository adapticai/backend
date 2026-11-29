/**
 * The Wave 4 backend migrations on rows that predate them.
 *
 * A database at the migration before Wave 3 (`W4_PRE_DATABASE_URL`, the
 * shared pre-migration template) is brought to the last migration before
 * Wave 4, seeded by raw SQL with rows of every table a Wave 4 migration
 * touches, snapshotted, and then every Wave 4 migration directory is applied
 * statement by statement, in order. Every pre-existing column of every seeded
 * row reads unchanged afterwards; each column a migration adds reads `null`
 * (nothing is back-filled with a guess).
 *
 * Needs `W4_PRE_DATABASE_URL` (scripts/test-db/global-setup.ts provisions it).
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DATABASE_URL = process.env.W4_PRE_DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    'No database for this suite: scripts/test-db/global-setup.ts provisions one on every run.'
  );
}

const MIGRATIONS = join(__dirname, '..', '..', 'prisma', 'migrations');
/** The first Wave 4 migration; every directory from it on is Wave 4's. */
const FIRST_W4_MIGRATION = '20261130100000_approval_settle_step';
/** The migrations between the shared pre-migration template and Wave 4. */
const BRING_UP = [
  '20261123090000_allocator_identity_roles',
  '20261128090000_record_org_approvals_dealing',
];
const SUITE_TIMEOUT_MS = 120_000;

/** The columns each Wave 4 migration adds to a pre-existing table, which read null. */
const ADDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  approval_decisions: ['step'],
  funds: ['stage'],
  holdings: ['shareClassId', 'holderAccountId'],
  investor_transactions: ['shareClassId', 'holderAccountId'],
};

type Row = Record<string, unknown>;
type Table =
  | 'organizations'
  | 'funds'
  | 'investors'
  | 'holdings'
  | 'investor_transactions'
  | 'audit_logs'
  | 'approvals'
  | 'approval_decisions'
  | 'mandates';

/**
 * A migration's statements, in order: comment lines removed, split at each
 * `;` that ends a line outside a dollar-quoted (`$$ … $$`) function body.
 */
function statements(sql: string): string[] {
  const lines = sql.split('\n').filter((line) => !line.trim().startsWith('--'));
  const out: string[] = [];
  let current: string[] = [];
  let inBody = false;
  for (const line of lines) {
    current.push(line);
    if ((line.split('$$').length - 1) % 2 === 1) inBody = !inBody;
    if (!inBody && line.trimEnd().endsWith(';')) {
      const statement = current.join('\n').trim().replace(/;$/, '');
      if (statement.length > 0) out.push(statement);
      current = [];
    }
  }
  const rest = current.join('\n').trim();
  if (rest.length > 0) out.push(rest);
  return out;
}

const sqlOf = (migration: string): string =>
  readFileSync(join(MIGRATIONS, migration, 'migration.sql'), 'utf8');

/** Every Wave 4 migration directory, in the order Prisma applies them. */
function w4Migrations(): string[] {
  return readdirSync(MIGRATIONS)
    .filter(
      (entry) => entry !== 'migration_lock.toml' && entry >= FIRST_W4_MIGRATION
    )
    .sort();
}

let prisma: PrismaClient;
const ids: Record<Table, string[]> = {
  organizations: [],
  funds: [],
  investors: [],
  holdings: [],
  investor_transactions: [],
  audit_logs: [],
  approvals: [],
  approval_decisions: [],
  mandates: [],
};
let before: Record<Table, Row[]>;
let after: Record<Table, Row[]>;

async function snapshot(): Promise<Record<Table, Row[]>> {
  const out = {} as Record<Table, Row[]>;
  for (const table of Object.keys(ids) as Table[]) {
    const rows = await prisma.$queryRawUnsafe<Array<{ row: Row }>>(
      `SELECT row_to_json(t) AS row FROM ${table} t WHERE id::text = ANY($1::text[]) ORDER BY id`,
      ids[table]
    );
    out[table] = rows.map((r) => r.row);
  }
  return out;
}

async function seed(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const [
    orgId,
    officeId,
    fundId,
    investorId,
    holdingId,
    txId,
    auditId,
    approvalId,
    decisionId,
    mandateId,
  ] = Array.from({ length: 10 }, () => randomUUID());
  await prisma.$executeRawUnsafe(
    `INSERT INTO organizations (id, name, slug, kind, "updatedAt") VALUES
     ($1::uuid, 'Pre Manager', $3, 'MANAGER', now()), ($2::uuid, 'Pre Office', $4, 'ALLOCATOR_OFFICE', now())`,
    orgId,
    officeId,
    `pre-w4-m-${tag}`,
    `pre-w4-o-${tag}`
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO funds (id, name, slug, "organizationId", terms, "updatedAt") VALUES ($1::uuid, 'Pre Fund', $2, $3::uuid, '{"dealing":"monthly"}'::jsonb, now())`,
    fundId,
    `pre-w4-f-${tag}`,
    orgId
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO investors (id, "organizationId", "officeOrganizationId", name, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'Pre Entity', now())`,
    investorId,
    orgId,
    officeId
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO holdings (id, "investorId", "fundId", units, "costBasis", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 12.5, 1000.25, now())`,
    holdingId,
    investorId,
    fundId
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO investor_transactions (id, "investorId", "fundId", "holdingId", type, amount, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'SUBSCRIPTION', 250.5, now())`,
    txId,
    investorId,
    fundId,
    holdingId
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO audit_logs (id, "operationType", "modelName", "recordId", "changedFields", "organizationId") VALUES ($1::uuid, 'CREATE', 'Holding', $2, '{}'::jsonb, $3::uuid)`,
    auditId,
    holdingId,
    orgId
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO approvals (id, "organizationId", workspace, kind, "objectType", "objectId", "requesterId", reason, consequence, need, "updatedAt")
     VALUES ($1::uuid, $2::uuid, 'FUND', 'pre.w4', 'Fund', $3, $4::uuid, 'r', 'c', '[{"roles":["a"]}]'::jsonb, now())`,
    approvalId,
    orgId,
    fundId,
    randomUUID()
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO approval_decisions (id, "approvalId", "userId", verdict, reason, source) VALUES ($1::uuid, $2::uuid, $3::uuid, 'APPROVE', 'ok', 'PERSON')`,
    decisionId,
    approvalId,
    randomUUID()
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO mandates (id, "scopeKind", klass, name, "organizationId", "updatedAt") VALUES ($1::uuid, 'ORGANIZATION', 'RISK_POLICY', 'Pre policy', $2::uuid, now())`,
    mandateId,
    officeId
  );
  Object.assign(ids, {
    organizations: [orgId, officeId],
    funds: [fundId],
    investors: [investorId],
    holdings: [holdingId],
    investor_transactions: [txId],
    audit_logs: [auditId],
    approvals: [approvalId],
    approval_decisions: [decisionId],
    mandates: [mandateId],
  });
}

beforeAll(async () => {
  prisma = new PrismaClient({ datasourceUrl: DATABASE_URL });
  const applied = await prisma.$queryRawUnsafe<
    Array<{ migration_name: string }>
  >(
    `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1`
  );
  if ((applied[0]?.migration_name ?? '') >= BRING_UP[0]) {
    throw new Error(
      'the database is past the shared pre-migration template; use a fresh disposable one'
    );
  }
  for (const migration of BRING_UP) {
    for (const statement of statements(sqlOf(migration)))
      await prisma.$executeRawUnsafe(statement);
  }
  await seed();
  before = await snapshot();
  for (const migration of w4Migrations()) {
    for (const statement of statements(sqlOf(migration)))
      await prisma.$executeRawUnsafe(statement);
  }
  after = await snapshot();
}, SUITE_TIMEOUT_MS);

afterAll(async () => {
  await prisma.$disconnect();
});

describe('the Wave 4 backend migrations on pre-existing rows', () => {
  it('applies every Wave 4 migration directory', () => {
    expect(w4Migrations()[0]).toBe(FIRST_W4_MIGRATION);
  });

  it('leaves every pre-existing column of every seeded row unchanged', () => {
    for (const table of Object.keys(ids) as Table[]) {
      expect(before[table], table).toHaveLength(ids[table].length);
      const added = ADDED_COLUMNS[table] ?? [];
      const strip = (row: Row): Row =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !added.includes(key))
        );
      expect(after[table].map(strip), table).toEqual(before[table]);
    }
  });

  it('adds each new column to the pre-existing rows as null', () => {
    for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
      for (const row of after[table as Table]) {
        for (const column of columns) {
          expect(
            column in (before[table as Table][0] ?? {}),
            `${table}.${column} predates Wave 4`
          ).toBe(false);
          expect(row[column], `${table}.${column}`).toBeNull();
        }
      }
    }
  });

  it('serves the pre-existing decision through the client with step null', async () => {
    const decision = await prisma.approvalDecision.findUniqueOrThrow({
      where: { id: ids.approval_decisions[0] },
    });
    expect(decision.step).toBeNull();
    expect(decision.verdict).toBe('APPROVE');
  });
});
