/**
 * The project split the build compiles (scripts/tsc-projects/tsc-projects.mjs),
 * read from the real tree after codegen: every file the single-program build
 * compiled lands in exactly one project, the CRUD files are exactly the
 * per-model files, and the layering the split depends on holds (`core`
 * reaches no CRUD file, no CRUD file reaches another). A file left out would
 * be missing from `dist`; a file in two projects would be emitted twice.
 */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, '..', '..');
// Resolving the whole module graph (~9,000 files) takes about 20 s on a quiet
// machine and over 140 s on a hosted runner under coverage, so the budget is
// sized for the slow host. The work runs in its own process
// (partition-report.mjs), so the test worker's event loop stays free to
// answer vitest.
const PARTITION_TIMEOUT_MS = 600_000;
const REPORT = path.join(__dirname, 'partition-report.mjs');
const MAX_REPORT_BYTES = 512 * 1024 * 1024;

interface PartitionReport {
  fileNames: string[];
  core: string[];
  shards: string[][];
  rest: string[];
  program: string[];
}

async function report(config: string): Promise<PartitionReport> {
  const { stdout } = await promisify(execFile)(process.execPath, [REPORT, config], {
    cwd: ROOT,
    maxBuffer: MAX_REPORT_BYTES,
  });
  return JSON.parse(stdout) as PartitionReport;
}

describe.each(['tsconfig.json', 'tsconfig.server.json'])(
  'the tsc project split of %s',
  (config) => {
    it(
      'puts every compiled file in exactly one project, the CRUD files in the shards, and keeps the layering',
      async () => {
        const { fileNames, core, shards, rest, program } = await report(config);
        const crud = shards.flat();
        const all = [...core, ...crud, ...rest];

        expect(new Set(all).size).toBe(all.length);
        expect(new Set(all)).toEqual(new Set(program));

        const { Prisma } = require('@prisma/client') as {
          Prisma: { ModelName: Record<string, string> };
        };
        const models = Object.values(Prisma.ModelName).filter((model) =>
          fileNames.includes(path.join(ROOT, 'src', `${model}.ts`))
        );
        expect(crud.map((file) => path.basename(file, '.ts')).sort()).toEqual(
          [...models].sort()
        );
        expect(core.some((file) => crud.includes(file))).toBe(false);
        expect(rest).toContain(path.join(ROOT, 'src', 'index.ts'));
        expect(core).toContain(path.join(ROOT, 'src', 'client.ts'));
        expect(shards.length).toBeGreaterThan(1);
      },
      PARTITION_TIMEOUT_MS
    );
  }
);
