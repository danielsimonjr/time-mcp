// The part of the notify hook that runs only when something may be due. It
// loads luxon and zod, so the hook imports it only then.
import { DateTime } from "luxon";
import { withState } from "./state.js";
import { printable } from "./text.js";
import type { State } from "./state.js";

/**
 * Mark the due records as notified and commit, within `timeoutMs`. Returns the
 * lines of the committed attempt only. When other writers win until the bound,
 * this throws, nothing is marked, and the records stay due for the next prompt.
 */
export function notifyDue(timeoutMs: number): Promise<string[]> {
  return withState(
    (s) => collectNotifications(s, DateTime.utc()).lines,
    { saveIf: (found) => found.length > 0, timeoutMs, retryBusy: false },
  );
}

export function formatSeconds(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Labels and ids come from the state file; printable() keeps each on one line.
function labelPart(label: string | null | undefined): string {
  return label ? ` '${printable(label)}'` : "";
}

/** The most records one prompt shows (TIME_MCP_HOOK_MAX_LINES; default 20, 1 to 1000). */
const MAX_LINES = { def: 20, min: 1, max: 1000 };

export function maxLines(): number {
  const n = Number(process.env.TIME_MCP_HOOK_MAX_LINES?.trim() || NaN);
  if (!Number.isFinite(n) || n < 1) return MAX_LINES.def;
  return Math.min(MAX_LINES.max, Math.floor(n));
}

/**
 * Mark due timers and alarms as notified and return one line for each. At most
 * maxLines() records are shown and marked; a last line counts the others, and
 * the next prompt shows them.
 */
export function collectNotifications(state: State, now: DateTime): { lines: string[]; state: State } {
  const lines: string[] = [];
  const nowIso = now.toISO() ?? "";
  const limit = maxLines();
  let more = 0;

  const due: Array<{ record: { notified_at?: string | null }; line: string }> = [];
  for (const [timerId, record] of Object.entries(state.timers)) {
    if (record.cancelled_at || record.notified_at) continue;
    const expiresAt = DateTime.fromISO(record.expires_at);
    if (!expiresAt.isValid || now < expiresAt) continue; // loadState never gives an invalid one
    const ago = formatSeconds(Math.floor(now.diff(expiresAt, "seconds").seconds));
    due.push({ record, line: `\u{1F514} Timer${labelPart(record.label)} (${printable(timerId)}) expired ${ago} ago` });
  }
  for (const [alarmId, record] of Object.entries(state.alarms)) {
    if (record.cancelled_at || record.notified_at) continue;
    const firesAt = DateTime.fromISO(record.fires_at);
    if (!firesAt.isValid || now < firesAt) continue;
    const ago = formatSeconds(Math.floor(now.diff(firesAt, "seconds").seconds));
    due.push({ record, line: `\u{1F514} Alarm${labelPart(record.label)} (${printable(alarmId)}) fired ${ago} ago` });
  }
  for (const { record, line } of due) {
    if (lines.length >= limit) { more++; continue; }
    lines.push(line);
    record.notified_at = nowIso;
  }
  if (more > 0) lines.push(`\u{1F514} ${more} more due; they show on the next prompt`);

  return { lines, state };
}

