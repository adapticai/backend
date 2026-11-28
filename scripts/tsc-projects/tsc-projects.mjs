#!/usr/bin/env node
/**
 * Compiles the package as a chain of TypeScript projects, one `tsc` process
 * each, instead of one `tsc` over the whole program.
 *
 * Why: a single `tsc` holds the syntax tree and the checker state of every
 * file at once. The per-model CRUD files (`src/<Model>.ts`, written by
 * `generate:functions`) are about 2.9M lines of deeply nested object
 * literals, and they sit beside the ~440k-line TypeGraphQL-Prisma output and
 * the 9 MB Prisma client declarations. Held together that working set needs
 * more heap than the CI runner and the Docker builder grant, and it grows
 * with every model. Split into projects, each process holds only its own
 * files plus the DECLARATIONS of the projects beneath it, so the peak is the
 * largest project's, not the sum.
 *
 * The layers, derived from the import graph on every run (nothing here lists
 * a model by hand, so a new model lands in the right project by itself):
 *
 *   core   the generated TypeGraphQL-Prisma tree and everything the CRUD
 *          files import other than each other (the Apollo client, `utils`,
 *          the logger), closed over their imports.
 *   crud-N the per-model CRUD files, in shards packed to a byte budget. They
 *          import only `core`, never each other.
 *   rest   everything else (the index, custom resolvers, auth, middleware,
 *          the server), which sees `core` and the CRUD shards as
 *          declarations.
 *
 * The root file set is the one the base config selects (`tsconfig.json` for
 * the CommonJS build, `tsconfig.server.json` for the ESM build), read with the
 * compiler's own config parser, so the emitted tree is the same set of files
 * the single-program build wrote. Compiler options are inherited from that
 * base config unchanged; each project adds only `composite`, its root and
 * output directories and its build-info path.
 *
 * Usage:
 *   node scripts/tsc-projects/tsc-projects.mjs <cjs|esm> [--out-dir <dir>] [--plan-only]
 *
 * `--out-dir` writes the output somewhere other than the base config's
 * `outDir` (the CI type-check uses it, so checking never touches `dist`).
 * `--plan-only` writes the project configs under `.tsbuild/<variant>/` and
 * prints the plan without compiling, so each project can be run (and
 * measured) on its own.
 * The heap each `tsc` gets comes from `NODE_OPTIONS`, which every child
 * inherits; this script sets none of its own.
 *
 * Exit status: 0 when every project compiled, otherwise the first failing
 * project's status (or 1 for a layering violation, reported by name).
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);
const SRC = path.join(ROOT, 'src');
const GENERATED = path.join(SRC, 'generated') + path.sep;
const TSC_BIN = require.resolve('typescript/bin/tsc');

/** The base config, and its output directory, per build variant. */
const VARIANTS = {
  cjs: { config: 'tsconfig.json', outDir: 'dist' },
  esm: { config: 'tsconfig.server.json', outDir: path.join('dist', 'server') },
};

/**
 * The most source bytes one CRUD shard holds. A shard's peak resident
 * memory is a fixed cost (loading the `core` and Prisma declarations, about
 * 3.5 GB, the same as `rest`) plus the CRUD source it checks. Measured at
 * 12288 MB heap on the 2026-11-28 schema (102 models, 8 shards of ~13-24 MB):
 * every shard peaked between 3.4 and 4.4 GB, under `core` at 4.4-4.7 GB, so
 * `core` sets the build's peak and the budget leaves room for model growth.
 */
const CRUD_SHARD_BYTES = 24 * 1024 * 1024;

/**
 * Parse `argv` into the variant and the optional output directory.
 *
 * @param {string[]} argv - The arguments after the script path.
 * @returns {{ variant: keyof typeof VARIANTS, outDir: string | null, planOnly: boolean }}
 */
function parseArgs(argv) {
  const [variant, ...rest] = argv;
  if (!(variant in VARIANTS)) {
    throw new Error(
      `usage: tsc-projects.mjs <${Object.keys(VARIANTS).join('|')}> [--out-dir <dir>] [--plan-only]`
    );
  }
  let outDir = null;
  let planOnly = false;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--plan-only') {
      planOnly = true;
    } else if (rest[i] === '--out-dir' && rest[i + 1]) {
      outDir = path.resolve(ROOT, rest[i + 1]);
      i += 1;
    } else {
      throw new Error(`unknown argument: ${rest[i]}`);
    }
  }
  return { variant, outDir, planOnly };
}

/**
 * The parsed base config: its root file names and compiler options, exactly
 * as `tsc -p <config>` reads them.
 *
 * @param {string} configName - Config file name relative to the package root.
 */
function readBaseConfig(configName) {
  const configPath = path.join(ROOT, configName);
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(
          ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
        );
      },
    }
  );
  if (!parsed) throw new Error(`could not read ${configName}`);
  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
        .join('\n')
    );
  }
  return {
    configPath,
    fileNames: parsed.fileNames.map((f) => path.resolve(f)),
    options: parsed.options,
  };
}

/**
 * The source files under `src/` each file imports, resolved the way the
 * compiler resolves them. Imports of packages and of files outside `src/`
 * are not edges: they are declarations every project loads on its own.
 *
 * @param {string} file - Absolute path of a source file.
 * @param {import('typescript').CompilerOptions} options - The base options.
 * @param {Map<string, string[]>} cache - Memo of files already read.
 * @returns {string[]} Absolute paths of the imported `src/` source files.
 */
function importsOf(file, options, cache) {
  const known = cache.get(file);
  if (known) return known;
  const info = ts.preProcessFile(ts.sys.readFile(file) ?? '', true, true);
  const specifiers = [...info.importedFiles, ...info.referencedFiles].map(
    (ref) => ref.fileName
  );
  const edges = [];
  for (const specifier of specifiers) {
    const resolved = ts.resolveModuleName(
      specifier,
      file,
      options,
      ts.sys
    ).resolvedModule;
    if (!resolved || resolved.isExternalLibraryImport) continue;
    const target = path.resolve(resolved.resolvedFileName);
    if (target.startsWith(SRC + path.sep)) edges.push(target);
  }
  cache.set(file, edges);
  return edges;
}

/**
 * Every `src/` file reachable from `roots` through imports, roots included.
 *
 * @param {Iterable<string>} roots - Starting files.
 * @param {import('typescript').CompilerOptions} options - The base options.
 * @param {Map<string, string[]>} cache - Import memo.
 * @param {(file: string) => boolean} [stop] - Files not to enter (their own
 *   imports are not followed, and they are not part of the result).
 * @returns {Set<string>}
 */
function closure(roots, options, cache, stop = () => false) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file) || stop(file)) continue;
    seen.add(file);
    for (const next of importsOf(file, options, cache)) queue.push(next);
  }
  return seen;
}

/**
 * The per-model CRUD files `generate:functions` writes: `src/<Model>.ts` for
 * each Prisma model.
 *
 * @param {ReadonlySet<string>} roots - The base config's root files.
 * @returns {Set<string>}
 */
function crudFiles(roots) {
  const { Prisma } = require(
    require.resolve('@prisma/client', { paths: [ROOT] })
  );
  const files = new Set();
  for (const model of Object.values(Prisma.ModelName)) {
    const file = path.join(SRC, `${model}.ts`);
    if (roots.has(file)) files.add(file);
  }
  return files;
}

/**
 * Pack files into shards of at most `budget` source bytes, in name order, so
 * the shard a model lands in is stable from one build to the next.
 *
 * @param {Iterable<string>} files - Files to pack.
 * @param {number} budget - Byte budget per shard.
 * @returns {string[][]}
 */
function packShards(files, budget) {
  const shards = [];
  let current = [];
  let size = 0;
  for (const file of [...files].sort()) {
    const bytes = statSync(file).size;
    if (current.length > 0 && size + bytes > budget) {
      shards.push(current);
      current = [];
      size = 0;
    }
    current.push(file);
    size += bytes;
  }
  if (current.length > 0) shards.push(current);
  return shards;
}

/**
 * Split the program into `core`, the CRUD shards and `rest`, and check the
 * layering the split depends on: `core` reaches no CRUD file, and no CRUD
 * file reaches another or anything outside `core`.
 *
 * @param {string[]} fileNames - The base config's root files.
 * @param {import('typescript').CompilerOptions} options - The base options.
 * @returns {{ core: string[], shards: string[][], rest: string[] }}
 */
export function partition(fileNames, options) {
  const roots = new Set(fileNames);
  const cache = new Map();
  const crud = crudFiles(roots);
  if (crud.size === 0)
    throw new Error('no CRUD files found; run generate:functions first');

  const crudImports = new Set();
  for (const file of crud) {
    for (const target of importsOf(file, options, cache)) {
      if (crud.has(target)) {
        throw new Error(
          `layering: CRUD file ${path.relative(ROOT, file)} imports CRUD file ${path.relative(ROOT, target)}`
        );
      }
      crudImports.add(target);
    }
  }
  const generatedRoots = fileNames.filter((file) => file.startsWith(GENERATED));
  const core = closure([...generatedRoots, ...crudImports], options, cache);
  for (const file of core) {
    if (crud.has(file)) {
      throw new Error(
        `layering: core reaches CRUD file ${path.relative(ROOT, file)}`
      );
    }
  }
  const everything = closure(fileNames, options, cache);
  const rest = [...everything].filter(
    (file) => !core.has(file) && !crud.has(file)
  );
  return {
    core: [...core].sort(),
    shards: packShards(crud, CRUD_SHARD_BYTES),
    rest: rest.sort(),
  };
}

/**
 * Write one project config and return its path.
 *
 * @param {object} args
 * @param {string} args.dir - Directory the configs are written to.
 * @param {string} args.name - Project name (file stem).
 * @param {string} args.baseConfigPath - The config whose options it inherits.
 * @param {string} args.outDir - Output directory.
 * @param {string[]} args.files - The project's files.
 * @param {string[]} args.references - Config paths of the projects it builds on.
 * @param {boolean} args.composite - Whether other projects reference it.
 */
function writeProject({
  dir,
  name,
  baseConfigPath,
  outDir,
  files,
  references,
  composite,
}) {
  const configPath = path.join(dir, `${name}.json`);
  const config = {
    extends: path.relative(dir, baseConfigPath),
    compilerOptions: {
      composite,
      incremental: composite,
      rootDir: path.relative(dir, SRC),
      outDir: path.relative(dir, outDir),
      // Build info exists only for a project others reference: tsc refuses
      // the option on a project that is neither composite nor incremental.
      ...(composite ? { tsBuildInfoFile: `./${name}.tsbuildinfo` } : {}),
    },
    files: files.map((file) => path.relative(dir, file)),
    include: [],
    references: references.map((ref) => ({ path: `./${path.basename(ref)}` })),
  };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return configPath;
}

/**
 * Run `tsc -p` on one project in its own process.
 *
 * @param {string} configPath - The project's config.
 * @returns {number} The process's exit status.
 */
function compile(configPath) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [TSC_BIN, '-p', configPath], {
    stdio: 'inherit',
    env: process.env,
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(0);
  const status = result.status ?? 1;
  process.stdout.write(
    `tsc-projects: ${path.basename(configPath, '.json')} exit ${status} in ${seconds}s\n`
  );
  return status;
}

function main() {
  const {
    variant,
    outDir: outOverride,
    planOnly,
  } = parseArgs(process.argv.slice(2));
  const { config, outDir: defaultOut } = VARIANTS[variant];
  const base = readBaseConfig(config);
  const outDir = outOverride ?? path.join(ROOT, defaultOut);
  const { core, shards, rest } = partition(base.fileNames, base.options);

  const dir = path.join(ROOT, '.tsbuild', variant);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const common = { dir, baseConfigPath: base.configPath, outDir };
  const corePath = writeProject({
    ...common,
    name: 'core',
    files: core,
    references: [],
    composite: true,
  });
  const shardPaths = shards.map((files, i) =>
    writeProject({
      ...common,
      name: `crud-${i + 1}`,
      files,
      references: [corePath],
      composite: true,
    })
  );
  const restPath = writeProject({
    ...common,
    name: 'rest',
    files: rest,
    references: [corePath, ...shardPaths],
    composite: false,
  });

  process.stdout.write(
    `tsc-projects: ${variant} → ${path.relative(ROOT, outDir)}: core ${core.length} files, ` +
      `${shards.length} CRUD shards (${shards.map((s) => s.length).join('/')}), rest ${rest.length} files\n`
  );
  const projects = [corePath, ...shardPaths, restPath];
  if (planOnly) {
    process.stdout.write(
      `${projects.map((project) => path.relative(ROOT, project)).join('\n')}\n`
    );
    return;
  }
  for (const project of projects) {
    const status = compile(project);
    if (status !== 0) process.exit(status);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `tsc-projects: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exit(1);
  }
}
