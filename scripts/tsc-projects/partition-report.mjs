/**
 * Print, as JSON, what the project-split check asserts on: a tsconfig's root
 * files, the partition `tsc-projects.mjs` builds from them, and every `src/`
 * file the single program reaches. Run in its own process by
 * `tsc-projects.test.ts`, because building the module graph is minutes of
 * synchronous work on a slow host, which would block the test worker's event
 * loop past vitest's own RPC deadline.
 *
 * Usage: node scripts/tsc-projects/partition-report.mjs <tsconfig>
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { partition } from './tsc-projects.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function rootFiles(config) {
  const parsed = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, config), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  });
  if (!parsed) throw new Error(`could not read ${config}`);
  return { fileNames: parsed.fileNames.map((file) => path.resolve(file)), options: parsed.options };
}

/** Every src/ file the single program reaches: its roots plus their imports. */
function programFiles(fileNames, options) {
  const src = path.join(ROOT, 'src') + path.sep;
  const host = ts.createCompilerHost(options);
  const seen = new Set();
  const queue = [...fileNames];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const info = ts.preProcessFile(ts.sys.readFile(file) ?? '', true, true);
    for (const ref of [...info.importedFiles, ...info.referencedFiles]) {
      const resolved = ts.resolveModuleName(ref.fileName, file, options, host).resolvedModule;
      if (resolved && !resolved.isExternalLibraryImport && path.resolve(resolved.resolvedFileName).startsWith(src)) {
        queue.push(path.resolve(resolved.resolvedFileName));
      }
    }
  }
  return [...seen];
}

const config = process.argv[2];
if (!config) throw new Error('usage: partition-report.mjs <tsconfig>');
const { fileNames, options } = rootFiles(config);
const { core, shards, rest } = partition(fileNames, options);
process.stdout.write(JSON.stringify({ root: ROOT, fileNames, core, shards, rest, program: programFiles(fileNames, options) }));
