import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withState } from "../src/state.js";

const CHILD = resolve(import.meta.dir, "fixtures", "lock-child.ts");
const CHILD_TIMEOUT_MS = 60_000;

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "TIME_MCP_LOCK_TIMEOUT_MS", "TIME_MCP_LOCK_STALE_MS"];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-lock-"));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.TIME_MCP_STATE_DIR = tmp;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
});

/** Resolves to "exit <code>", with the child's stderr appended when the code is not 0. */
function runChild(tag: string, count: number): Promise<string> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CHILD, tag, String(count)], {
      env: { ...process.env, TIME_MCP_STATE_DIR: tmp },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: CHILD_TIMEOUT_MS,
    });
    let err = "";
    child.stderr.on("data", (d) => { err += String(d); });
    child.on("close", (code) => done(code === 0 ? "exit 0" : `exit ${code}: ${err}`));
  });
}

const lockPath = () => join(tmp, "state.json.lock");
const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };

describe("D3: the state file lock covers separate processes", () => {
  it("two processes that add 60 timers each save all 120", async () => {
    const codes = await Promise.all([runChild("a", 60), runChild("b", 60)]);
    expect(codes).toEqual(["exit 0", "exit 0"]);
    const onDisk = JSON.parse(readFileSync(join(tmp, "state.json"), "utf8"));
    expect(Object.keys(onDisk.timers)).toHaveLength(120);
    expect(existsSync(lockPath())).toBe(false);
  }, CHILD_TIMEOUT_MS * 2);

  it("a lock held by a dead process is taken over", async () => {
    const dead = spawnSync(process.execPath, ["-e", "0"], { timeout: 20_000 });
    expect(dead.pid).toBeGreaterThan(0);
    writeFileSync(lockPath(), JSON.stringify({ pid: dead.pid, token: "dead", at: Date.now() }));
    await withState((s) => { s.timers.after001 = timer; });
    expect(Object.keys(JSON.parse(readFileSync(join(tmp, "state.json"), "utf8")).timers)).toEqual(["after001"]);
    expect(existsSync(lockPath())).toBe(false);
  });

  it("a lock held by a live process makes the call fail after the wait limit", async () => {
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "300";
    writeFileSync(lockPath(), JSON.stringify({ pid: process.pid, token: "live", at: Date.now() }));
    const t0 = Date.now();
    await expect(withState(() => undefined)).rejects.toThrow(/state file is locked by process/);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(existsSync(join(tmp, "state.json"))).toBe(false); // nothing written
    expect(JSON.parse(readFileSync(lockPath(), "utf8")).token).toBe("live"); // the lock is not stolen
  });

  it("a lock older than the lease is taken over even when its process lives", async () => {
    process.env.TIME_MCP_LOCK_STALE_MS = "1000";
    writeFileSync(lockPath(), JSON.stringify({ pid: process.pid, token: "old", at: Date.now() - 60_000 }));
    await withState((s) => { s.timers.lease001 = timer; });
    expect(existsSync(lockPath())).toBe(false);
  });
});
