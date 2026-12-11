// The notify hook (the shipped bundle, under node) with other writers.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadState, withState } from "../src/state.js";

const BUNDLE = resolve(import.meta.dir, "..", "plugin", "bundle", "notify-hook.mjs");
const LIMIT_MS = 30_000;
let tmp: string;
const savedDir = process.env.TIME_MCP_STATE_DIR;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-hookrace-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
});

afterEach(() => {
  if (savedDir === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = savedDir;
  rmSync(tmp, { recursive: true, force: true });
});

const due = { label: null, fires_at: new Date(Date.now() - 60_000).toISOString(), cancelled_at: null };
const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };

function hook(extra: Record<string, string> = {}): Promise<string> {
  return new Promise((done) => {
    const child = spawn("node", [BUNDLE], { env: { ...process.env, TIME_MCP_STATE_DIR: tmp, ...extra }, timeout: LIMIT_MS });
    let out = "";
    child.stdout.on("data", (d) => { out += String(d); });
    child.stdin.on("error", () => {}); // the hook may exit before it reads all input
    child.stdin.end("{}");
    child.on("close", () => done(out));
  });
}

describe("the hook with other writers", () => {
  it("a due alarm is announced exactly once across 20 concurrent hook runs", async () => {
    await withState((s) => { s.alarms.due00001 = due; });
    const outs = await Promise.all(Array.from({ length: 20 }, () => hook()));
    expect(outs.filter((o) => o.includes("(due00001)"))).toHaveLength(1);
    expect((await loadState()).alarms.due00001.notified_at).toBeString();
  }, LIMIT_MS * 2);

  it("a hook that loses until its bound prints nothing, and the alarm stays due for the next prompt", async () => {
    await withState((s) => { s.alarms.due00001 = due; });
    const flag = join(tmp, "pause");
    const run = hook({ TIME_MCP_TEST_PAUSE: `read:${flag}`, TIME_MCP_HOOK_TIMEOUT_MS: "1" });
    const until = Date.now() + LIMIT_MS;
    while (!existsSync(`${flag}.at`) && Date.now() < until) await Bun.sleep(5);
    await withState((s) => { s.timers.other001 = timer; }); // another writer wins the number
    writeFileSync(`${flag}.go`, "");
    expect(await run).toBe("");
    rmSync(`${flag}.at`); rmSync(`${flag}.go`);
    expect((await loadState()).alarms.due00001.notified_at ?? null).toBeNull();
    expect(await hook()).toContain("(due00001)");
    expect(Object.keys((await loadState()).timers)).toEqual(["other001"]);
  }, LIMIT_MS * 2);

  it("with nothing due the hook writes no file", () => {
    const r = spawnSync("node", [BUNDLE], { env: { ...process.env, TIME_MCP_STATE_DIR: tmp }, input: "{}", timeout: LIMIT_MS });
    expect(r.status).toBe(0);
    expect(String(r.stdout)).toBe("");
    expect(existsSync(join(tmp, "state.json"))).toBe(false);
  });
});
