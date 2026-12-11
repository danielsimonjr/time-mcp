// Numeric settings from the environment. This is the one table of them, and one rule for
// every setting:
//   - blank gives the default, and no warning;
//   - text (including `Infinity` and `NaN`), a hexadecimal, octal or binary form, zero or a
//     negative number give the default, and one warning to stderr for each distinct text;
//   - a decimal number (digits, an optional fraction, an optional exponent such as `1e3`) is
//     held to the range from `min` to `max`, without a warning; a whole-number setting then
//     rounds down.
// The table in the README lists the same names, defaults and ranges; tests/readme.test.ts
// compares the two. This module imports only text.ts, which imports nothing: the notify hook reads
// it on every prompt.
import { printable } from "./text.js";

export interface Range { def: number; min: number; max: number; whole?: boolean }

export const SETTINGS = {
  // How long a change tries again when other writers win, in ms.
  TIME_MCP_LOCK_TIMEOUT_MS: { def: 5000, min: 1, max: 60_000 },
  // The same bound for the notify hook, in ms.
  TIME_MCP_HOOK_TIMEOUT_MS: { def: 1000, min: 1, max: 60_000 },
  // The largest file the store reads, in bytes (32 MiB; 1 GiB at most).
  TIME_MCP_MAX_STATE_BYTES: { def: 32 * 1024 * 1024, min: 1024, max: 1024 * 1024 * 1024, whole: true },
  // Settled records older than this are removed by the next change, in days.
  TIME_MCP_RETENTION_DAYS: { def: 30, min: 1, max: 36500, whole: true },
  // The most valid records the state file holds.
  TIME_MCP_MAX_RECORDS: { def: 10000, min: 1, max: 1_000_000, whole: true },
  // The most bytes of record lines one prompt shows.
  TIME_MCP_HOOK_MAX_BYTES: { def: 4096, min: 512, max: 65_536, whole: true },
  // The most records one prompt shows.
  TIME_MCP_HOOK_MAX_LINES: { def: 20, min: 1, max: 1000, whole: true },
} as const satisfies Record<string, Range>;

export type SettingName = keyof typeof SETTINGS;

const PLAIN_DECIMAL = /^(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;
const warned = new Set<string>();

/** The value of the setting `name`. A text that gives the default is named once on stderr. */
export function setting(name: SettingName): number {
  const range: Range = SETTINGS[name];
  const raw = process.env[name]?.trim();
  if (!raw) return range.def;
  const n = PLAIN_DECIMAL.test(raw) ? Number(raw) : NaN;
  if (!(n > 0)) {
    if (!warned.has(`${name}=${raw}`)) {
      warned.add(`${name}=${raw}`); // once for each text in a process: the code reads a setting often
      process.stderr.write(`time-mcp: ${name}='${printable(raw)}' is not a positive number; using ${range.def}\n`); // the text can hold a newline
    }
    return range.def;
  }
  const held = Math.min(range.max, Math.max(range.min, n));
  return range.whole ? Math.floor(held) : held;
}

export function retentionSettings(): { retentionDays: number; maxRecords: number } {
  return { retentionDays: setting("TIME_MCP_RETENTION_DAYS"), maxRecords: setting("TIME_MCP_MAX_RECORDS") };
}
