import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HANDLERS } from "../src/tools.js";

let tmp: string;
let prevEnv: string | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-rules-"));
  prevEnv = process.env.TIME_MCP_STATE_DIR;
  process.env.TIME_MCP_STATE_DIR = tmp;
});

afterEach(() => {
  if (prevEnv === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = prevEnv;
  rmSync(tmp, { recursive: true, force: true });
});

const call = async (tool: string, args: Record<string, unknown>) => JSON.parse(await HANDLERS[tool](args));

describe("D10: one zone validator and one error text", () => {
  for (const zone of ["Not/AZone", "UTC+5"]) {
    it(`every tool refuses '${zone}' with the same text`, async () => {
      const text = `Unknown IANA timezone: '${zone}'`;
      expect(await call("alarm_set", { when: "2030-12-31 23:59:00", timezone: zone })).toEqual({ status: "error", error: text });
      expect(await call("get_current_time", { timezone: zone })).toEqual({ status: "error", error: text });
      expect(await call("convert_time", { source_timezone: zone, time: "12:00", target_timezone: "UTC" })).toEqual({ status: "error", error: text });
      expect(await call("convert_time", { source_timezone: "UTC", time: "12:00", target_timezone: zone })).toEqual({ status: "error", error: text });
    });
  }

  it("a blank zone counts as absent: alarm_set uses UTC", async () => {
    for (const blank of ["", "  "]) {
      const r = await call("alarm_set", { when: "2030-12-31 23:59:00", timezone: blank });
      expect(r.fires_at).toBe("2030-12-31T23:59:00.000Z");
    }
  });

  it("a blank zone counts as absent: get_current_time uses the default zone", async () => {
    const omitted = await call("get_current_time", {});
    expect((await call("get_current_time", { timezone: "  " })).timezone).toBe(omitted.timezone);
  });
});

describe("D8: invalid clock times are refused", () => {
  for (const when of ["today at 25:99", "tomorrow at 24:00", "today at 12:60", "2030-12-31 25:00", "2030-12-31 23:59:61"]) {
    it(`alarm_set refuses '${when}'`, async () => {
      const r = await call("alarm_set", { when });
      expect(r.status).toBe("error");
      expect(r.error).toMatch(/Invalid clock time/);
    });
  }
});

describe("D9: a DST-gap time gets the same refusal in every tool", () => {
  it("alarm_set refuses a time inside the spring-forward gap", async () => {
    const r = await call("alarm_set", { when: "2030-03-10 02:30", timezone: "America/New_York" });
    expect(r).toEqual({
      status: "error",
      error: "Time '02:30' does not exist in America/New_York on 2030-03-10 (DST spring-forward gap)",
    });
  });

  it("U5: an ambiguous fall-back time takes the earlier offset", async () => {
    const r = await call("alarm_set", { when: "2030-11-03 01:30", timezone: "America/New_York" });
    expect(r.fires_at).toBe("2030-11-03T05:30:00.000Z"); // 01:30 EDT, the first occurrence
  });
});

describe("D7: oversized durations get a clear error", () => {
  it("timer_start refuses a 20-digit duration without an internal error", async () => {
    const r = await call("timer_start", { duration: "99999999999999999999" });
    expect(r.status).toBe("error");
    expect(r.error).toMatch(/too large/);
  });

  it("timer_start refuses a duration above the maximum", async () => {
    expect((await call("timer_start", { duration: "36501d" })).error).toMatch(/too large/);
    expect((await call("timer_start", { duration: "36500d" })).status).toBe("ok");
  });

  it("alarm_set names the size problem for 'in <huge>'", async () => {
    expect((await call("alarm_set", { when: "in 99999999999999999999" })).error).toMatch(/too large/);
  });
});
