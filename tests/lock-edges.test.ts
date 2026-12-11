import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockSettings, withFileLock } from "../src/lock.js";
import { withState } from "../src/state.js";

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "TIME_MCP_LOCK_TIMEOUT_MS", "TIME_MCP_LOCK_STALE_MS"];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-lockedge-"));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.TIME_MCP_STATE_DIR = tmp;
  spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
  mock.restore();
});

const lockPath = () => join(tmp, "state.json.lock");
const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };

describe("lock settings from the environment", () => {
  const cases: Array<[string | undefined, number]> = [
    [undefined, 5000], ["", 5000], ["  ", 5000], ["0", 5000], ["-5", 5000], ["NaN", 5000], ["abc", 5000],
    ["1e300", 60000], ["Infinity", 5000], ["250", 250],
  ];
  for (const [raw, want] of cases) {
    it(`TIME_MCP_LOCK_TIMEOUT_MS=${JSON.stringify(raw)} gives ${want}`, () => {
      if (raw === undefined) delete process.env.TIME_MCP_LOCK_TIMEOUT_MS;
      else process.env.TIME_MCP_LOCK_TIMEOUT_MS = raw;
      expect(lockSettings().timeoutMs).toBe(want);
    });
  }
  it("the lease is never below 1000 ms or above one hour", () => {
    process.env.TIME_MCP_LOCK_STALE_MS = "1";
    expect(lockSettings().staleMs).toBe(1000);
    process.env.TIME_MCP_LOCK_STALE_MS = "1e300";
    expect(lockSettings().staleMs).toBe(3_600_000);
  });
  it("a bad value does not make a tool fail", async () => {
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "abc";
    await withState((s) => { s.timers.envbad01 = timer; });
    expect(existsSync(join(tmp, "state.json"))).toBe(true);
  });
});

describe("lock edge cases", () => {
  it("a lock dated in the future (clock stepped back) is stale by its age", async () => {
    process.env.TIME_MCP_LOCK_STALE_MS = "1000";
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "2000";
    writeFileSync(lockPath(), JSON.stringify({ pid: process.pid, token: "future", at: Date.now() + 10 * 3_600_000 }));
    await withState((s) => { s.timers.future01 = timer; });
    expect(existsSync(lockPath())).toBe(false);
  });

  it("a holder whose lock was taken over saves nothing and says so", async () => {
    await expect(withState((s) => {
      s.timers.lost0001 = timer;
      writeFileSync(lockPath(), JSON.stringify({ pid: process.pid, token: "thief", at: Date.now() }));
    })).rejects.toThrow(/lock was lost/i);
    expect(existsSync(join(tmp, "state.json"))).toBe(false);
    expect(JSON.parse(readFileSync(lockPath(), "utf8")).token).toBe("thief"); // the new owner's lock stays
    expect(readdirSync(tmp).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("a nested withState call fails at once instead of waiting for ever", async () => {
    await expect(withState(() => withState(() => 1))).rejects.toThrow(/nested/i);
    await withState((s) => { s.timers.after001 = timer; }); // the queue and the lock are free again
    expect(existsSync(lockPath())).toBe(false);
  });

  it("an exception in the critical section releases the lock and the queue", async () => {
    await expect(withState(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(existsSync(lockPath())).toBe(false);
    await withState((s) => { s.timers.after002 = timer; });
  });

  it("a missing lock folder gives a clear error at once", async () => {
    const t0 = Date.now();
    await expect(withFileLock(join(tmp, "no-such-dir", "x.lock"), async () => 1)).rejects.toThrow(/cannot create the lock file/i);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("a stale guard that cannot be removed does not hang the process", () => {
    // A folder in place of the guard: unlink fails every time. The child must still finish.
    const guard = `${lockPath()}.guard`;
    mkdirSync(guard);
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(guard, old, old);
    const r = spawnSync(process.execPath, [join(import.meta.dir, "fixtures", "guard-child.ts")], {
      env: { ...process.env, TIME_MCP_STATE_DIR: tmp, TIME_MCP_LOCK_TIMEOUT_MS: "300", TIME_MCP_LOCK_STALE_MS: "1000" },
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(r.error).toBeUndefined(); // not killed by the timeout
    expect(r.stdout).toBe("done");
    rmdirSync(guard);
  }, 20_000);

  it("a change removes temporary files older than the lease and keeps fresh ones", async () => {
    const oldTmp = join(tmp, `.state-${"a".repeat(24)}.tmp`);
    const freshTmp = join(tmp, `.state-${"b".repeat(24)}.tmp`);
    const other = join(tmp, "notes.tmp");
    for (const f of [oldTmp, freshTmp, other]) writeFileSync(f, "{}");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(oldTmp, old, old);
    utimesSync(other, old, old);
    await withState((s) => { s.timers.sweep001 = timer; });
    expect(existsSync(oldTmp)).toBe(false);
    expect(existsSync(freshTmp)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it("the guard serialises a stale-lock break with a new owner", async () => {
    // Two waiters see the same dead lock. Whatever the order, at most one holds the lock at a time.
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "5000";
    writeFileSync(lockPath(), JSON.stringify({ pid: 0x7ffffff0, token: "dead", at: Date.now() }));
    let inside = 0;
    let maxInside = 0;
    const body = async () => {
      inside++;
      maxInside = Math.max(maxInside, inside);
      await new Promise((r) => setTimeout(r, 20));
      inside--;
    };
    await Promise.all(Array.from({ length: 6 }, () => withFileLock(lockPath(), body)));
    expect(maxInside).toBe(1);
    expect(readdirSync(tmp)).toEqual([]);
  });
});
