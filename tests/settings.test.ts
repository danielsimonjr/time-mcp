// D5: one rule for every numeric setting. The table in src/settings.ts is the one place that
// holds each default and range; README.md repeats it, and tests/readme.test.ts compares the two.
import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { SETTINGS, setting, type SettingName } from "../src/settings.js";

const NAMES = Object.keys(SETTINGS) as SettingName[];
const saved: Record<string, string | undefined> = {};
let write: ReturnType<typeof spyOn>;

beforeEach(() => {
  for (const name of NAMES) { saved[name] = process.env[name]; delete process.env[name]; }
  write = spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  mock.restore();
});

const warnings = () => write.mock.calls.map((c) => String(c[0]));

describe("D5: every numeric setting warns once when its text falls back to the default", () => {
  it("the table holds the seven numeric settings", () => {
    expect([...NAMES].sort()).toEqual([
      "TIME_MCP_HOOK_MAX_BYTES", "TIME_MCP_HOOK_MAX_LINES", "TIME_MCP_HOOK_TIMEOUT_MS", "TIME_MCP_LOCK_TIMEOUT_MS",
      "TIME_MCP_MAX_RECORDS", "TIME_MCP_MAX_STATE_BYTES", "TIME_MCP_RETENTION_DAYS",
    ]);
  });

  // A text warns once for each process, so each run uses texts that no other test has used.
  const uniq = `${process.pid}-${Date.now()}`;

  for (const name of NAMES) {
    it(`${name}: a bad value gives the default and one warning for each distinct text`, () => {
      for (const bad of [`abc-${uniq}`, `0x10-${uniq}`, `1,5-${uniq}`]) {
        process.env[name] = bad;
        expect({ name, bad, value: setting(name) }).toEqual({ name, bad, value: SETTINGS[name].def });
      }
      expect(warnings()).toHaveLength(3);
      expect(warnings()[0]).toBe(`time-mcp: ${name}='abc-${uniq}' is not a positive number; using ${SETTINGS[name].def}\n`);
      process.env[name] = `abc-${uniq}`;
      setting(name);
      setting(name);
      expect(warnings()).toHaveLength(3); // the same text again adds none
    });

    it(`${name}: zero, a negative number, Infinity and NaN give the default`, () => {
      for (const bad of ["0", "-3", "Infinity", "NaN"]) {
        process.env[name] = bad;
        expect({ name, bad, value: setting(name) }).toEqual({ name, bad, value: SETTINGS[name].def });
      }
    });

    it(`${name}: a blank value, a number in range and a number out of range write no warning`, () => {
      for (const ok of ["", "   ", String(SETTINGS[name].def), "1e300", "0.5", ` ${SETTINGS[name].min} `]) {
        process.env[name] = ok;
        setting(name);
      }
      expect(warnings()).toEqual([]);
    });
  }

  it("a text with a newline cannot forge a stderr line, and an unsafe code point is cleaned", () => {
    process.env.TIME_MCP_MAX_RECORDS = `abc\ntime-mcp: forged line\u{202E}${uniq}`;
    setting("TIME_MCP_MAX_RECORDS");
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0].split("\n")).toHaveLength(2); // the text and the end of the line
    expect(warnings()[0]).not.toContain("\u{202E}");
  });

  it("the out-of-range values are held to the range, and a whole-number setting rounds down", () => {
    process.env.TIME_MCP_HOOK_MAX_LINES = "2.9";
    expect(setting("TIME_MCP_HOOK_MAX_LINES")).toBe(2);
    process.env.TIME_MCP_HOOK_MAX_LINES = "99999";
    expect(setting("TIME_MCP_HOOK_MAX_LINES")).toBe(1000);
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "0.5";
    expect(setting("TIME_MCP_LOCK_TIMEOUT_MS")).toBe(1); // a time setting keeps the fraction above the minimum
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "2.5";
    expect(setting("TIME_MCP_LOCK_TIMEOUT_MS")).toBe(2.5);
  });
});
