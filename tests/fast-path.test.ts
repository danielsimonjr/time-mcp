// The hook's fast path (mayBeDue) must never say "nothing due" when the full
// path (loadState + collectNotifications) finds a due record, and it must give
// valid output in bounded time for damaged or hostile content.
import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DateTime, Settings } from "luxon";
import { mayBeDue } from "../src/notify-hook.js";
import { collectNotifications } from "../src/notify-step.js";
import { loadState, pruneFinished } from "../src/state.js";

let tmp: string;
const savedDir = process.env.TIME_MCP_STATE_DIR;
const savedZone = Settings.defaultZone;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-fast-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
  spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  mock.restore();
  Settings.defaultZone = savedZone;
  if (savedDir === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = savedDir;
  rmSync(tmp, { recursive: true, force: true });
});

const NOW = Date.parse("2030-06-15T12:00:00.000Z");

/** Random time strings in the forms that luxon's ISO parser accepts. */
function randomTime(rand: () => number): string {
  const t = NOW + Math.round((rand() - 0.5) * 4 * 86_400_000);
  const dt = DateTime.fromMillis(t, { zone: "UTC" });
  const forms = [
    () => dt.toISO(),
    () => dt.setZone("Asia/Tokyo").toISO(),
    () => dt.setZone("America/Chicago").toISO(),
    () => dt.toISODate(), // a date only: luxon reads it in the default zone
    () => dt.toFormat("yyyy-MM-dd'T'HH:mm:ss"), // no zone
    () => dt.toFormat("yyyy-MM-dd'T'HH"),
    () => dt.toISOWeekDate(),
    () => dt.toFormat("yyyyMMdd'T'HHmmss'Z'"),
  ];
  return forms[Math.floor(rand() * forms.length)]() ?? "";
}

function seeded(seed: number): () => number {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

describe("fast path against the full path", () => {
  for (const zone of ["Asia/Tokyo", "America/Chicago", "UTC"]) {
    it(`500 random states (default zone ${zone}): the fast path never misses a due record`, async () => {
      Settings.defaultZone = zone;
      const rand = seeded(zone.length * 7919);
      for (let i = 0; i < 500; i++) {
        const timers: Record<string, unknown> = {};
        const alarms: Record<string, unknown> = {};
        const k = 1 + Math.floor(rand() * 3);
        for (let j = 0; j < k; j++) {
          const at = randomTime(rand);
          const cancelled = rand() < 0.2 ? "2030-06-15T00:00:00.000Z" : null;
          if (rand() < 0.5) timers[`t${j}`] = { label: null, started_at: "2030-06-10T00:00:00.000Z", expires_at: at, cancelled_at: cancelled };
          else alarms[`a${j}`] = { label: null, fires_at: at, cancelled_at: cancelled };
        }
        writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers, stopwatches: {}, alarms }));
        const state = await loadState();
        pruneFinished(state, NOW); // as withState does before the hook's step
        const full = collectNotifications(state, DateTime.fromMillis(NOW)).lines.length > 0;
        const fast = mayBeDue(NOW);
        if (full && !fast) throw new Error(`missed: ${JSON.stringify({ timers, alarms })}`);
      }
    }, 60_000);
  }
});

describe("fast path and a notification time after the current instant", () => {
  it("a due record whose notification time is in the future is still due; an earlier one is not", () => {
    const rec = (notified_at: string) => ({ label: null, fires_at: "2030-06-15T10:00:00.000Z", cancelled_at: null, notified_at });
    writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers: {}, stopwatches: {}, alarms: { a: rec("2031-06-15T10:00:00.000Z") } }));
    expect(mayBeDue(NOW)).toBe(true);
    writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers: {}, stopwatches: {}, alarms: { a: rec("2030-06-15T11:00:00.000Z") } }));
    expect(mayBeDue(NOW)).toBe(false);
  });
});

describe("fast path on hostile content", () => {
  const cases: Array<[string, string]> = [
    ["not an object", "[1,2,3]"],
    ["a number", "42"],
    ["null", "null"],
    ["wrong types", JSON.stringify({ timers: { a: { expires_at: 12, cancelled_at: [] } }, alarms: "x" })],
    ["huge numbers", JSON.stringify({ timers: { a: { expires_at: "9".repeat(400) } }, alarms: { b: { fires_at: 1e308 } } })],
    ["prototype keys", '{"__proto__":{"x":1},"timers":{"constructor":{"expires_at":"2000-01-01T00:00:00Z"},"__proto__":{"expires_at":"2000-01-01T00:00:00Z"}}}'],
    ["not JSON", "{\"timers\": "],
  ];
  for (const [name, text] of cases) {
    it(`${name}: no throw, a boolean answer`, () => {
      writeFileSync(join(tmp, "state.json"), text);
      expect(typeof mayBeDue(NOW)).toBe("boolean");
    });
  }
  it("a 50 MB file: refused within a few seconds (above the size limit; the hook entry catches it)", () => {
    const big = { timers: {} as Record<string, unknown>, alarms: {}, pad: "x".repeat(50 * 1024 * 1024) };
    writeFileSync(join(tmp, "state.json"), JSON.stringify(big));
    const t0 = performance.now();
    expect(() => mayBeDue(NOW)).toThrow(/TIME_MCP_MAX_STATE_BYTES/);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
  it("a 20 MB file below the limit: answers within a few seconds", () => {
    const big = { timers: {} as Record<string, unknown>, alarms: {}, pad: "x".repeat(20 * 1024 * 1024) };
    writeFileSync(join(tmp, "state.json"), JSON.stringify(big));
    const t0 = performance.now();
    expect(mayBeDue(NOW)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
});
