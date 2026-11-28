#!/usr/bin/env bun
// Bundles the server and the notify hook, injecting the version from package.json.
//
// The version used to be a literal in src/index.ts. That made package.json and the
// running server two sources of truth for the same fact, and they drifted: the
// manifests moved 0.2.0 -> 0.3.0 -> 0.3.1 while the server kept reporting 0.2.0 to
// every client, which is precisely why the drift went unnoticed for months.
//
// `define` substitutes the identifier at build time, so package.json is the only
// place a version is written.
import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

// The committed bundles. check-bundle-content.mjs reads this same list.
export const BUNDLES = [
  { entry: 'src/index.ts', file: 'index.mjs' },
  // version.ts reads __PKG_VERSION__ when bundled; inject from package.json.
  { entry: 'src/notify-hook.ts', file: 'notify-hook.mjs' },
];

// The one default output folder. A caller passes another folder to build elsewhere.
export const DEFAULT_OUT_DIR = resolve(root, 'plugin/bundle');

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  define: { __PKG_VERSION__: JSON.stringify(pkg.version) },
  absWorkingDir: root,
};

export async function buildBundles(outDir = DEFAULT_OUT_DIR) {
  mkdirSync(outDir, { recursive: true });
  await Promise.all(
    BUNDLES.map(({ entry, file }) =>
      build({ ...common, entryPoints: [entry], outfile: resolve(outDir, file) }),
    ),
  );
}

// Run as a script (`bun scripts/build.mjs`), not when imported by the check.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildBundles();
  console.log(`bundled time-mcp ${pkg.version}`);
}
