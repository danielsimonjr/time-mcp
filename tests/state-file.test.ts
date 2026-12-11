import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { HANDLERS } from "../src/tools.js";
import { loadState, saveState, stateDir, withState } from "../src/state.js";

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "HOME", "USERPROFILE"];

const ISO_A = "2030-01-01T00:00:00.000Z";
const ISO_B = "2030-01-01T00:05:00.000Z";
const goodTimer = { label: "good", started_at: ISO_A, expires_at: ISO_B, cancelled_at: null };

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-file-"));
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

const stateFile = () => join(tmp, "state.json");
const strayFiles = () => readdirSync(tmp).filter((f) => f !== "state.json");

describe("D5: a blank TIME_MCP_STATE_DIR counts as absent", () => {
  // homedir() is not redirected in-process on every platform, so this checks the
  // resolved path and writes nothing.
  for (const blank of ["", "   ", "\t"]) {
    it(`stateDir() falls back to the home folder with TIME_MCP_STATE_DIR=${JSON.stringify(blank)}`, () => {
      process.env.TIME_MCP_STATE_DIR = blank;
      expect(stateDir()).toBe(join(homedir(), ".time-mcp"));
    });
  }
});

describe("D2: a read error other than a missing file fails and writes nothing", () => {
  it("loadState rejects when state.json cannot be read", async () => {
    mkdirSync(stateFile()); // reading a folder fails with EISDIR
    await expect(loadState()).rejects.toThrow(/cannot read the state file/i);
  });

  it("a mutating tool fails and leaves no file behind", async () => {
    mkdirSync(stateFile());
    await expect(HANDLERS.timer_start({ duration: "5m" })).rejects.toThrow(/cannot read the state file/i);
    expect(strayFiles()).toEqual([]);
  });

  it("a missing file still means an empty state", async () => {
    const s = await loadState();
    expect(Object.keys(s.timers)).toEqual([]);
  });
});

describe("D6: no leftover files, and read-only tools write nothing", () => {
  it("a failed save removes its temporary file", async () => {
    mkdirSync(stateFile()); // the final rename onto a folder fails
    await expect(saveState({ timers: {}, stopwatches: {}, alarms: {} })).rejects.toThrow();
    expect(strayFiles()).toEqual([]);
  });

  it("read-only tools do not rename a corrupt state file", async () => {
    writeFileSync(stateFile(), "{not valid json");
    await HANDLERS.timer_list({});
    await HANDLERS.timer_check({ timer_id: "abcdefgh" });
    expect(readdirSync(tmp)).toEqual(["state.json"]);
    expect(readFileSync(stateFile(), "utf8")).toBe("{not valid json");
  });

  it("a mutating tool keeps a backup of a corrupt state file", async () => {
    writeFileSync(stateFile(), "{not valid json");
    const r = JSON.parse(await HANDLERS.timer_start({ duration: "5m" }));
    expect(r.status).toBe("ok");
    const backup = readdirSync(tmp).find((f) => f.startsWith("state.json.corrupted."));
    expect(backup).toBeDefined();
    expect(readFileSync(join(tmp, backup as string), "utf8")).toBe("{not valid json");
  });

  for (const text of ["[]", "null", "42", '"x"', '{"timers":"x"}', '{"alarms":[1,2]}']) {
    it(`valid JSON of the wrong shape (${text}) is backed up like a corrupt file`, async () => {
      writeFileSync(stateFile(), text);
      const r = JSON.parse(await HANDLERS.timer_start({ duration: "5m" }));
      expect(r.status).toBe("ok");
      const backup = readdirSync(tmp).find((f) => f.startsWith("state.json.corrupted."));
      expect(backup).toBeDefined();
      expect(readFileSync(join(tmp, backup as string), "utf8")).toBe(text);
    });
  }
});

describe("D4: a malformed record survives a save", () => {
  it("timer_start keeps the malformed record in the file unchanged", async () => {
    const bad = { label: "bad" };
    writeFileSync(stateFile(), JSON.stringify({ timers: { good0001: goodTimer, bad00001: bad }, stopwatches: {}, alarms: {} }));
    const r = JSON.parse(await HANDLERS.timer_start({ duration: "5m" }));
    expect(r.status).toBe("ok");
    const onDisk = JSON.parse(readFileSync(stateFile(), "utf8"));
    expect(onDisk.timers.bad00001).toEqual(bad);
    expect(onDisk.timers.good0001).toEqual(goodTimer);
    expect(Object.keys(onDisk.timers)).toHaveLength(3);
  });

  it("a record under an invalid id also survives a save", async () => {
    writeFileSync(stateFile(), `{"timers":{"bad id!":${JSON.stringify(goodTimer)}},"stopwatches":{},"alarms":{}}`);
    await withState(() => undefined);
    const onDisk = JSON.parse(readFileSync(stateFile(), "utf8"));
    expect(onDisk.timers["bad id!"]).toEqual(goodTimer);
  });
});

describe("D11: timestamps are validated on load", () => {
  it("a record with a non-ISO timestamp is not shown and is kept in the file", async () => {
    const garbage = { ...goodTimer, expires_at: "garbage" };
    writeFileSync(stateFile(), JSON.stringify({ timers: { garb0001: garbage }, stopwatches: {}, alarms: {} }));
    const s = await loadState();
    expect(Object.keys(s.timers)).toEqual([]);
    const r = JSON.parse(await HANDLERS.timer_check({ timer_id: "garb0001" }));
    expect(r.status).toBe("error");
    await withState(() => undefined);
    expect(JSON.parse(readFileSync(stateFile(), "utf8")).timers.garb0001).toEqual(garbage);
  });
});
