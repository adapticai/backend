/**
 * The project split the build compiles (scripts/tsc-projects/tsc-projects.mjs),
 * read from the real tree after codegen: every file the single-program build
 * compiled lands in exactly one project, the CRUD files are exactly the
 * per-model files, and the layering the split depends on holds (`core`
 * reaches no CRUD file, no CRUD file reaches another). A file left out would
 * be missing from `dist`; a file in two projects would be emitted twice.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The module is plain ESM JavaScript run by node directly; vitest loads it as is.
import { partition } from './tsc-projects.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript') as typeof import('typescript');
const ROOT = path.resolve(__dirname, '..', '..');
// Resolving the whole module graph (~9,000 files) takes about 25 s on a quiet
// machine and 140 s on a hosted runner under coverage instrumentation, so the
// budget is sized for the slow host, not the fast one.
const PARTITION_TIMEOUT_MS = 600_000;

function rootFiles(config: string): {
  fileNames: string[];
  options: import('typescript').CompilerOptions;
} {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path.join(ROOT, config),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => undefined,
    }
  );
  if (!parsed) throw new Error(`could not read ${config}`);
  return {
    fileNames: parsed.fileNames.map((file) => path.resolve(file)),
    options: parsed.options,
  };
}

/** Every src/ file the single program reaches: its roots plus their imports. */
function programFiles(
  fileNames: string[],
  options: import('typescript').CompilerOptions
): Set<string> {
  const src = path.join(ROOT, 'src') + path.sep;
  const host = ts.createCompilerHost(options);
  const seen = new Set<string>();
  const queue = [...fileNames];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const info = ts.preProcessFile(ts.sys.readFile(file) ?? '', true, true);
    for (const ref of [...info.importedFiles, ...info.referencedFiles]) {
      const resolved = ts.resolveModuleName(
        ref.fileName,
        file,
        options,
        host
      ).resolvedModule;
      if (
        resolved &&
        !resolved.isExternalLibraryImport &&
        path.resolve(resolved.resolvedFileName).startsWith(src)
      ) {
        queue.push(path.resolve(resolved.resolvedFileName));
      }
    }
  }
  return seen;
}

describe.each(['tsconfig.json', 'tsconfig.server.json'])(
  'the tsc project split of %s',
  (config) => {
    it(
      'puts every compiled file in exactly one project, the CRUD files in the shards, and keeps the layering',
      () => {
        const { fileNames, options } = rootFiles(config);
        const { core, shards, rest } = partition(fileNames, options);
        const crud = shards.flat();
        const all = [...core, ...crud, ...rest];

        expect(new Set(all).size).toBe(all.length);
        expect(new Set(all)).toEqual(programFiles(fileNames, options));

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
