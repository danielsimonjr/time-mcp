import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commit, listRevs, readHead, setting } from "../src/store.js";
import { loadState, withState } from "../src/state.js";

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "TIME_MCP_LOCK_TIMEOUT_MS", "TIME_MCP_LOCK_STALE_MS", "TIME_MCP_HOOK_TIMEOUT_MS"];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-store-"));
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

const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };
const names = () => readdirSync(tmp).sort();

describe("settings from the environment", () => {
  const cases: Array<[string | undefined, number]> = [
    [undefined, 5000], ["", 5000], ["  ", 5000], ["0", 5000], ["-5", 5000], ["NaN", 5000], ["abc", 5000],
    ["1e300", 60000], ["Infinity", 5000], ["250", 250],
  ];
  for (const [raw, want] of cases) {
    it(`TIME_MCP_LOCK_TIMEOUT_MS=${JSON.stringify(raw)} gives ${want}`, () => {
      if (raw === undefined) delete process.env.TIME_MCP_LOCK_TIMEOUT_MS;
      else process.env.TIME_MCP_LOCK_TIMEOUT_MS = raw;
      expect(setting("TIME_MCP_LOCK_TIMEOUT_MS")).toBe(want);
    });
  }
  it("the hook bound has one default and is overridable", () => {
    delete process.env.TIME_MCP_HOOK_TIMEOUT_MS;
    expect(setting("TIME_MCP_HOOK_TIMEOUT_MS")).toBe(1000);
    process.env.TIME_MCP_HOOK_TIMEOUT_MS = "40";
    expect(setting("TIME_MCP_HOOK_TIMEOUT_MS")).toBe(40);
  });
  it("bad values and the retired lease setting do not make a change fail", async () => {
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "abc";
    process.env.TIME_MCP_LOCK_STALE_MS = "garbage";
    await withState((s) => { s.timers.envbad01 = timer; });
    expect(Object.keys((await loadState()).timers)).toEqual(["envbad01"]);
  });
});

describe("commit by revision", () => {
  it("a state.json without a revision loads, and the first change gives it revision 1", async () => {
    await Bun.write(join(tmp, "state.json"), JSON.stringify({ timers: { old00001: timer }, stopwatches: {}, alarms: {} }));
    await withState((s) => { s.timers.new00001 = timer; });
    const onDisk = JSON.parse(readFileSync(join(tmp, "state.json"), "utf8"));
    expect(Object.keys(onDisk.timers).sort()).toEqual(["new00001", "old00001"]);
    expect(onDisk.revision.n).toBe(1);
    expect(names()).toEqual(["state.json", "state.r1.json"]);
  });

  it("a writer that loses the number reads again and applies its change on top", async () => {
    let runs = 0;
    await withState((s) => {
      runs++;
      if (runs === 1) {
        // Another writer commits revision 1 between this read and this commit.
        expect(commit(tmp, null, { timers: { other001: timer }, stopwatches: {}, alarms: {} }, null, performance.now() + 1000)).toBe(true);
      }
      s.timers.mine0001 = timer;
    });
    expect(runs).toBe(2);
    expect(Object.keys((await loadState()).timers).sort()).toEqual(["mine0001", "other001"]);
  });

  it("a writer that links a freed number below the highest revision is told it lost", () => {
    const doc = (id: string) => ({ timers: { [id]: timer }, stopwatches: {}, alarms: {} });
    const far = performance.now() + 1000;
    expect(commit(tmp, null, doc("r1"), null, far)).toBe(true);
    const base = readHead(tmp);
    for (let i = 2; i <= 9; i++) expect(commit(tmp, readHead(tmp), doc(`r${i}`), null, far)).toBe(true);
    expect(listRevs(tmp)).not.toContain(2); // removed as old: the number is free again
    expect(commit(tmp, base, doc("late"), null, far)).toBe(false);
    expect(listRevs(tmp)).not.toContain(2);
    expect(Object.keys(readHead(tmp)?.doc.timers ?? {})).toEqual(["r9"]);
  });

  it("without hard links (TIME_MCP_TEST_NO_LINK) the exclusive-create fallback commits and refuses a taken number", () => {
    process.env.TIME_MCP_TEST_NO_LINK = "1";
    try {
      const doc = { timers: { fall0001: timer }, stopwatches: {}, alarms: {} };
      const far = performance.now() + 1000;
      expect(commit(tmp, null, doc, null, far)).toBe(true);
      expect(commit(tmp, null, doc, null, far)).toBe(false);
      expect(readHead(tmp)?.n).toBe(1);
    } finally {
      delete process.env.TIME_MCP_TEST_NO_LINK;
    }
  });

  it("a turn file of a dead process is ignored and removed; a live one delays a change by at most the bound", async () => {
    const dead = Bun.spawnSync([process.execPath, "-e", "0"]);
    await Bun.write(join(tmp, "state.turn"), String(dead.pid));
    let t0 = performance.now();
    await withState((s) => { s.timers.turn0001 = timer; });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(existsSync(join(tmp, "state.turn"))).toBe(false);
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "300";
    await Bun.write(join(tmp, "state.turn"), String(process.ppid)); // a live process that never releases it
    t0 = performance.now();
    await withState((s) => { s.timers.turn0002 = timer; });
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(Object.keys((await loadState()).timers).sort()).toEqual(["turn0001", "turn0002"]);
  });

  it("an empty revision (a power loss) is skipped, and the next change takes the number above it", async () => {
    await withState((s) => { s.timers.keep0001 = timer; });
    await Bun.write(join(tmp, "state.r2.json"), "");
    await withState((s) => { s.timers.next0001 = timer; });
    expect(readHead(tmp)?.n).toBe(3);
    expect(Object.keys((await loadState()).timers).sort()).toEqual(["keep0001", "next0001"]);
  });

  it("an empty first revision does not block the first change", async () => {
    await Bun.write(join(tmp, "state.r1.json"), "");
    await withState((s) => { s.timers.first001 = timer; });
    expect(readHead(tmp)?.n).toBe(2);
  });

  it("a nested withState call fails at once instead of waiting for ever", async () => {
    await expect(withState(() => withState(() => 1))).rejects.toThrow(/nested/i);
    await withState((s) => { s.timers.after001 = timer; });
  });

  it("an exception in the step saves nothing and frees the queue", async () => {
    await expect(withState(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(names()).toEqual([]);
    await withState((s) => { s.timers.after002 = timer; });
  });

  it("a copy that cannot be replaced does not undo or repeat a committed change", async () => {
    await withState((s) => { s.timers.first001 = timer; });
    const fd = openSync(join(tmp, "state.json"), "r"); // on Windows a rename onto an open file fails
    try {
      let runs = 0;
      await withState((s) => { runs++; s.timers.second01 = timer; });
      expect(runs).toBe(1);
    } finally {
      closeSync(fd);
    }
    expect(Object.keys((await loadState()).timers).sort()).toEqual(["first001", "second01"]);
    await withState((s) => { s.timers.third001 = timer; }); // the next change writes the copy again
    expect(Object.keys(JSON.parse(readFileSync(join(tmp, "state.json"), "utf8")).timers)).toHaveLength(3);
    expect(existsSync(join(tmp, "state.json"))).toBe(true);
  });
});
