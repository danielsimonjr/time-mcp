import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DateTime } from "luxon";
import { HANDLERS } from "../src/tools.js";
import { retentionSettings } from "../src/state.js";

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "TIME_MCP_RETENTION_DAYS", "TIME_MCP_MAX_RECORDS"];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-retain-"));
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

const OLD = "2020-01-01T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";
const file = () => join(tmp, "state.json");
const onDisk = () => JSON.parse(readFileSync(file(), "utf8"));

describe("finished records older than the retention period are removed on the next change", () => {
  it("removes old finished records and keeps the others", async () => {
    writeFileSync(file(), JSON.stringify({
      timers: {
        oldcanc1: { label: null, started_at: OLD, expires_at: OLD, cancelled_at: OLD },
        oldnoti1: { label: null, started_at: OLD, expires_at: OLD, cancelled_at: null, notified_at: OLD },
        olddue01: { label: null, started_at: OLD, expires_at: OLD, cancelled_at: null }, // expired long ago, never announced: live
        running1: { label: null, started_at: OLD, expires_at: FUTURE, cancelled_at: null },
        bad00001: { label: 5 }, // malformed: kept, never counted as settled
      },
      stopwatches: {
        oldstop1: { label: null, started_at: OLD, stopped_at: OLD },
        oldrun01: { label: null, started_at: OLD, stopped_at: null },
        fresh001: { label: null, started_at: new Date().toISOString(), stopped_at: null }, // recent: the state's newest time is now
      },
      alarms: {
        oldcanc2: { label: null, fires_at: FUTURE, cancelled_at: OLD },
        oldnoti2: { label: null, fires_at: OLD, cancelled_at: null, notified_at: OLD },
        recent01: { label: null, fires_at: new Date(Date.now() - 86_400_000).toISOString(), cancelled_at: null },
      },
    }));
    const r = JSON.parse(await HANDLERS.stopwatch_start({}));
    const d = onDisk();
    expect(Object.keys(d.timers).sort()).toEqual(["bad00001", "olddue01", "running1"]);
    expect(Object.keys(d.stopwatches).sort()).toEqual(["fresh001", "oldrun01", r.stopwatch_id].sort());
    expect(Object.keys(d.alarms)).toEqual(["recent01"]); // fired one day ago: inside the period
  });

  it("a read-only tool removes nothing", async () => {
    const text = JSON.stringify({ timers: { oldcanc1: { label: null, started_at: OLD, expires_at: OLD, cancelled_at: OLD } }, stopwatches: {}, alarms: {} });
    writeFileSync(file(), text);
    await HANDLERS.timer_list({});
    expect(readFileSync(file(), "utf8")).toBe(text);
  });

  it("settings: one rule for every value", () => {
    // [text, days]: blank, text, hexadecimal, zero and negative give the default;
    // a decimal number is held to 1..36500 and rounded down.
    const table: Array<[string, number]> = [
      ["", 30], ["   ", 30], ["abc", 30], ["0x10", 30], ["0b11", 30], ["Infinity", 30], ["NaN", 30], ["-3", 30], ["0", 30], ["0.0", 30], ["1,5", 30], ["5 days", 30],
      ["0.5", 1], ["1", 1], ["2", 2], ["2.9", 2], [" 7 ", 7], ["1e1", 10], ["1e300", 36500], ["36500", 36500], ["36501", 36500], ["9".repeat(400), 36500],
    ];
    for (const [text, days] of table) {
      process.env.TIME_MCP_RETENTION_DAYS = text;
      expect({ text, days: retentionSettings().retentionDays }).toEqual({ text, days });
    }
    process.env.TIME_MCP_MAX_RECORDS = "5";
    expect(retentionSettings().maxRecords).toBe(5);
    process.env.TIME_MCP_MAX_RECORDS = "9999999";
    expect(retentionSettings().maxRecords).toBe(1_000_000);
  });
});

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString();

describe("a live record never ages out", () => {
  it("a running stopwatch that is 31 days old stays", async () => {
    writeFileSync(file(), JSON.stringify({ timers: {}, stopwatches: { run00001: { label: null, started_at: ago(31), stopped_at: null } }, alarms: {} }));
    await HANDLERS.stopwatch_start({});
    expect(Object.keys(onDisk().stopwatches)).toContain("run00001");
  });

  it("an alarm that came due 40 days ago while no hook ran stays, and the hook announces it once", async () => {
    writeFileSync(file(), JSON.stringify({ timers: {}, stopwatches: {}, alarms: { due00001: { label: null, fires_at: ago(40), cancelled_at: null } } }));
    await HANDLERS.stopwatch_start({});
    expect(Object.keys(onDisk().alarms)).toEqual(["due00001"]);
    const { collectNotifications } = await import("../src/notify-step.js");
    const { loadState } = await import("../src/state.js");
    const s = await loadState();
    expect(collectNotifications(s, DateTime.utc()).lines[0]).toContain("(due00001) fired 40d ago");
    expect(s.alarms.due00001.notified_at).toBeString();
  });

  it("an announced alarm ages from its announcement, not from its fire time", async () => {
    const alarms = { seen0001: { label: null, fires_at: ago(40), cancelled_at: null, notified_at: ago(1) }, seen0002: { label: null, fires_at: ago(40), cancelled_at: null, notified_at: ago(32) } };
    writeFileSync(file(), JSON.stringify({ timers: {}, stopwatches: {}, alarms }));
    await HANDLERS.stopwatch_start({});
    expect(Object.keys(onDisk().alarms)).toEqual(["seen0001"]);
  });

  it("after a long idle, the first change keeps the old settled records and the next one removes them", async () => {
    // Two passes are needed: one change cannot tell an idle of 100 days from a clock that jumped 100
    // days ahead. The first change writes a time that the clock gives; the next one trusts it.
    writeFileSync(file(), JSON.stringify({
      timers: { old00001: { label: null, started_at: ago(110), expires_at: ago(109), cancelled_at: ago(100) } },
      stopwatches: { old00002: { label: null, started_at: ago(110), stopped_at: ago(100) } },
      alarms: {},
    }));
    await HANDLERS.stopwatch_start({});
    expect(Object.keys(onDisk().timers)).toEqual(["old00001"]);
    await HANDLERS.stopwatch_start({});
    expect(Object.keys(onDisk().timers)).toEqual([]);
    expect(Object.keys(onDisk().stopwatches)).toHaveLength(2); // the two new ones; old00002 is gone
  });

  it("a clock a year ahead for one call removes no live record and no record settled a day ago", async () => {
    const { loadState, pruneFinished } = await import("../src/state.js");
    writeFileSync(file(), JSON.stringify({
      timers: { run00001: { label: null, started_at: ago(1), expires_at: ahead(1), cancelled_at: null }, gone0001: { label: null, started_at: ago(90), expires_at: ago(80), cancelled_at: ago(80) } },
      stopwatches: { run00001: { label: null, started_at: ago(31), stopped_at: null }, stop0001: { label: null, started_at: ago(5), stopped_at: ago(1) } },
      alarms: { far00001: { label: null, fires_at: ahead(40), cancelled_at: null }, due00001: { label: null, fires_at: ago(2), cancelled_at: null } },
    }));
    const s = await loadState();
    pruneFinished(s, Date.now() + 365 * DAY);
    expect(Object.keys(s.timers)).toEqual(["run00001"]); // the record settled 80 days ago is older than any clock reading
    expect(Object.keys(s.stopwatches).sort()).toEqual(["run00001", "stop0001"]);
    expect(Object.keys(s.alarms).sort()).toEqual(["due00001", "far00001"]);
  });
});

describe("D1: a read tool shows the retention view of the next change, and writes nothing", () => {
  const stamp = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const seed = () => writeFileSync(file(), JSON.stringify({
    timers: {
      oldcanc1: { label: null, started_at: stamp(110), expires_at: stamp(109), cancelled_at: stamp(100) },
      oldnoti1: { label: null, started_at: stamp(110), expires_at: stamp(109), cancelled_at: null, notified_at: stamp(100) },
      olddue01: { label: null, started_at: stamp(110), expires_at: stamp(109), cancelled_at: null }, // due, never announced: live
      fresh001: { label: null, started_at: stamp(2), expires_at: stamp(1), cancelled_at: stamp(1) }, // written a day ago: the newest time in the state
    },
    stopwatches: {
      oldstop1: { label: null, started_at: stamp(110), stopped_at: stamp(100) },
      oldrun01: { label: null, started_at: stamp(110), stopped_at: null }, // running: live
    },
    alarms: { oldcanc2: { label: null, fires_at: ahead(1), cancelled_at: stamp(100) }, pend0001: { label: null, fires_at: ahead(1), cancelled_at: null } },
  }));
  const folder = () => ({ names: readdirSync(tmp).sort(), text: readFileSync(file(), "utf8") });

  it("list and check hide a settled record older than the period and leave the folder as it was", async () => {
    seed();
    const before = folder();
    const ids = async (tool: string, key: string) => (JSON.parse(await HANDLERS[tool]({}))[key] as Array<Record<string, string>>).map((r) => Object.values(r)[0]).sort();
    expect(await ids("timer_list", "timers")).toEqual(["fresh001", "olddue01"]);
    expect(await ids("stopwatch_list", "stopwatches")).toEqual(["oldrun01"]);
    expect(await ids("alarm_list", "alarms")).toEqual(["pend0001"]);
    for (const [tool, key, id] of [["timer_check", "timer_id", "oldcanc1"], ["timer_check", "timer_id", "oldnoti1"], ["stopwatch_check", "stopwatch_id", "oldstop1"], ["alarm_check", "alarm_id", "oldcanc2"]] as const) {
      const r = JSON.parse(await HANDLERS[tool]({ [key]: id }));
      expect({ tool, id, status: r.status }).toEqual({ tool, id, status: "error" });
      expect(r.error).toMatch(/not found/);
    }
    expect(JSON.parse(await HANDLERS.timer_check({ timer_id: "fresh001" })).status).toBe("ok");
    expect(folder()).toEqual(before); // no file written, renamed or created
  });

  it("the read view equals what the next change leaves", async () => {
    seed();
    const shown = JSON.parse(await HANDLERS.timer_list({})).timers.map((t: { timer_id: string }) => t.timer_id).sort();
    await HANDLERS.stopwatch_start({});
    expect(Object.keys(onDisk().timers).sort()).toEqual(shown);
  });
});

describe("a hard cap on the number of records", () => {
  it("a start tool fails with a clear error at the cap and writes nothing", async () => {
    process.env.TIME_MCP_MAX_RECORDS = "2";
    await HANDLERS.timer_start({ duration: "5m" });
    await HANDLERS.alarm_set({ when: "in 5m" });
    const before = readFileSync(file(), "utf8");
    const r = JSON.parse(await HANDLERS.stopwatch_start({}));
    expect(r.status).toBe("error");
    expect(r.error).toMatch(/TIME_MCP_MAX_RECORDS/);
    expect(r.error).toMatch(/2 records \(2 live, 0 settled\)/);
    expect(r.error).toMatch(/Nothing was removed/);
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  it("the cap never removes a record: a state of only live records keeps all of them", async () => {
    process.env.TIME_MCP_MAX_RECORDS = "2";
    await HANDLERS.timer_start({ duration: "5m", label: "keep1" });
    await HANDLERS.stopwatch_start({ label: "keep2" });
    for (let i = 0; i < 3; i++) await HANDLERS.alarm_set({ when: "in 5m" });
    const d = onDisk();
    expect(Object.keys(d.timers)).toHaveLength(1);
    expect(Object.keys(d.stopwatches)).toHaveLength(1);
    expect(Object.keys(d.alarms)).toHaveLength(0);
  });
});
