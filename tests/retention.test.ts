import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
        olddue01: { label: null, started_at: OLD, expires_at: OLD, cancelled_at: null }, // expired long ago, never notified
        running1: { label: null, started_at: OLD, expires_at: FUTURE, cancelled_at: null },
        bad00001: { label: 5 }, // malformed: kept, never counted as finished
      },
      stopwatches: {
        oldstop1: { label: null, started_at: OLD, stopped_at: OLD },
        oldrun01: { label: null, started_at: OLD, stopped_at: null },
      },
      alarms: {
        oldcanc2: { label: null, fires_at: FUTURE, cancelled_at: OLD },
        oldnoti2: { label: null, fires_at: OLD, cancelled_at: null, notified_at: OLD },
        recent01: { label: null, fires_at: new Date(Date.now() - 86_400_000).toISOString(), cancelled_at: null },
      },
    }));
    const r = JSON.parse(await HANDLERS.stopwatch_start({}));
    const d = onDisk();
    expect(Object.keys(d.timers).sort()).toEqual(["bad00001", "running1"]);
    expect(Object.keys(d.stopwatches).sort()).toEqual(["oldrun01", r.stopwatch_id].sort());
    expect(Object.keys(d.alarms)).toEqual(["recent01"]); // fired one day ago: inside the period
  });

  it("a read-only tool removes nothing", async () => {
    const text = JSON.stringify({ timers: { oldcanc1: { label: null, started_at: OLD, expires_at: OLD, cancelled_at: OLD } }, stopwatches: {}, alarms: {} });
    writeFileSync(file(), text);
    await HANDLERS.timer_list({});
    expect(readFileSync(file(), "utf8")).toBe(text);
  });

  it("settings: blank or bad values give the defaults", () => {
    process.env.TIME_MCP_RETENTION_DAYS = "abc";
    process.env.TIME_MCP_MAX_RECORDS = "-3";
    expect(retentionSettings()).toEqual({ retentionDays: 30, maxRecords: 10000 });
    process.env.TIME_MCP_RETENTION_DAYS = "2";
    process.env.TIME_MCP_MAX_RECORDS = "5";
    expect(retentionSettings()).toEqual({ retentionDays: 2, maxRecords: 5 });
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
    expect(readFileSync(file(), "utf8")).toBe(before);
  });
});
