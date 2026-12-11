// Every tool that changes state, forced to lose its first attempt: the child stops after its
// read (TIME_MCP_TEST_PAUSE), another change commits, the child resumes, loses the number and
// applies its change again. The result it returns must match the stored state, with no double effect.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadState, withState } from "../src/state.js";

const TOOL = resolve(import.meta.dir, "fixtures", "tool-child.ts");
const HOOK = resolve(import.meta.dir, "..", "src", "notify-hook.ts");
const LIMIT_MS = 20_000;
let tmp: string;
let signals: string;
const savedDir = process.env.TIME_MCP_STATE_DIR;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-retry-"));
  signals = mkdtempSync(join(tmpdir(), "time-mcp-signal-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
});
afterEach(() => {
  if (savedDir === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = savedDir;
  rmSync(tmp, { recursive: true, force: true });
  rmSync(signals, { recursive: true, force: true });
});

const FUTURE = "2099-01-01T00:00:00.000Z";
const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: FUTURE, cancelled_at: null };
const stopwatch = { label: null, started_at: "2030-01-01T00:00:00.000Z", stopped_at: null };
const alarm = { label: null, fires_at: FUTURE, cancelled_at: null };

/** Run argv as a child that pauses after its read; run `during` in the pause; return its stdout. */
async function withLoss(argv: string[], during: () => Promise<unknown>): Promise<string> {
  const flag = join(signals, "read");
  const child = spawn(process.execPath, argv, {
    env: { ...process.env, TIME_MCP_STATE_DIR: tmp, TIME_MCP_TEST_PAUSE: `read:${flag}` },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: LIMIT_MS,
  });
  child.stdin.end();
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  const done = new Promise<number | null>((r) => child.on("close", (c) => r(c)));
  const until = Date.now() + LIMIT_MS;
  while (!existsSync(`${flag}.at`)) {
    if (Date.now() > until) throw new Error("the child never reached its read");
    await Bun.sleep(5);
  }
  await during();
  writeFileSync(`${flag}.go`, "");
  expect(await done).toBe(0);
  return out;
}

const other = () => withState((s) => { s.timers.other001 = timer; });
const seed = () => withState((s) => { s.timers.t0000001 = timer; s.stopwatches.w0000001 = stopwatch; s.alarms.a0000001 = alarm; });

describe("a tool that loses its first attempt returns the winning attempt's result", () => {
  for (const [tool, kind, idKey, args] of [
    ["timer_start", "timers", "timer_id", { duration: "5m" }],
    ["stopwatch_start", "stopwatches", "stopwatch_id", {}],
    ["alarm_set", "alarms", "alarm_id", { when: FUTURE }],
  ] as const) {
    it(`${tool}: one new record, the id it returns`, async () => {
      await seed();
      const out = JSON.parse(await withLoss([TOOL, tool, JSON.stringify(args)], other));
      const s = await loadState();
      expect(out.status).toBe("ok");
      expect(Object.keys(s[kind]).length).toBe(kind === "timers" ? 3 : 2); // seed (+ other) + one
      expect(Object.hasOwn(s[kind], out[idKey])).toBe(true);
      expect(Object.hasOwn(s.timers, "other001")).toBe(true);
    }, LIMIT_MS * 2);
  }

  for (const [tool, kind, idKey, field, view] of [
    ["timer_cancel", "timers", "timer_id", "cancelled_at", "timer"],
    ["stopwatch_stop", "stopwatches", "stopwatch_id", "stopped_at", "stopwatch"],
    ["alarm_cancel", "alarms", "alarm_id", "cancelled_at", "alarm"],
  ] as const) {
    it(`${tool}: a record created during the pause is found, and the stored time is the returned one`, async () => {
      const id = `${kind.slice(0, 1)}late0001`;
      const out = JSON.parse(await withLoss([TOOL, tool, JSON.stringify({ [idKey]: id })], () =>
        withState((s) => { (s[kind] as Record<string, unknown>)[id] = kind === "timers" ? timer : kind === "alarms" ? alarm : stopwatch; })));
      const rec = (await loadState())[kind][id] as Record<string, unknown>;
      expect(out.status).toBe("ok");
      expect(typeof rec[field]).toBe("string");
      expect(JSON.stringify(out[view])).toContain(String(rec[field]).slice(0, 19));
    }, LIMIT_MS * 2);
  }
});

describe("the notify hook racing alarm_cancel", () => {
  it("an alarm cancelled while the hook is between read and commit is never announced or brought back", async () => {
    await withState((s) => { s.alarms.due00001 = { label: null, fires_at: new Date(Date.now() - 60_000).toISOString(), cancelled_at: null }; });
    const out = await withLoss([HOOK], () => withState((s) => { s.alarms.due00001.cancelled_at = new Date().toISOString(); }));
    expect(out).toBe("");
    const rec = (await loadState()).alarms.due00001;
    expect(rec.cancelled_at).not.toBeNull();
    expect(rec.notified_at ?? null).toBeNull();
  }, LIMIT_MS * 2);
});
