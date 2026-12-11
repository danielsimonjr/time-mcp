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
import { mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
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

// Each writer's stderr and exit code go to <logs>/run<R>-<tag>.log (always written; kept for
// writers that exit non-zero, so every failure can be classified by its message).
const LOGS = mkdtempSync(join(tmpdir(), "time-mcp-stresslogs-"));

function runChild(dir: string, tag: string, killAfterMs: number | null, log: string): Promise<number | null> {
  return new Promise((done) => {
    const env: Record<string, string | undefined> = { ...process.env, NODE_ENV: "test", TIME_MCP_STATE_DIR: dir, TIME_MCP_TEST_ROUNDS: "1" };
    if (clock) env.TIME_MCP_TEST_CLOCK_STEP = "1";
    const t0 = performance.now();
    const child = spawn(process.execPath, [CHILD, tag, String(count)], { env, stdio: ["ignore", "ignore", "pipe"], timeout: CHILD_TIMEOUT_MS });
    let err = "";
    child.stderr?.on("data", (d) => { err += d; });
    if (killAfterMs !== null) setTimeout(() => child.kill("SIGKILL"), killAfterMs);
    child.on("close", (code, signal) => {
      writeFileSync(log, `exit ${code} signal ${signal} after ${(performance.now() - t0).toFixed(0)} ms\n${err}`);
      done(code);
    });
  });
}

/** The first line of a writer's stderr that names an error, for the summary. */
function reason(log: string): string {
  const text = readFileSync(log, "utf8");
  return (text.split("\n").find((l) => /error|Error|SELF-SEEN/.test(l)) ?? "no message").trim().slice(0, 200);
}

let failed = 0;
let exits = 0;
let lostRuns = 0;
const rounds: number[] = [];
const pct = (q: number) => { const s = [...rounds].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; };
const times: number[] = [];
for (let run = 0; run < runs; run++) {
  const dir = mkdtempSync(join(tmpdir(), "time-mcp-stress-"));
  process.env.TIME_MCP_STATE_DIR = dir;
  const victim = kill ? Math.floor(Math.random() * procs) : -1;
  const t0 = performance.now();
  const logOf = (p: number) => join(LOGS, `run${run + 1}-p${p}.log`);
  const codes = await Promise.all(
    Array.from({ length: procs }, (_, p) => runChild(dir, `p${p}`, p === victim ? 100 + Math.random() * 1500 : null, logOf(p))),
  );
  times.push(performance.now() - t0);
  const { loadState, withState } = await import("../src/state.ts");
  const problems: string[] = [];
  const timers = (await loadState()).timers;
  for (let p = 0; p < procs; p++) {
    const have = Array.from({ length: count }, (_, i) => Object.hasOwn(timers, `p${p}-${i}`));
    const n = have.filter(Boolean).length;
    // LOST: a change the writer was told is committed is missing, or a gap.
    const committed = codes[p] === 0 ? count : Number(/COMMITTED (\d+)/.exec(readFileSync(logOf(p), "utf8"))?.[1] ?? 0);
    if (have.slice(0, committed).some((h) => !h) || have.some((h, i) => h && i > 0 && !have[i - 1])) {
      problems.push(`LOST writer p${p}: ${n} of ${count}, ${committed} committed`);
    }
    if (p !== victim && codes[p] !== 0) {
      exits++;
      problems.push(`EXIT writer p${p}: exit ${codes[p]}, ${n} of ${count}: ${reason(logOf(p))} (log ${logOf(p)})`);
    } else if (p !== victim && n !== count) problems.push(`LOST writer p${p}: exit 0 but ${n} of ${count}`);
    // Rounds lost before each committed change of this writer.
    const list = /ROUNDS ([\d,]*)/.exec(readFileSync(logOf(p), "utf8"))?.[1] ?? "";
    for (const r of list.split(",").filter(Boolean)) rounds.push(Number(r));
    if (p === victim || (codes[p] === 0 && n === count)) rmSync(logOf(p), { force: true });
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
    if (problems.some((p) => p.startsWith("LOST") || !p.startsWith("EXIT"))) lostRuns++;
    console.log(`run ${run + 1}: FAIL ${problems.join("; ")}`);
  }
  for (const f of readdirSync(dir)) unlinkSync(join(dir, f));
  rmdirSync(dir);
}
times.sort((a, b) => a - b);
console.log(
  `procs ${procs} x ${count}${kill ? ", one killed" : ""}${clock ? ", clock steps" : ""}: ${runs - failed} of ${runs} runs pass; ` +
    `${lostRuns} runs with a lost update or litter, ${exits} writer exits; rounds lost per change median ${pct(0.5)}, p99 ${pct(0.99)}, max ${pct(1)}; run time median ${times[runs >> 1].toFixed(0)} ms, max ${times[runs - 1].toFixed(0)} ms`,
);
if (readdirSync(LOGS).length === 0) rmdirSync(LOGS);
else console.log(`writer logs: ${LOGS}`);
process.exit(failed ? 1 : 0);
