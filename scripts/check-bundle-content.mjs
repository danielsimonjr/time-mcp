#!/usr/bin/env bun
// Proves the committed plugin bundles equal a fresh build, byte for byte.
//
// Builds every bundle listed in scripts/build.mjs into a temporary folder, then
// compares each file with its committed copy in plugin/bundle/. The committed
// folder is read only; the temporary folder is removed in every outcome.
//
// Exit 0: every committed file matches. Exit 1: a mismatch, a missing or extra
// file, or a failed build. A mismatch prints the first differing file and byte.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUNDLES, DEFAULT_OUT_DIR, buildBundles } from './build.mjs';

const expected = BUNDLES.map((b) => b.file).sort();
const scratch = mkdtempSync(join(tmpdir(), 'time-mcp-bundle-check-'));

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exitCode = 1;
}

function firstDifference(committed, fresh) {
  const limit = Math.min(committed.length, fresh.length);
  let offset = 0;
  while (offset < limit && committed[offset] === fresh[offset]) offset++;
  return offset;
}

try {
  await buildBundles(scratch);

  const committedNames = readdirSync(DEFAULT_OUT_DIR).sort();
  if (committedNames.join('\n') !== expected.join('\n')) {
    fail(`plugin/bundle holds [${committedNames.join(', ')}]; the build emits [${expected.join(', ')}]`);
  }

  for (const file of expected) {
    const committed = readFileSync(join(DEFAULT_OUT_DIR, file));
    const fresh = readFileSync(join(scratch, file));
    if (committed.equals(fresh)) {
      console.log(`match: plugin/bundle/${file} (${fresh.length} bytes)`);
      continue;
    }
    const offset = firstDifference(committed, fresh);
    const line = committed.subarray(0, offset).toString('latin1').split('\n').length;
    fail(
      `plugin/bundle/${file} differs from a fresh build: first difference at byte ${offset} ` +
        `(line ${line}; committed 0x${(committed[offset] ?? -1).toString(16)}, ` +
        `fresh 0x${(fresh[offset] ?? -1).toString(16)}; sizes ${committed.length} vs ${fresh.length}). ` +
        `Run "bun run bundle" and commit the result.`,
    );
  }
} catch (err) {
  fail(`bundle build failed: ${err?.message ?? err}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (process.exitCode === 0) console.log(`bundle content: ${expected.length} committed files match a fresh build`);
