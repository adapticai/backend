/**
 * The Wave 4 migration-safety gate (D-W4-10). `prisma migrate deploy` runs
 * at container start against the live database, and a statement that blocks
 * writes on a large table while it scans or rebuilds takes the service down
 * for as long as that runs. The large tables are `holdings`,
 * `investor_transactions` and `audit_logs`.
 *
 * The gate is an allowlist, not a list of known hazards. Each migration file
 * is first normalised: `--` and `/* *\/` comments outside string literals,
 * quoted identifiers and `$tag$` bodies are removed, and the text is split
 * into statements on the `;` that sit outside them. Every statement that
 * names a large table anywhere (quoted or bare, schema-qualified, `ONLY`,
 * `IF EXISTS`, inside a string or a `$$` body included, so a `DO` block or an
 * `EXECUTE` naming one is caught) must have one of these shapes, or it is
 * flagged:
 *
 * - `ALTER TABLE <large> ADD [COLUMN] <name> <type> [NULL] [DEFAULT <literal>]`:
 *   a nullable column whose default is a constant, which PostgreSQL adds as a
 *   catalog change without rewriting or scanning the table;
 * - `ALTER TABLE <t> ADD [CONSTRAINT <name>] FOREIGN KEY (…) REFERENCES <r>
 *   […] NOT VALID`, with either `<t>` or `<r>` large: adding the key checks no
 *   existing row, so the lock it takes on both tables is held only briefly;
 * - `ALTER TABLE <large> VALIDATE CONSTRAINT <name>`, alone in its file: the
 *   validation takes SHARE UPDATE EXCLUSIVE, which refuses no read or write,
 *   but only when no other statement in the same implicit transaction (Prisma
 *   sends a file as one script) has taken a stronger lock first;
 * - `CREATE [UNIQUE] INDEX CONCURRENTLY … ON <large> …`, alone in its file:
 *   `CONCURRENTLY` cannot run inside a transaction block, and a file with one
 *   statement runs outside one.
 *
 * A multi-action `ALTER TABLE` is split on its top-level commas and each
 * action is checked on its own. On an `ALTER TABLE` of a large table every
 * action must be allowed; on an `ALTER TABLE` of any other table, each action
 * that names a large table must be a `NOT VALID` foreign key, because adding a
 * foreign key locks the table it references as well.
 *
 * Everything else that names a large table is flagged, which covers, among
 * others, a non-concurrent index, an in-place foreign-key validation, `CHECK`
 * and `UNIQUE` constraints, `SET NOT NULL`, a column `TYPE` change, a
 * `NOT NULL` or volatile-default column, triggers, `UPDATE` and `DELETE`. A
 * quoted mixed-case name such as `"Holdings"` (a different table to
 * PostgreSQL) is also flagged: the gate errs toward refusing.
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

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const DOLLAR_TAG = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * Where a quoted region that starts at `sql[i]` ends (the index just past it),
 * or `null` when no quoted region starts there. Covers `'…'` (with `''`, and
 * backslash escapes in an `E'…'` string), `"…"` (with `""`) and `$tag$…$tag$`.
 */
function quotedRegionEnd(sql: string, i: number): number | null {
  const char = sql[i];
  if (char === "'") {
    const escapes =
      /[eE]/.test(sql[i - 1] ?? '') && !IDENTIFIER_CHAR.test(sql[i - 2] ?? '');
    let j = i + 1;
    while (j < sql.length) {
      if (escapes && sql[j] === '\\') j += 2;
      else if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
      else if (sql[j] === "'") return j + 1;
      else j += 1;
    }
    return sql.length;
  }
  if (char === '"') {
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === '"' && sql[j + 1] === '"') j += 2;
      else if (sql[j] === '"') return j + 1;
      else j += 1;
    }
    return sql.length;
  }
  if (char === '$' && !IDENTIFIER_CHAR.test(sql[i - 1] ?? '')) {
    const tag = sql.slice(i).match(DOLLAR_TAG);
    if (!tag) return null;
    const close = sql.indexOf(tag[0], i + tag[0].length);
    return close === -1 ? sql.length : close + tag[0].length;
  }
  return null;
}

/**
 * The text with every `--` and (nested) `/* *\/` comment outside a quoted
 * region replaced by a space.
 */
function withoutComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const quotedEnd = quotedRegionEnd(sql, i);
    if (quotedEnd !== null) {
      out += sql.slice(i, quotedEnd);
      i = quotedEnd;
    } else if (sql.startsWith('--', i)) {
      const newline = sql.indexOf('\n', i);
      out += ' ';
      i = newline === -1 ? sql.length : newline;
    } else if (sql.startsWith('/*', i)) {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql.startsWith('/*', j)) {
          depth += 1;
          j += 2;
        } else if (sql.startsWith('*/', j)) {
          depth -= 1;
          j += 2;
        } else j += 1;
      }
      out += ' ';
      i = j;
    } else {
      out += sql[i];
      i += 1;
    }
  }
  return out;
}

/**
 * The pieces of `text` between each `separator` that sits outside a quoted
 * region (and, for `,`, outside parentheses), trimmed, empty pieces dropped.
 * With `keepSeparator`, each piece keeps the separator that ends it.
 */
function splitTopLevel(
  text: string,
  separator: ';' | ',',
  keepSeparator: boolean
): string[] {
  const pieces: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  const push = (end: number): void => {
    const piece = text.slice(start, end).trim();
    if (piece.replace(/;$/, '').trim().length > 0) pieces.push(piece);
  };
  while (i < text.length) {
    const quotedEnd = quotedRegionEnd(text, i);
    if (quotedEnd !== null) {
      i = quotedEnd;
      continue;
    }
    const char = text[i];
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (char === separator && (separator === ';' || depth === 0)) {
      push(keepSeparator ? i + 1 : i);
      start = i + 1;
    }
    i += 1;
  }
  push(text.length);
  return pieces;
}

/** A migration's executable statements, comments removed, each with its `;`. */
function statements(sql: string): string[] {
  return splitTopLevel(withoutComments(sql), ';', true);
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const QUALIFIED = String.raw`${IDENT}(?:\s*\.\s*${IDENT})*`;
const PRECISION = String.raw`(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))`;

/** Whether a (possibly schema-qualified, possibly quoted) name is a large table. */
function isLargeName(qualified: string): boolean {
  const last = qualified.split('.').pop()?.trim() ?? '';
  const name = last.startsWith('"')
    ? last.slice(1, -1).replace(/""/g, '"')
    : last;
  return LARGE_TABLES.some((table) => table === name.toLowerCase());
}

/** Whether the text names a large table anywhere, quoted or bare. */
function namesLargeTable(text: string): boolean {
  return LARGE_TABLES.some((table) =>
    new RegExp(`(?<![A-Za-z0-9_$])"?${table}"?(?![A-Za-z0-9_$])`, 'i').test(
      text
    )
  );
}

const SERIAL_TYPE = /^(small|big)?serial[248]?$/i;
const TYPE = String.raw`(?<type>${QUALIFIED}(?:\s+(?:VARYING|PRECISION))?${PRECISION}?(?:\s+WITH(?:OUT)?\s+TIME\s+ZONE)?(?:\s*\[\s*\d*\s*\])*)`;
const LITERAL = String.raw`(?:-?\d+(?:\.\d+)?|'(?:[^']|'')*'(?:\s*::\s*${QUALIFIED}${PRECISION}?)?|TRUE|FALSE|NULL)`;
const ADD_COLUMN = new RegExp(
  String.raw`^ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?<name>${IDENT})\s+${TYPE}(?:\s+NULL)?(?:\s+DEFAULT\s+${LITERAL})?(?:\s+NULL)?$`,
  'i'
);
const CONSTRAINT_WORD = /^(CONSTRAINT|FOREIGN|CHECK|UNIQUE|PRIMARY|EXCLUDE)$/i;
const FK_ACTION = String.raw`(?:NO\s+ACTION|RESTRICT|CASCADE|SET\s+NULL|SET\s+DEFAULT)`;
const COLUMNS = String.raw`\(\s*${IDENT}(?:\s*,\s*${IDENT})*\s*\)`;
const FOREIGN_KEY_NOT_VALID = new RegExp(
  String.raw`^ADD\s+(?:CONSTRAINT\s+${IDENT}\s+)?FOREIGN\s+KEY\s*${COLUMNS}\s*REFERENCES\s+${QUALIFIED}\s*(?:${COLUMNS})?(?:\s+(?:MATCH\s+(?:FULL|SIMPLE)|ON\s+(?:DELETE|UPDATE)\s+${FK_ACTION}|NOT\s+DEFERRABLE|DEFERRABLE|INITIALLY\s+(?:DEFERRED|IMMEDIATE)))*\s+NOT\s+VALID$`,
  'i'
);
const FOREIGN_KEY =
  /^ADD\s+(CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\b|\bREFERENCES\b/i;
const VALIDATE = new RegExp(
  String.raw`^VALIDATE\s+CONSTRAINT\s+${IDENT}$`,
  'i'
);
const ALTER_TABLE = new RegExp(
  String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?<target>${QUALIFIED})(?:\s*\*)?\s+(?<actions>[\s\S]*?)\s*;?$`,
  'i'
);
const CREATE_INDEX = new RegExp(
  String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?<concurrently>CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:(?!ON\s)${IDENT}\s+)?ON\s+(?:ONLY\s+)?(?<target>${QUALIFIED})`,
  'i'
);

/** Whether an action is a nullable, constant-default column add. */
function isSafeAddColumn(action: string): boolean {
  const groups = action.match(ADD_COLUMN)?.groups;
  if (!groups) return false;
  const name = groups.name ?? '';
  if (!name.startsWith('"') && CONSTRAINT_WORD.test(name)) return false;
  return !SERIAL_TYPE.test((groups.type ?? '').trim());
}

/**
 * The rule a statement naming a large table breaks, or `null` when it has
 * one of the allowed shapes. `alone` is whether it is its file's only
 * statement.
 */
function brokenRule(statement: string, alone: boolean): string | null {
  const flat = statement.replace(/\s+/g, ' ').trim();
  const index = flat.match(CREATE_INDEX)?.groups;
  if (index) {
    if (!isLargeName(index.target ?? '')) return 'not-allowlisted';
    if (!index.concurrently) return 'index-not-concurrent';
    return alone ? null : 'concurrent-index-not-alone';
  }
  const alter = flat.match(ALTER_TABLE)?.groups;
  if (!alter) return 'not-allowlisted';
  const largeTarget = isLargeName(alter.target ?? '');
  const actions = splitTopLevel(alter.actions ?? '', ',', false);
  for (const action of actions) {
    if (FOREIGN_KEY_NOT_VALID.test(action)) continue;
    if (largeTarget && VALIDATE.test(action)) {
      if (actions.length > 1 || !alone) return 'validate-not-alone';
      continue;
    }
    if (largeTarget && isSafeAddColumn(action)) continue;
    if (!largeTarget && !namesLargeTable(action)) continue;
    if (FOREIGN_KEY.test(action)) return 'foreign-key-validated-in-place';
    return 'not-allowlisted';
  }
  return null;
}

/**
 * Every statement in a migration file that names a large table without one
 * of the allowed shapes, as `<rule>: <statement, whitespace collapsed>`.
 *
 * @param sql - The migration file's text.
 */
export function migrationHazards(sql: string): string[] {
  const all = statements(sql);
  const hazards: string[] = [];
  for (const statement of all) {
    if (!namesLargeTable(statement)) continue;
    const rule = brokenRule(statement, all.length === 1);
    if (rule) {
      hazards.push(
        `${rule}: ${statement.replace(/\s+/g, ' ').trim().slice(0, 120)}`
      );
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

/** The rule names a hazard list carries, in order. */
const rules = (hazards: string[]): string[] =>
  hazards.map((hazard) => hazard.slice(0, hazard.indexOf(':')));

describe('Wave 4 migration safety (D-W4-10)', () => {
  it('finds the Wave 4 migrations', () => {
    expect(w4Migrations()[0]).toBe(FIRST_W4_MIGRATION);
  });

  it('gives every statement naming holdings, investor_transactions or audit_logs in a Wave 4 migration an allowed shape', () => {
    const found = w4Migrations().flatMap((migration) =>
      migrationHazards(
        readFileSync(join(MIGRATIONS, migration, 'migration.sql'), 'utf8')
      ).map((hazard) => `${migration}: ${hazard}`)
    );
    expect(found).toEqual([]);
  });

  it('reports the statement it flags', () => {
    expect(
      migrationHazards('CREATE INDEX "h_idx" ON "holdings"("shareClassId");')
    ).toEqual([
      'index-not-concurrent: CREATE INDEX "h_idx" ON "holdings"("shareClassId");',
    ]);
  });

  it.each<[string, string, string[]]>([
    [
      'a non-concurrent index',
      'CREATE INDEX "h_idx" ON "holdings"("shareClassId");',
      ['index-not-concurrent'],
    ],
    [
      'a non-concurrent unique index',
      'CREATE UNIQUE INDEX "t_key" ON "investor_transactions"("a");',
      ['index-not-concurrent'],
    ],
    [
      'a concurrent index sharing its file',
      'ALTER TABLE "holdings" ADD COLUMN "x" UUID;\nCREATE INDEX CONCURRENTLY "h_idx" ON "holdings"("x");',
      ['concurrent-index-not-alone'],
    ],
    [
      'an in-place foreign key',
      'ALTER TABLE "holdings" ADD CONSTRAINT "h_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id") ON DELETE SET NULL;',
      ['foreign-key-validated-in-place'],
    ],
    [
      'an unquoted table name',
      'CREATE INDEX "h_idx" ON holdings("shareClassId");',
      ['index-not-concurrent'],
    ],
    [
      'a schema-qualified quoted name',
      'CREATE INDEX "h_idx" ON "public"."holdings"("shareClassId");',
      ['index-not-concurrent'],
    ],
    [
      'ON ONLY with a bare mixed-case qualified name',
      'CREATE INDEX h_idx ON ONLY public.Audit_Logs (x);',
      ['index-not-concurrent'],
    ],
    [
      'a schema-qualified in-place foreign key',
      'ALTER TABLE public.holdings ADD CONSTRAINT "h_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id");',
      ['foreign-key-validated-in-place'],
    ],
    [
      'IF EXISTS ONLY on a qualified name',
      'ALTER TABLE IF EXISTS ONLY "public"."investor_transactions" ADD CONSTRAINT "t_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id");',
      ['foreign-key-validated-in-place'],
    ],
    [
      'an inline REFERENCES on an added column',
      'ALTER TABLE "audit_logs" ADD COLUMN "zz" UUID REFERENCES "share_classes"("id");',
      ['foreign-key-validated-in-place'],
    ],
    [
      'a validation sharing its file',
      'ALTER TABLE "audit_logs" ADD COLUMN "x" UUID;\nALTER TABLE "audit_logs" VALIDATE CONSTRAINT "a_fk";',
      ['validate-not-alone'],
    ],
    [
      'an in-place foreign key on another table referencing a large one',
      'ALTER TABLE "share_classes" ADD CONSTRAINT "s_fk" FOREIGN KEY ("h") REFERENCES "holdings"("id");',
      ['foreign-key-validated-in-place'],
    ],
    [
      'falsifier probe: a NOT VALID key masking an in-place key in one ALTER',
      'ALTER TABLE "holdings" ADD COLUMN "zz_a" UUID, ADD CONSTRAINT "zz_f1" FOREIGN KEY ("zz_a") REFERENCES "share_classes"("id") NOT VALID, ADD CONSTRAINT "zz_f2" FOREIGN KEY ("holderAccountId") REFERENCES "holder_accounts"("id");',
      ['foreign-key-validated-in-place'],
    ],
    [
      'falsifier probe: a block comment between CREATE and INDEX',
      'CREATE /* x */ INDEX "zz_cmt_idx" ON holdings("holderAccountId");',
      ['index-not-concurrent'],
    ],
    [
      'falsifier probe: a trailing comment hiding the next statement',
      'ALTER TABLE "share_classes" ADD COLUMN "zz" INT; -- note\nCREATE INDEX "zz_tr_idx" ON "holdings"("holderAccountId");',
      ['index-not-concurrent'],
    ],
    [
      'a CHECK constraint',
      'ALTER TABLE "holdings" ADD CONSTRAINT "zz_chk" CHECK ("shareClassId" IS NOT NULL);',
      ['not-allowlisted'],
    ],
    [
      'a UNIQUE constraint',
      'ALTER TABLE "holdings" ADD CONSTRAINT "zz_uq" UNIQUE ("shareClassId");',
      ['not-allowlisted'],
    ],
    [
      'SET NOT NULL',
      'ALTER TABLE "investor_transactions" ALTER COLUMN "shareClassId" SET NOT NULL;',
      ['not-allowlisted'],
    ],
    [
      'a column TYPE change',
      'ALTER TABLE "audit_logs" ALTER COLUMN "organizationId" TYPE TEXT;',
      ['not-allowlisted'],
    ],
    [
      'a NOT NULL column with a volatile default',
      'ALTER TABLE "holdings" ADD COLUMN "zz" UUID NOT NULL DEFAULT gen_random_uuid();',
      ['not-allowlisted'],
    ],
    [
      'a serial column',
      'ALTER TABLE "holdings" ADD COLUMN "zz" BIGSERIAL;',
      ['not-allowlisted'],
    ],
    [
      'an index built inside a DO block',
      'DO $$ BEGIN CREATE INDEX "zz_do_idx" ON "holdings"("x"); END $$;',
      ['not-allowlisted'],
    ],
  ])('flags %s', (_name, sql, expected) => {
    expect(rules(migrationHazards(sql))).toEqual(expected);
  });

  it.each<[string, string]>([
    [
      'a concurrent index alone in its file',
      'CREATE INDEX CONCURRENTLY "h_idx" ON "holdings"("x");',
    ],
    [
      'a validation alone in its file',
      'ALTER TABLE "holdings" VALIDATE CONSTRAINT "h_fk";',
    ],
    [
      'a NOT VALID foreign key',
      'ALTER TABLE "holdings" ADD CONSTRAINT "h_fk" FOREIGN KEY ("x") REFERENCES "share_classes"("id") ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;',
    ],
    [
      'a NOT VALID foreign key on another table referencing a large one',
      'ALTER TABLE "share_classes" ADD CONSTRAINT "s_fk" FOREIGN KEY ("h") REFERENCES "holdings"("id") NOT VALID;',
    ],
    [
      'nullable columns with constant defaults, in one ALTER',
      'ALTER TABLE "holdings" ADD COLUMN "a" UUID, ADD COLUMN "b" DECIMAL(65,30) DEFAULT 0, ADD "c" TEXT DEFAULT \'x\', ADD COLUMN "d" TIMESTAMP(3) NULL, ADD COLUMN "e" "ShareClassStatus" DEFAULT \'OPEN\'::"ShareClassStatus";',
    ],
    [
      'look-alike table names',
      'CREATE INDEX "hx_idx" ON holdings_archive("x");\nALTER TABLE "holdings_snapshots" ADD COLUMN "y" UUID REFERENCES "share_classes"("id");',
    ],
    [
      'statements on other tables only',
      'CREATE INDEX "s_idx" ON "share_classes"("fundId");\nCREATE INDEX "a_idx" ON "approval_decisions"("step");',
    ],
    [
      'a large table named only in comments',
      '-- holdings is untouched here\n/* nor is "audit_logs" */\nCREATE INDEX "s_idx" ON "share_classes"("fundId");',
    ],
  ])('passes %s', (_name, sql) => {
    expect(migrationHazards(sql)).toEqual([]);
  });
});
