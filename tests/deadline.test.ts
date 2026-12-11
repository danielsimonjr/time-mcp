// D6: TIME_MCP_LOCK_TIMEOUT_MS bounds the whole change. One deadline is computed when the change
// starts and every attempt, wait and check reads it; a change that gave up is not tried again.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io } from "../src/store.js";
import { withState } from "../src/state.js";
import { HANDLERS } from "../src/tools.js";

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "TIME_MCP_LOCK_TIMEOUT_MS"];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-deadline-"));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.TIME_MCP_STATE_DIR = tmp;
  process.env.TIME_MCP_LOCK_TIMEOUT_MS = "300";
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
});

/** Every claim of a revision number is busy (as when other writers win every round). */
async function underPerpetualContention<T>(run: () => Promise<T>): Promise<T> {
  const real = io.writeNew;
  io.writeNew = (path, text, flush) => {
    if (path.endsWith(".claim")) throw Object.assign(new Error("EBUSY: injected"), { code: "EBUSY" });
    return real(path, text, flush);
  };
  try {
    return await run();
  } finally {
    io.writeNew = real;
  }
}

describe("D6: one deadline for the whole change", () => {
  it("a tool that loses every round gives up within the bound plus one retry interval, with nothing changed", async () => {
    const t0 = performance.now();
    await underPerpetualContention(() => expect(HANDLERS.timer_start({ duration: "5m" })).rejects.toThrow(/within 300 ms/));
    const ms = performance.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(290); // the bound is honoured, not skipped
    expect(ms).toBeLessThan(450); // 300 ms and one retry interval (at most 100 ms); a second full bound would give 600 ms
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("five concurrent calls with every claim busy all end within the bound plus one retry interval", async () => {
    // The deadline starts when a call arrives, so a call that waits in the queue does not get a bound of its own.
    const t0 = performance.now();
    const ends = await underPerpetualContention(() =>
      Promise.all(Array.from({ length: 5 }, () => HANDLERS.timer_start({ duration: "5m" }).then(() => -1, () => performance.now() - t0))),
    );
    for (const ms of ends) {
      expect(ms).toBeGreaterThanOrEqual(0); // every call failed
      expect(ms).toBeLessThan(450);
    }
  });

  it("a call whose deadline passed while it waited in the queue fails without running", async () => {
    let ran = false;
    const slow = withState(async () => { await Bun.sleep(150); }, { timeoutMs: 5000 });
    const queued = withState(() => { ran = true; }, { timeoutMs: 50 });
    await expect(queued).rejects.toThrow(/within 50 ms/);
    await slow;
    expect(ran).toBe(false);
  });

  it("an explicit bound of a change is one bound too", async () => {
    const t0 = performance.now();
    await underPerpetualContention(() => expect(withState(() => undefined, { timeoutMs: 200 })).rejects.toThrow(/within 200 ms/));
    expect(performance.now() - t0).toBeLessThan(350);
  });
});
