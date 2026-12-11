// A state file far larger than expected (hand-edited or hostile) is refused before it is read:
// a clear error, bounded time and memory, and nothing is written or overwritten.
import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HANDLERS } from "../src/tools.js";
import { loadState } from "../src/state.js";
import { setting } from "../src/store.js";

const BUNDLE = resolve(import.meta.dir, "..", "plugin", "bundle", "notify-hook.mjs");
const MB200 = 200 * 1024 * 1024;
let tmp: string;
const saved = process.env.TIME_MCP_MAX_STATE_BYTES;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-size-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
  delete process.env.TIME_MCP_MAX_STATE_BYTES;
  spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  mock.restore();
  if (saved === undefined) delete process.env.TIME_MCP_MAX_STATE_BYTES;
  else process.env.TIME_MCP_MAX_STATE_BYTES = saved;
  rmSync(tmp, { recursive: true, force: true });
});

/** Names and sizes of the folder: proves that nothing was written, renamed or replaced. */
const listing = () => readdirSync(tmp).sort().map((n) => `${n}:${statSync(join(tmp, n)).size}`);
const bigFile = (name: string) => { writeFileSync(join(tmp, name), ""); truncateSync(join(tmp, name), MB200); };

describe("a file above TIME_MCP_MAX_STATE_BYTES", () => {
  for (const name of ["state.json", "state.r1.json"]) {
    it(`a 200 MB ${name}: every tool fails with a clear error, fast, and writes nothing`, async () => {
      bigFile(name);
      const before = listing();
      const t0 = performance.now();
      await expect(loadState()).rejects.toThrow(/more than the limit of 33554432 bytes \(TIME_MCP_MAX_STATE_BYTES\); nothing was changed/);
      await expect(HANDLERS.timer_start({ duration: "5m" })).rejects.toThrow(/TIME_MCP_MAX_STATE_BYTES/);
      await expect(HANDLERS.timer_list({})).rejects.toThrow(/TIME_MCP_MAX_STATE_BYTES/);
      expect(performance.now() - t0).toBeLessThan(2000);
      expect(listing()).toEqual(before);
    });

    it(`the hook ignores a 200 MB ${name}: exit 0, no output, nothing written`, () => {
      bigFile(name);
      const before = listing();
      const t0 = performance.now();
      const r = spawnSync("node", [BUNDLE], { env: { ...process.env, TIME_MCP_STATE_DIR: tmp }, input: "{}", encoding: "utf8", timeout: 20_000 });
      expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "" });
      expect(performance.now() - t0).toBeLessThan(5000);
      expect(listing()).toEqual(before);
    }, 30_000);
  }

  it("the limit is a setting: a small limit refuses a small file, a larger one reads it", async () => {
    writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers: {}, stopwatches: {}, alarms: {}, pad: "x".repeat(5000) }));
    process.env.TIME_MCP_MAX_STATE_BYTES = "2048";
    await expect(loadState()).rejects.toThrow(/is 50\d\d bytes, more than the limit of 2048 bytes/);
    process.env.TIME_MCP_MAX_STATE_BYTES = "6000";
    expect(Object.keys((await loadState()).timers)).toEqual([]);
  });

  it("the limit follows the rule of every numeric setting", () => {
    const table: Array<[string | undefined, number]> = [[undefined, 33554432], ["", 33554432], ["abc", 33554432], ["0", 33554432], ["-1", 33554432], ["100", 1024], ["5000.9", 5000], ["99999999999", 1073741824]];
    for (const [text, want] of table) {
      if (text === undefined) delete process.env.TIME_MCP_MAX_STATE_BYTES;
      else process.env.TIME_MCP_MAX_STATE_BYTES = text;
      expect({ text, got: setting("TIME_MCP_MAX_STATE_BYTES") }).toEqual({ text, got: want });
    }
  });
});
