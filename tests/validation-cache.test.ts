// A record that passed validation once is not validated again, but each load still returns a
// fresh copy, and a record whose text changed is validated again.
import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadState } from "../src/state.js";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-vcache-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
  spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => { mock.restore(); rmSync(tmp, { recursive: true, force: true }); });

const rec = (extra: Record<string, unknown> = {}) => ({ label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null, ...extra });
const write = (timers: Record<string, unknown>) => writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers, stopwatches: {}, alarms: {} }));

describe("the validation memo", () => {
  it("a change to a loaded record does not reach the next load", async () => {
    write({ t0000001: rec() });
    const first = await loadState();
    first.timers.t0000001.cancelled_at = "2031-01-01T00:00:00.000Z";
    expect((await loadState()).timers.t0000001.cancelled_at).toBeNull();
  });

  it("a record whose text changed to an invalid one is validated again and not shown", async () => {
    write({ t0000001: rec() });
    expect(Object.keys((await loadState()).timers)).toEqual(["t0000001"]);
    write({ t0000001: rec({ expires_at: "not a time" }) });
    expect(Object.keys((await loadState()).timers)).toEqual([]);
  });

  it("the same text under another kind is validated by that kind's schema", async () => {
    write({ t0000001: rec() });
    await loadState();
    writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers: {}, stopwatches: {}, alarms: { a0000001: rec() } }));
    expect(Object.keys((await loadState()).alarms)).toEqual([]); // a timer record is not an alarm record
  });
});
