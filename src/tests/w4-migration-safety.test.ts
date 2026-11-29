/**
 * The Wave 4 migration-safety gate (D-W4-10). `prisma migrate deploy` runs
 * at container start against the live database, and a statement that blocks
 * writes on a large table while it scans takes the service down for as long
 * as the scan runs. For `holdings`, `investor_transactions` and `audit_logs`
 * no Wave 4 migration may:
 *
 * - build an index without `CONCURRENTLY` (a plain build holds a SHARE lock,
 *   refusing every write, for the whole build);
 * - add a foreign key that validates in place (without `NOT VALID`, the add
 *   scans the table under a lock refusing writes);
 * - run `CREATE INDEX CONCURRENTLY` or `VALIDATE CONSTRAINT` in a file with
 *   any other statement: Prisma sends a migration file as one script, which
 *   PostgreSQL runs as one implicit transaction, so `CONCURRENTLY` fails
 *   there and a validation would run under the locks the file's other
 *   statements took. Each goes in a migration directory of its own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '..', '..', 'prisma', 'migrations');
const FIRST_W4_MIGRATION = '20261130100000_approval_settle_step';
const LARGE_TABLES = [
  'holdings',
  'investor_transactions',
  'audit_logs',
] as const;

/** A migration's executable statements: comments dropped, split outside `$$` bodies. */
function statements(sql: string): string[] {
  const lines = sql.split('\n').filter((line) => !line.trim().startsWith('--'));
  const out: string[] = [];
  let current: string[] = [];
  let inBody = false;
  for (const line of lines) {
    current.push(line);
    if ((line.split('$$').length - 1) % 2 === 1) inBody = !inBody;
    if (!inBody && line.trimEnd().endsWith(';')) {
      const statement = current.join('\n').trim();
      if (statement.replace(/;$/, '').length > 0) out.push(statement);
      current = [];
    }
  }
  const rest = current.join('\n').trim();
  if (rest.length > 0) out.push(rest);
  return out;
}

/**
 * A reference to a large table as PostgreSQL resolves it: quoted or bare
 * (identifiers fold to lower case, so a bare `Holdings` names `holdings`),
 * optionally `ONLY`, optionally schema-qualified with `public`.
 */
const largeTableRef = (table: string): string =>
  `(ONLY\\s+)?("?public"?\\s*\\.\\s*)?"?${table}"?(?![\\w$])`;

/** Whether an index statement builds on a large table (`… ON <table>`). */
const indexesLargeTable = (statement: string): boolean =>
  LARGE_TABLES.some((table) =>
    new RegExp(`\\bON\\s+${largeTableRef(table)}`, 'i').test(statement)
  );

/** Whether an ALTER TABLE statement alters a large table itself. */
const altersLargeTable = (statement: string): boolean =>
  LARGE_TABLES.some((table) =>
    new RegExp(
      `^ALTER\\s+TABLE\\s+(IF\\s+EXISTS\\s+)?${largeTableRef(table)}`,
      'i'
    ).test(statement)
  );

/**
 * Every write-blocking scan a migration file runs on a large table, as
 * `<rule>: <statement head>`.
 *
 * @param sql - The migration file's text.
 */
export function migrationHazards(sql: string): string[] {
  const all = statements(sql);
  const hazards: string[] = [];
  const head = (statement: string): string =>
    statement.replace(/\s+/g, ' ').slice(0, 120);
  for (const statement of all) {
    const isIndex = /^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(statement);
    const concurrent = /^CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(
      statement
    );
    if (isIndex && indexesLargeTable(statement)) {
      if (!concurrent) hazards.push(`index-not-concurrent: ${head(statement)}`);
      else if (all.length > 1)
        hazards.push(`concurrent-index-not-alone: ${head(statement)}`);
    }
    if (altersLargeTable(statement)) {
      if (
        /(FOREIGN\s+KEY|\bREFERENCES\b)/i.test(statement) &&
        !/NOT\s+VALID/i.test(statement)
      ) {
        hazards.push(`foreign-key-validated-in-place: ${head(statement)}`);
      }
      if (/VALIDATE\s+CONSTRAINT/i.test(statement) && all.length > 1) {
        hazards.push(`validate-not-alone: ${head(statement)}`);
      }
    }
  }
  return hazards;
}

function w4Migrations(): string[] {
  return readdirSync(MIGRATIONS)
    .filter(
      (entry) => entry !== 'migration_lock.toml' && entry >= FIRST_W4_MIGRATION
    )
    .sort();
}

describe('Wave 4 migration safety (D-W4-10)', () => {
  it('finds the Wave 4 migrations', () => {
    expect(w4Migrations()[0]).toBe(FIRST_W4_MIGRATION);
  });

  it('runs no write-blocking scan of holdings, investor_transactions or audit_logs in any Wave 4 migration', () => {
    const found = w4Migrations().flatMap((migration) =>
      migrationHazards(
        readFileSync(join(MIGRATIONS, migration, 'migration.sql'), 'utf8')
      ).map((hazard) => `${migration}: ${hazard}`)
    );
    expect(found).toEqual([]);
  });

  it('flags each hazard it guards against, and passes the safe forms', () => {
    expect(
      migrationHazards('CREATE INDEX "h_idx" ON "holdings"("shareClassId");')
    ).toEqual([
      'index-not-concurrent: CREATE INDEX "h_idx" ON "holdings"("shareClassId");',
    ]);
    expect(
      migrationHazards(
        'CREATE UNIQUE INDEX "t_key" ON "investor_transactions"("a");'
      )
    ).toHaveLength(1);
    expect(
      migrationHazards(
        'ALTER TABLE "holdings" ADD COLUMN "x" UUID;\nCREATE INDEX CONCURRENTLY "h_idx" ON "holdings"("x");'
      )
    ).toEqual([
      'concurrent-index-not-alone: CREATE INDEX CONCURRENTLY "h_idx" ON "holdings"("x");',
    ]);
    expect(
      migrationHazards(
        'ALTER TABLE "holdings" ADD CONSTRAINT "h_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id") ON DELETE SET NULL;'
      )
    ).toHaveLength(1);
    expect(
      migrationHazards('CREATE INDEX "h_idx" ON holdings("shareClassId");')
    ).toEqual([
      'index-not-concurrent: CREATE INDEX "h_idx" ON holdings("shareClassId");',
    ]);
    expect(
      migrationHazards(
        'CREATE INDEX "h_idx" ON "public"."holdings"("shareClassId");'
      )
    ).toEqual([
      'index-not-concurrent: CREATE INDEX "h_idx" ON "public"."holdings"("shareClassId");',
    ]);
    expect(
      migrationHazards('CREATE INDEX h_idx ON ONLY public.Audit_Logs (x);')
    ).toHaveLength(1);
    expect(
      migrationHazards(
        'ALTER TABLE public.holdings ADD CONSTRAINT "h_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id");'
      )
    ).toHaveLength(1);
    expect(
      migrationHazards(
        'ALTER TABLE IF EXISTS ONLY "public"."investor_transactions" ADD CONSTRAINT "t_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id");'
      )
    ).toHaveLength(1);
    expect(
      migrationHazards(
        'ALTER TABLE "audit_logs" ADD COLUMN "zz" UUID REFERENCES "share_classes"("id");'
      )
    ).toEqual([
      'foreign-key-validated-in-place: ALTER TABLE "audit_logs" ADD COLUMN "zz" UUID REFERENCES "share_classes"("id");',
    ]);
    expect(
      migrationHazards(
        'ALTER TABLE "audit_logs" ADD COLUMN "x" UUID;\nALTER TABLE "audit_logs" VALIDATE CONSTRAINT "a_fk";'
      )
    ).toEqual([
      'validate-not-alone: ALTER TABLE "audit_logs" VALIDATE CONSTRAINT "a_fk";',
    ]);

    expect(
      migrationHazards('CREATE INDEX CONCURRENTLY "h_idx" ON "holdings"("x");')
    ).toEqual([]);
    expect(
      migrationHazards('ALTER TABLE "holdings" VALIDATE CONSTRAINT "h_fk";')
    ).toEqual([]);
    expect(
      migrationHazards(
        'ALTER TABLE "holdings" ADD CONSTRAINT "h_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id") NOT VALID;'
      )
    ).toEqual([]);
    expect(
      migrationHazards(
        'ALTER TABLE "share_classes" ADD CONSTRAINT "s_fk" FOREIGN KEY ("h") REFERENCES "holdings"("id");'
      )
    ).toEqual([]);
    expect(
      migrationHazards(
        'CREATE INDEX "hx_idx" ON holdings_archive("x");\nALTER TABLE "holdings_snapshots" ADD COLUMN "y" UUID REFERENCES "share_classes"("id");'
      )
    ).toEqual([]);
    expect(
      migrationHazards(
        'CREATE INDEX "s_idx" ON "share_classes"("fundId");\nCREATE INDEX "a_idx" ON "approval_decisions"("step");'
      )
    ).toEqual([]);
  });
});
