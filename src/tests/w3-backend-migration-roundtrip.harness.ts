/**
 * Proves `20261128090000_record_org_approvals_dealing` is additive on data
 * that predates it: rows seeded by raw SQL into a database at the migration
 * before it are snapshotted, this migration's own SQL is applied, and the
 * same rows are read again, raw and through the generated GraphQL resolvers.
 * Every existing column reads unchanged, the two new audit columns read null,
 * and a fund with no dealing row reads as unmeasured.
 *
 * Needs `W3_PRE_DATABASE_URL`: a DISPOSABLE database migrated to
 * `20261121130000_trading_policy_lane_fields` (the shared pre-migration
 * template). The harness applies `20261123090000_allocator_identity_roles`
 * first, which brings it to the migration before this one, and refuses any
 * other starting state. Neither migration is recorded in `_prisma_migrations`,
 * so use a fresh database per run. Output is printed between `<<<RESULTS>>>`
 * and `<<<END>>>`.
 */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { buildSchema } from 'type-graphql';
import { graphql } from 'graphql';

import { resolvers } from '../generated/typegraphql-prisma';
import {
  withoutServerOnlyResolvers,
  withoutServerOnlySchemaSurface,
} from '../config/server-only-models';

const PREVIOUS_APPLIED = '20261121130000_trading_policy_lane_fields';
const BEFORE = '20261123090000_allocator_identity_roles';
const MIGRATION = '20261128090000_record_org_approvals_dealing';
const sqlOf = (migration: string): string =>
  readFileSync(
    join(
      __dirname,
      '..',
      '..',
      'prisma',
      'migrations',
      migration,
      'migration.sql'
    ),
    'utf8'
  );

/** The tables whose pre-existing rows are snapshotted. */
type Table =
  | 'users'
  | 'organizations'
  | 'funds'
  | 'investors'
  | 'holdings'
  | 'audit_logs';

type Row = Record<string, unknown>;
type Snapshot = Record<Table, Row[]>;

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
    const quotes = line.split('$$').length - 1;
    if (quotes % 2 === 1) inBody = !inBody;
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

async function snapshot(
  prisma: PrismaClient,
  ids: Record<Table, string[]>
): Promise<Snapshot> {
  const read = async (table: Table): Promise<Row[]> => {
    const rows = await prisma.$queryRawUnsafe<Array<{ row: Row }>>(
      `SELECT row_to_json(t) AS row FROM ${table} t WHERE id::text = ANY($1::text[]) ORDER BY id`,
      ids[table]
    );
    return rows.map((r) => r.row);
  };
  return {
    users: await read('users'),
    organizations: await read('organizations'),
    funds: await read('funds'),
    investors: await read('investors'),
    holdings: await read('holdings'),
    audit_logs: await read('audit_logs'),
  };
}

async function main(): Promise<void> {
  const url = process.env.W3_PRE_DATABASE_URL;
  if (!url) throw new Error('W3_PRE_DATABASE_URL is not set');
  const prisma = new PrismaClient({ datasourceUrl: url });
  try {
    const applied = await prisma.$queryRawUnsafe<
      Array<{ migration_name: string }>
    >(
      `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1`
    );
    const kindExists = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'organizations' AND column_name = 'kind'`
    );
    if (
      applied[0]?.migration_name !== PREVIOUS_APPLIED ||
      kindExists[0]?.n !== 0
    ) {
      throw new Error(
        `database is not at ${PREVIOUS_APPLIED}; use a fresh disposable database`
      );
    }
    for (const statement of statements(sqlOf(BEFORE)))
      await prisma.$executeRawUnsafe(statement);
    const auditColumns = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'audit_logs' AND column_name IN ('organizationId', 'investorId')`
    );
    if (auditColumns[0]?.n !== 0)
      throw new Error(`${MIGRATION} is already applied`);

    const tag = randomUUID().slice(0, 8);
    const userId = randomUUID();
    const orgId = randomUUID();
    const officeId = randomUUID();
    const fundId = randomUUID();
    const investorId = randomUUID();
    const holdingId = randomUUID();
    const auditPlain = randomUUID();
    const auditLedger = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO users (id, email, name, "updatedAt") VALUES ($1::uuid, $2, 'Pre W3', now())`,
      userId,
      `pre-w3-${tag}@example.test`
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO organizations (id, name, slug, kind, "updatedAt") VALUES
       ($1::uuid, 'Pre Manager', $3, 'MANAGER', now()), ($2::uuid, 'Pre Office', $4, 'ALLOCATOR_OFFICE', now())`,
      orgId,
      officeId,
      `pre-w3-m-${tag}`,
      `pre-w3-o-${tag}`
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO funds (id, name, slug, "organizationId", "updatedAt") VALUES ($1::uuid, 'Pre Fund', $2, $3::uuid, now())`,
      fundId,
      `pre-w3-f-${tag}`,
      orgId
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO investors (id, "organizationId", "officeOrganizationId", name, "updatedAt")
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Pre Entity', now())`,
      investorId,
      orgId,
      officeId
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO holdings (id, "investorId", "fundId", units, "costBasis", "updatedAt")
       VALUES ($1::uuid, $2::uuid, $3::uuid, 12.5, 1000.25, now())`,
      holdingId,
      investorId,
      fundId
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO audit_logs (id, "userId", "operationType", "modelName", "recordId", "changedFields", workspace)
       VALUES ($1::uuid, $2::uuid, 'UPDATE', 'Investor', $3, '{"name":{"before":"A","after":"B"}}'::jsonb, 'FUND'),
              ($4::uuid, NULL, 'CREATE', 'Holding', $5, '{}'::jsonb, NULL)`,
      auditPlain,
      userId,
      investorId,
      auditLedger,
      holdingId
    );
    await prisma.$executeRawUnsafe(
      `UPDATE audit_logs SET "fundId" = $1::uuid WHERE id = $2::uuid`,
      fundId,
      auditLedger
    );
    const ids: Record<Table, string[]> = {
      users: [userId],
      organizations: [orgId, officeId],
      funds: [fundId],
      investors: [investorId],
      holdings: [holdingId],
      audit_logs: [auditPlain, auditLedger],
    };

    const before = await snapshot(prisma, ids);
    for (const statement of statements(sqlOf(MIGRATION)))
      await prisma.$executeRawUnsafe(statement);
    const after = await snapshot(prisma, ids);
    // The generated client reads every column the schema has now: apply the
    // migrations after this one before the served read.
    const migrations = join(__dirname, '..', '..', 'prisma', 'migrations');
    for (const later of readdirSync(migrations).filter((name) => name > MIGRATION && !name.endsWith('.toml')).sort()) {
      for (const statement of statements(sqlOf(later))) await prisma.$executeRawUnsafe(statement);
    }

    const schema = withoutServerOnlySchemaSurface(
      await buildSchema({
        resolvers: withoutServerOnlyResolvers(resolvers),
        validate: false,
      })
    );
    const served = await graphql({
      schema,
      source: `query ($audits: [String!], $fund: String!, $holding: String!) {
        auditLogs(where: { id: { in: $audits } }, orderBy: [{ operationType: asc }]) { id operationType modelName recordId changedFields workspace fundId ledgerSeq organizationId investorId }
        holding(where: { id: $holding }) { id units costBasis investorId fundId }
        fundDealingState(where: { fundId: $fund }) { fundId state }
        holderFreezes(where: { fundId: { equals: $fund } }) { id }
        approvals(where: { organizationId: { equals: "${orgId}" } }) { id }
      }`,
      variableValues: {
        audits: [auditPlain, auditLedger],
        fund: fundId,
        holding: holdingId,
      },
      contextValue: { prisma },
    });

    await prisma.$executeRawUnsafe(
      `DELETE FROM audit_logs WHERE id = ANY($1::uuid[])`,
      [auditPlain, auditLedger]
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM holdings WHERE id = $1::uuid`,
      holdingId
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM investors WHERE id = $1::uuid`,
      investorId
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM funds WHERE id = $1::uuid`,
      fundId
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM organizations WHERE id = ANY($1::uuid[])`,
      [orgId, officeId]
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM users WHERE id = $1::uuid`,
      userId
    );

    process.stdout.write(
      `<<<RESULTS>>>${JSON.stringify({
        ids: { auditPlain, auditLedger, fundId, holdingId, investorId },
        before,
        after,
        served: {
          data: served.data ?? null,
          errors: (served.errors ?? []).map((e) => e.message),
        },
      })}<<<END>>>\n`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`harness failed: ${String(error)}\n`);
  process.exit(1);
});
