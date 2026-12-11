// Retention and size (from the environment; a blank, non-numeric or
// non-positive value gives the default):
//   TIME_MCP_RETENTION_DAYS  finished records older than this are removed on the next change (default 30)
//   TIME_MCP_MAX_RECORDS     the most valid records the state file holds (default 10000)
// This module imports nothing: the notify hook reads it on every prompt.
const RETENTION = {
  TIME_MCP_RETENTION_DAYS: { def: 30, max: 36500 },
  TIME_MCP_MAX_RECORDS: { def: 10000, max: 1_000_000 },
} as const;

function positive(name: keyof typeof RETENTION): number {
  const { def, max } = RETENTION[name];
  const n = Number(process.env[name]?.trim() || NaN);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(max, Math.floor(n));
}

export function retentionSettings(): { retentionDays: number; maxRecords: number } {
  return { retentionDays: positive("TIME_MCP_RETENTION_DAYS"), maxRecords: positive("TIME_MCP_MAX_RECORDS") };
}
