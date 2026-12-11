// Fault injection against the shipped bundles under node (a preload patches fs):
// a folder that refuses writes and a full disk, and a slow disk.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { StdioClient, snapshot, textOf } from "./fixtures/stdio-client.js";

const BUNDLES = resolve(import.meta.dir, "..", "plugin", "bundle");
const FAULT = pathToFileURL(resolve(import.meta.dir, "fixtures", "fault.mjs")).href;
let dir: string;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "time-mcp-fault-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const faultEnv = (spec: object[], extra: Record<string, string> = {}) => ({
  TIME_MCP_STATE_DIR: dir, NODE_OPTIONS: `--import ${FAULT}`, FAULT_DIR: dir, FAULT_SPEC: JSON.stringify(spec), ...extra,
});
const due = { label: "tea", started_at: "2020-01-01T00:00:00.000Z", expires_at: "2020-01-01T00:05:00.000Z", cancelled_at: null };

async function seed(): Promise<string> {
  const c = new StdioClient(join(BUNDLES, "index.mjs"), { TIME_MCP_STATE_DIR: dir });
  await c.initialize();
  const r = await c.request("tools/call", { name: "timer_start", arguments: { duration: "1h" } });
  const id = JSON.parse(textOf(r)).timer_id as string;
  await c.close();
  return id;
}

describe("a folder that refuses writes, and a full disk", () => {
  for (const code of ["EACCES", "EPERM", "EROFS", "ENOSPC"]) {
    it(`${code}: every changing tool fails with one clear message and changes nothing; reads still answer`, async () => {
      const id = await seed();
      const before = snapshot(dir);
      const c = new StdioClient(join(BUNDLES, "index.mjs"), faultEnv([{ fn: "openSync", flags: "wx", code }]));
      await c.initialize();
      const calls: Array<[string, Record<string, unknown>]> = [
        ["timer_start", { duration: "5m" }], ["stopwatch_start", {}], ["alarm_set", { when: "in 2 hours" }], ["timer_cancel", { timer_id: id }],
      ];
      const t0 = performance.now();
      for (const [name, args] of calls) {
        const r = await c.request("tools/call", { name, arguments: args });
        expect({ name, isError: r.result?.isError }).toEqual({ name, isError: true });
        expect(JSON.parse(textOf(r)).error).toMatch(new RegExp(`^Cannot write to the state folder .+ \\(${code}\\); nothing was changed$`));
      }
      expect(performance.now() - t0).toBeLessThan(3000); // a refusal fails fast: no retry loop on a denied create
      const list = await c.request("tools/call", { name: "timer_list", arguments: {} });
      expect(JSON.parse(textOf(list)).count).toBe(1);
      expect(snapshot(dir)).toBe(before);
      expect(await c.close()).toBe(0);
    }, 60_000);

    it(`${code}: the hook prints nothing, exits 0 and changes nothing`, () => {
      writeFileSync(join(dir, "state.json"), JSON.stringify({ timers: { tea00001: due }, stopwatches: {}, alarms: {} }));
      const before = snapshot(dir);
      const r = spawnSync("node", [join(BUNDLES, "notify-hook.mjs")], { env: { ...process.env, ...faultEnv([{ fn: "openSync", flags: "wx", code }]) }, input: "{}", encoding: "utf8", timeout: 20_000 });
      expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "" });
      expect(snapshot(dir)).toBe(before);
    }, 30_000);
  }
});

describe("a slow disk", () => {
  it("the hook gives up at TIME_MCP_HOOK_TIMEOUT_MS: it prints nothing, marks nothing and exits 0 soon after", () => {
    writeFileSync(join(dir, "state.json"), JSON.stringify({ timers: { tea00001: due }, stopwatches: {}, alarms: {} }));
    const env = { ...process.env, ...faultEnv([{ fn: "openSync", flags: "wx", ms: 400 }], { TIME_MCP_HOOK_TIMEOUT_MS: "300" }) };
    const t0 = performance.now();
    const r = spawnSync("node", [join(BUNDLES, "notify-hook.mjs")], { env, input: "{}", encoding: "utf8", timeout: 30_000 });
    const ms = performance.now() - t0;
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "" });
    expect(ms).toBeLessThan(1800); // the bound, one slow operation, and the start of node
    // The record stays due: the next hook with a fast disk announces it.
    const next = spawnSync("node", [join(BUNDLES, "notify-hook.mjs")], { env: { ...process.env, TIME_MCP_STATE_DIR: dir }, input: "{}", encoding: "utf8", timeout: 30_000 });
    expect(next.stdout).toContain("(tea00001) expired");
  }, 60_000);
});
