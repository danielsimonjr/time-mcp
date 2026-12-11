#!/usr/bin/env bun
// Stress test of the revision store with separate processes.
// Usage: bun scripts/stress.ts --procs 4 --count 50 --runs 30 [--kill] [--clock]
//   --kill   kill one random writer at a random time in each run
//   --clock  every writer sees its wall clock step one hour forward and back
// Each writer adds <count> distinct timers, one change each. A run passes when
// every change of a live writer is in the final state, the changes of a killed
// writer form an unbroken prefix, and no temporary file or old revision stays
// beyond the stated bound. Exit code 0 only when every run passes.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const opt = (name: string, def: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : def;
};
const procs = Math.min(8, opt("procs", 4));
const count = opt("count", 50);
const runs = Math.min(30, opt("runs", 30));
const kill = args.includes("--kill");
const clock = args.includes("--clock");
const CHILD = resolve(import.meta.dir, "..", "tests", "fixtures", "writer-child.ts");
const CHILD_TIMEOUT_MS = 120_000;
/** Revisions kept below the highest one (store.ts KEEP), plus the highest, plus one unfinished. */
const MAX_REVS = 4 + 1 + 1;

function runChild(dir: string, tag: string, killAfterMs: number | null): Promise<number | null> {
  return new Promise((done) => {
    const env: Record<string, string | undefined> = { ...process.env, TIME_MCP_STATE_DIR: dir };
    if (clock) env.TIME_MCP_TEST_CLOCK_STEP = "1";
    const child = spawn(process.execPath, [CHILD, tag, String(count)], { env, stdio: ["ignore", "ignore", "inherit"], timeout: CHILD_TIMEOUT_MS });
    if (killAfterMs !== null) setTimeout(() => child.kill("SIGKILL"), killAfterMs);
    child.on("close", (code) => done(code));
  });
}

let failed = 0;
const times: number[] = [];
for (let run = 0; run < runs; run++) {
  const dir = mkdtempSync(join(tmpdir(), "time-mcp-stress-"));
  process.env.TIME_MCP_STATE_DIR = dir;
  const victim = kill ? Math.floor(Math.random() * procs) : -1;
  const t0 = performance.now();
  const codes = await Promise.all(
    Array.from({ length: procs }, (_, p) => runChild(dir, `p${p}`, p === victim ? 100 + Math.random() * 1500 : null)),
  );
  times.push(performance.now() - t0);
  const { loadState, withState } = await import("../src/state.ts");
  const problems: string[] = [];
  const timers = (await loadState()).timers;
  for (let p = 0; p < procs; p++) {
    const have = Array.from({ length: count }, (_, i) => Object.hasOwn(timers, `p${p}-${i}`));
    const n = have.filter(Boolean).length;
    if (p !== victim && (codes[p] !== 0 || n !== count)) problems.push(`writer p${p}: exit ${codes[p]}, ${n} of ${count}`);
    if (p === victim && have.some((h, i) => h && i > 0 && !have[i - 1])) problems.push(`killed writer p${p}: a gap in its changes`);
  }
  const files = readdirSync(dir);
  const revs = files.filter((f) => /^state\.r\d+\.json$/.test(f)).length;
  const temps = files.filter((f) => /^state\.[tm]\d/.test(f)).length;
  if (revs > MAX_REVS || temps > (kill ? 1 : 0)) problems.push(`left after the writers: ${revs} revisions, ${temps} temporary files`);
  await withState(() => undefined, { saveIf: () => true }); // one more change runs the removal
  const after = readdirSync(dir);
  if (after.filter((f) => /^state\.[tm]\d/.test(f)).length > 0) problems.push(`temporary files after one more change: ${after.join(" ")}`);
  if (problems.length) {
    failed++;
    console.log(`run ${run + 1}: FAIL ${problems.join("; ")}`);
  }
  for (const f of readdirSync(dir)) unlinkSync(join(dir, f));
  rmdirSync(dir);
}
times.sort((a, b) => a - b);
console.log(
  `procs ${procs} x ${count}${kill ? ", one killed" : ""}${clock ? ", clock steps" : ""}: ${runs - failed} of ${runs} runs pass; ` +
    `run time median ${times[runs >> 1].toFixed(0)} ms, max ${times[runs - 1].toFixed(0)} ms`,
);
process.exit(failed ? 1 : 0);
