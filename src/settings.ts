// Numeric settings from the environment. One rule for every setting:
//   - blank, text (including `Infinity` and `NaN`), a hexadecimal, octal or binary form, zero
//     or a negative number give the default;
//   - a decimal number (digits, an optional fraction, an optional exponent such as `1e3`) is
//     held to the range from `min` to `max`; a whole-number setting then rounds down.
// This module imports nothing: the notify hook reads it on every prompt.

export interface Range { def: number; min: number; max: number; whole?: boolean }

const PLAIN_DECIMAL = /^(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;

/** The value of the setting `name`; `invalid` holds its text when the text gave the default. */
export function readSetting(name: string, range: Range): { value: number; invalid: string | null } {
  const raw = process.env[name]?.trim();
  if (!raw) return { value: range.def, invalid: null };
  const n = PLAIN_DECIMAL.test(raw) ? Number(raw) : NaN;
  if (!(n > 0)) return { value: range.def, invalid: raw };
  const held = Math.min(range.max, Math.max(range.min, n));
  return { value: range.whole ? Math.floor(held) : held, invalid: null };
}

// Retention and size:
//   TIME_MCP_RETENTION_DAYS  settled records older than this are removed on the next change (default 30)
//   TIME_MCP_MAX_RECORDS     the most valid records the state file holds (default 10000)
const RETENTION_DAYS: Range = { def: 30, min: 1, max: 36500, whole: true };
const MAX_RECORDS: Range = { def: 10000, min: 1, max: 1_000_000, whole: true };

export function retentionSettings(): { retentionDays: number; maxRecords: number } {
  return {
    retentionDays: readSetting("TIME_MCP_RETENTION_DAYS", RETENTION_DAYS).value,
    maxRecords: readSetting("TIME_MCP_MAX_RECORDS", MAX_RECORDS).value,
  };
}
