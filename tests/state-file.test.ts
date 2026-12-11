import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { HANDLERS } from "../src/tools.js";
import { loadState, saveState, stateDir, withState } from "../src/state.js";
import { snapshot } from "./fixtures/stdio-client.js";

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

describe("D3: unknown keys of a valid record survive a change", () => {
  // A newer version may add a field to a record. Raw text: JSON.stringify of an object literal
  // would turn a "__proto__" key into a prototype instead of a key.
  const withExtras = (rec: object) =>
    `${JSON.stringify(rec).slice(0, -1)},"future_flag":true,"nested":{"a":[1,2]},"__proto__":{"polluted":1},"constructor":"c"}`;
  const sw = { label: "w", started_at: ISO_A, stopped_at: null };
  const alarm = { label: "a", fires_at: "2099-01-01T00:00:00.000Z", cancelled_at: null };
  const seed = () => writeFileSync(stateFile(), `{"timers":{"t0000001":${withExtras(goodTimer)}},"stopwatches":{"s0000001":${withExtras(sw)}},"alarms":{"a0000001":${withExtras(alarm)}}}`);
  const onDisk = () => JSON.parse(readFileSync(stateFile(), "utf8"));

  it("a record keeps its unknown keys through a change that leaves it alone and through changes that edit it", async () => {
    seed();
    await HANDLERS.stopwatch_start({}); // the first change reads a state.json without a revision
    for (const kind of ["timers", "stopwatches", "alarms"] as const) {
      const rec = onDisk()[kind][{ timers: "t0000001", stopwatches: "s0000001", alarms: "a0000001" }[kind]];
      expect({ kind, flag: rec.future_flag, nested: rec.nested }).toEqual({ kind, flag: true, nested: { a: [1, 2] } });
    }
    // Each of these edits a record that the next read took from the validation cache.
    await HANDLERS.timer_cancel({ timer_id: "t0000001" });
    await HANDLERS.stopwatch_stop({ stopwatch_id: "s0000001" });
    await HANDLERS.alarm_cancel({ alarm_id: "a0000001" });
    const doc = onDisk();
    expect(doc.timers.t0000001.cancelled_at).toBeString();
    expect(doc.stopwatches.s0000001.stopped_at).toBeString();
    expect(doc.alarms.a0000001.cancelled_at).toBeString();
    for (const [kind, id] of [["timers", "t0000001"], ["stopwatches", "s0000001"], ["alarms", "a0000001"]] as const) {
      const rec = doc[kind][id];
      expect(rec.future_flag).toBe(true);
      expect(rec.nested).toEqual({ a: [1, 2] });
      expect(rec.constructor).toBe("c");
      expect(Object.hasOwn(rec, "__proto__")).toBe(true); // an own key, not a prototype
      expect(rec.__proto__).toEqual({ polluted: 1 });
    }
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("the hook keeps them too", async () => {
    writeFileSync(stateFile(), `{"timers":{"t0000001":${withExtras({ ...goodTimer, expires_at: "2020-01-01T00:05:00.000Z" })}},"stopwatches":{},"alarms":{}}`);
    const { notifyDue } = await import("../src/notify-step.js");
    expect((await notifyDue(5000)).length).toBe(1);
    const rec = onDisk().timers.t0000001;
    expect(rec.future_flag).toBe(true);
    expect(rec.notified_at).toBeString();
  });

  it("no tool result names an unknown key, and the views keep their exact fields", async () => {
    seed();
    const timer = JSON.parse(await HANDLERS.timer_check({ timer_id: "t0000001" })).timer;
    expect(Object.keys(timer)).toEqual(["timer_id", "label", "started_at", "expires_at", "cancelled_at", "status", "remaining_seconds"]);
    expect(Object.keys(JSON.parse(await HANDLERS.stopwatch_check({ stopwatch_id: "s0000001" })).stopwatch)).toEqual(["stopwatch_id", "label", "started_at", "stopped_at", "status", "elapsed_seconds"]);
    expect(Object.keys(JSON.parse(await HANDLERS.alarm_check({ alarm_id: "a0000001" })).alarm)).toEqual(["alarm_id", "label", "fires_at", "cancelled_at", "status", "seconds_until_fire"]);
    for (const tool of ["timer_list", "stopwatch_list", "alarm_list", "timer_cancel", "stopwatch_stop", "alarm_cancel"]) {
      const text = await HANDLERS[tool]({ timer_id: "t0000001", stopwatch_id: "s0000001", alarm_id: "a0000001" });
      expect({ tool, leaked: /future_flag|nested|polluted/.test(text) }).toEqual({ tool, leaked: false });
    }
  });
});

describe("D4: a state of a newer format is refused wherever it comes from", () => {
  const MESSAGE = /has format 2, newer than this version reads \(1\); update time-mcp\. Nothing was changed$/;
  const HOOK = resolve(import.meta.dir, "..", "src", "notify-hook.ts");
  const due = { label: "x", started_at: "2020-01-01T00:00:00.000Z", expires_at: "2020-01-01T00:05:00.000Z", cancelled_at: null };
  const newer = (extra: object = {}) => JSON.stringify({ format: 2, futurekey: { a: 1 }, timers: { tea00001: due }, stopwatches: {}, alarms: {}, ...extra });
  const hook = () => spawnSync(process.execPath, [HOOK], { env: { ...process.env, TIME_MCP_STATE_DIR: tmp }, input: "{}", encoding: "utf8", timeout: 20_000 });

  const cases: Array<[string, () => Promise<void> | void]> = [
    ["a state.json without a revision", () => writeFileSync(stateFile(), newer())],
    ["a state.json of another program beside a revision of format 1", async () => { await HANDLERS.stopwatch_start({}); writeFileSync(stateFile(), newer()); }],
    ["a state.json of a newer format that is also of the wrong shape", () => writeFileSync(stateFile(), newer({ timers: "x" }))],
  ];
  for (const [name, setup] of cases) {
    it(`${name}: a read tool, a changing tool and the hook refuse it and write nothing`, async () => {
      await setup();
      const before = snapshot(tmp);
      await expect(HANDLERS.timer_list({})).rejects.toThrow(MESSAGE);
      await expect(HANDLERS.timer_start({ duration: "5m" })).rejects.toThrow(MESSAGE);
      const h = hook();
      expect({ status: h.status, stdout: h.stdout }).toEqual({ status: 0, stdout: "" });
      expect(snapshot(tmp)).toBe(before); // no revision, no copy, no .corrupted file
    });
  }

  it("a revision of a newer format gives the same message", async () => {
    writeFileSync(join(tmp, "state.r1.json"), JSON.stringify({ format: 2, timers: {}, stopwatches: {}, alarms: {}, revision: { n: 1, id: "a".repeat(24), parent: "", pid: 1 } }));
    const before = snapshot(tmp);
    await expect(HANDLERS.timer_list({})).rejects.toThrow(MESSAGE);
    await expect(HANDLERS.timer_start({ duration: "5m" })).rejects.toThrow(MESSAGE);
    expect(snapshot(tmp)).toBe(before);
  });
});

describe("D4b: the format check runs first, on anything that parses as a JSON object", () => {
  const MESSAGE = /has format .+, newer than this version reads \(1\); update time-mcp\. Nothing was changed$/;
  const HOOK = resolve(import.meta.dir, "..", "src", "notify-hook.ts");
  const hook = () => spawnSync(process.execPath, [HOOK], { env: { ...process.env, TIME_MCP_STATE_DIR: tmp }, input: "{}", encoding: "utf8", timeout: 20_000 });
  const due = { label: "x", started_at: "2020-01-01T00:00:00.000Z", expires_at: "2020-01-01T00:05:00.000Z", cancelled_at: null };
  const mark = (n: number, pid: unknown = 1) => ({ n, id: String(n).repeat(24).slice(0, 24), parent: "", pid });
  const revision = (n: number, extra: object = {}, markPid: unknown = 1) => JSON.stringify({ timers: { tea00001: due }, stopwatches: {}, alarms: {}, ...extra, revision: mark(n, markPid) });
  const refused = async () => {
    const before = snapshot(tmp);
    await expect(HANDLERS.timer_list({})).rejects.toThrow(MESSAGE);
    await expect(HANDLERS.timer_start({ duration: "5m" })).rejects.toThrow(MESSAGE);
    const h = hook();
    expect({ status: h.status, stdout: h.stdout }).toEqual({ status: 0, stdout: "" });
    expect(snapshot(tmp)).toBe(before); // nothing renamed aside, nothing written
  };

  it("a newer revision whose mark this version cannot read is not damage: it is refused, not renamed aside", async () => {
    writeFileSync(join(tmp, "state.r1.json"), revision(1));
    writeFileSync(join(tmp, "state.r2.json"), revision(2, { format: 2 }, "123")); // the pid of the mark is a string
    await refused();
    expect(readdirSync(tmp).filter((n) => n.includes("damaged"))).toEqual([]);
  });

  for (const [name, text] of [["a string", '"2"'], ["true", "true"], ["null", "null"], ["an array", "[2]"], ["an object", "{}"], ["1e999 (Infinity)", "1e999"], ["a float above 1", "1.5"]] as const) {
    it(`format as ${name} in a revision is refused with the same message`, async () => {
      writeFileSync(join(tmp, "state.r1.json"), revision(1).replace("{", `{"format":${text},`));
      await refused();
    });
    it(`format as ${name} in a state.json of another program is refused with the same message`, async () => {
      writeFileSync(stateFile(), JSON.stringify({ timers: { tea00001: due }, stopwatches: {}, alarms: {} }).replace("{", `{"format":${text},`));
      await refused();
    });
  }

  for (const text of ["1", "1.0", "0", "0.5", "-3"]) {
    it(`format ${text} (not above 1) and a missing format are read`, async () => {
      writeFileSync(join(tmp, "state.r1.json"), revision(1).replace("{", `{"format":${text},`));
      expect(JSON.parse(await HANDLERS.timer_list({})).count).toBe(1);
    });
  }
  it("a missing format is read", async () => {
    writeFileSync(join(tmp, "state.r1.json"), revision(1));
    expect(JSON.parse(await HANDLERS.timer_list({})).count).toBe(1);
  });

  it("the message does not repeat a hostile format value unclean", async () => {
    writeFileSync(join(tmp, "state.r1.json"), revision(1).replace("{", '{"format":"a\\u202Eb\\ud83d\\ude00\\udb40\\udc41",'));
    await expect(HANDLERS.timer_list({})).rejects.toThrow(/has format "a b😀 "/);
  });
});

describe("D5b: a foreign state.json merged into a head record keeps keys named like Object.prototype members", () => {
  it("constructor, __proto__ and toString survive as own keys, and nothing is polluted", async () => {
    const id = JSON.parse(await HANDLERS.timer_start({ duration: "5m" })).timer_id as string;
    const rec = JSON.parse(readFileSync(stateFile(), "utf8")).timers[id];
    const text = `${JSON.stringify(rec).slice(0, -1)},"custom":"kept","__proto__":{"polluted":1},"constructor":"c","toString":"t"}`;
    writeFileSync(stateFile(), `{"timers":{"${id}":${text}},"stopwatches":{},"alarms":{}}`); // no revision mark: another program wrote it
    await HANDLERS.stopwatch_start({}); // a change merges the foreign copy into the head
    const merged = JSON.parse(readFileSync(stateFile(), "utf8")).timers[id];
    expect(merged.custom).toBe("kept");
    expect(merged.constructor).toBe("c");
    expect(merged.toString).toBe("t");
    expect(Object.hasOwn(merged, "__proto__")).toBe(true);
    expect(merged.__proto__).toEqual({ polluted: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("D3b: an engine message that quotes the file is cleaned on stderr", () => {
  it("a state.json that does not parse: the read line and the moved-aside line hold no unsafe code point", async () => {
    writeFileSync(stateFile(), '{"x": \u{202E}foo\u{E0041}}');
    await HANDLERS.timer_list({}); // read line: showing an empty state
    await HANDLERS.timer_start({ duration: "5m" }); // change: moved aside
    const lines = (process.stderr.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])).filter((l) => l.includes("failed to parse"));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(/[\u{202E}\u{E0000}-\u{E007F}]/u.test(line)).toBe(false);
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
