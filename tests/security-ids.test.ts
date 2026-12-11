import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HANDLERS } from "../src/tools.js";
import { loadState, saveState } from "../src/state.js";

const PROTO_NAMES = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"];
const POLLUTION_KEYS = ["cancelled_at", "stopped_at", "notified_at"];

let tmp: string;
let prevEnv: string | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-ids-"));
  prevEnv = process.env.TIME_MCP_STATE_DIR;
  process.env.TIME_MCP_STATE_DIR = tmp;
});

afterEach(() => {
  // A failing run must not leave the shared prototype polluted for later tests.
  for (const k of POLLUTION_KEYS) delete (Object.prototype as Record<string, unknown>)[k];
  if (prevEnv === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = prevEnv;
  rmSync(tmp, { recursive: true, force: true });
});

describe("S1: ids that name Object.prototype members", () => {
  for (const id of PROTO_NAMES) {
    it(`check tools answer not found for '${id}'`, async () => {
      expect(JSON.parse(await HANDLERS.timer_check({ timer_id: id })).status).toBe("error");
      expect(JSON.parse(await HANDLERS.stopwatch_check({ stopwatch_id: id })).status).toBe("error");
      expect(JSON.parse(await HANDLERS.alarm_check({ alarm_id: id })).status).toBe("error");
    });

    it(`mutating tools answer not found for '${id}' and leave Object.prototype clean`, async () => {
      expect(JSON.parse(await HANDLERS.timer_cancel({ timer_id: id })).status).toBe("error");
      expect(JSON.parse(await HANDLERS.stopwatch_stop({ stopwatch_id: id })).status).toBe("error");
      expect(JSON.parse(await HANDLERS.alarm_cancel({ alarm_id: id })).status).toBe("error");
      const probe = {} as Record<string, unknown>;
      for (const k of POLLUTION_KEYS) expect(probe[k]).toBeUndefined();
    });
  }

  it("a state file with a '__proto__' record does not change the prototype of the loaded maps", async () => {
    const rec = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };
    writeFileSync(join(tmp, "state.json"), `{"timers":{"__proto__":${JSON.stringify(rec)},"good0001":${JSON.stringify(rec)}},"stopwatches":{},"alarms":{}}`);
    const s = await loadState();
    expect(Object.getPrototypeOf(s.timers)).toBeNull();
    expect(Object.keys(s.timers)).toContain("good0001");
    expect((s.timers as Record<string, unknown>).expires_at).toBeUndefined();
    const list = JSON.parse(await HANDLERS.timer_list({}));
    expect(list.timers.map((t: { timer_id: string }) => t.timer_id)).toContain("good0001");
  });

  it("saving and loading keeps the maps free of a prototype", async () => {
    await saveState({ timers: {}, stopwatches: {}, alarms: {} });
    const s = await loadState();
    expect(Object.getPrototypeOf(s.timers)).toBeNull();
    expect(Object.getPrototypeOf(s.stopwatches)).toBeNull();
    expect(Object.getPrototypeOf(s.alarms)).toBeNull();
  });
});

describe("ids outside [A-Za-z0-9_-]{1,64} in the state file", () => {
  const rec = { label: null, started_at: "2030-01-01T00:00:00Z", expires_at: "2030-01-01T00:05:00Z", cancelled_at: null };
  for (const id of ["a/b", "..\\x", "a\nb", "", "x".repeat(65), "__proto__"]) {
    it(`${JSON.stringify(id).slice(0, 20)} is kept as malformed: not listed, not found`, async () => {
      writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers: { [id]: rec }, stopwatches: {}, alarms: {} }));
      const orig = process.stderr.write;
      process.stderr.write = (() => true) as typeof process.stderr.write;
      try {
        expect(JSON.parse(await HANDLERS.timer_list({})).count).toBe(0);
        expect(JSON.parse(await HANDLERS.timer_check({ timer_id: id })).status).toBe("error");
      } finally {
        process.stderr.write = orig;
      }
    });
  }
});
