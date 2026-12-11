import * as chrono from "chrono-node";
import { DateTime } from "luxon";
import { resolveZone, wallClock } from "./time.js";

const DURATION_RE = /^\s*(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\s*$/;
const BARE_NUMBER_RE = /^\s*\d+\s*$/;
const RELATIVE_IN_RE = /^\s*in\s+(.+?)\s*$/i;
const TODAY_AT_RE = /^\s*today\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/i;
const TOMORROW_AT_RE = /^\s*tomorrow\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/i;
// Accepts "YYYY-MM-DD HH:MM[:SS][Z|+HH:MM]" or "YYYY-MM-DDTHH:MM[:SS][Z|+HH:MM]"; 'z' is the same as 'Z'.
const ISO_RE =
  /^\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?([Zz]|[+-]\d{2}:?\d{2})?\s*$/;

/** The longest accepted duration, in days. Longer values leave the supported date range. */
export const MAX_DURATION_DAYS = 36500;
const MAX_DURATION_SECONDS = MAX_DURATION_DAYS * 86400;

/** A duration that parses but is out of range. It is never treated as "not a duration". */
export class DurationRangeError extends Error {}

export function parseDuration(s: string): number {
  if (!s || !s.trim()) throw new Error("Duration is empty");
  let total: number;
  if (BARE_NUMBER_RE.test(s)) {
    total = Number(s.trim());
  } else {
    const m = DURATION_RE.exec(s);
    if (!m || !(m[1] || m[2] || m[3] || m[4])) {
      throw new Error(
        `Malformed duration '${s}'; expected forms like '5m', '1h30m', '90s', '2d'`
      );
    }
    const [, d, h, mi, sec] = m;
    total = (+(d ?? 0)) * 86400 + (+(h ?? 0)) * 3600 + (+(mi ?? 0)) * 60 + (+(sec ?? 0));
  }
  if (!Number.isSafeInteger(total) || total > MAX_DURATION_SECONDS) {
    throw new DurationRangeError(`Duration '${s.trim()}' is too large; the maximum is ${MAX_DURATION_DAYS}d`);
  }
  return total;
}

function strictParse(s: string, zone: string, now: DateTime): DateTime | null {
  const iso = ISO_RE.exec(s);
  if (iso) {
    const [, y, mo, d, h, mi, sec, offset] = iso;
    const fields = { year: +y, month: +mo, day: +d, hour: +h, minute: +mi, second: sec === undefined ? undefined : +sec };
    // The wall-clock rules apply to every form, also with an explicit offset.
    const local = wallClock(offset ? "UTC" : zone, fields);
    if (!offset) return local;
    const dt = DateTime.fromISO(s.trim().replace(" ", "T").replace(/z$/, "Z"), { setZone: true });
    if (!dt.isValid) throw new Error(`Invalid date or time: '${s.trim()}'`);
    return dt;
  }
  const rel = RELATIVE_IN_RE.exec(s);
  if (rel) {
    try {
      return now.setZone(zone).plus({ seconds: parseDuration(rel[1]) });
    } catch (err) {
      if (err instanceof DurationRangeError) throw err;
      return null; // not a compact duration; the natural-language parser may read it
    }
  }
  const day = TODAY_AT_RE.exec(s) ? 0 : TOMORROW_AT_RE.exec(s) ? 1 : -1;
  if (day >= 0) {
    const [, h, mi, sec] = (day === 0 ? TODAY_AT_RE : TOMORROW_AT_RE).exec(s) as RegExpExecArray;
    const date = now.setZone(zone).plus({ days: day });
    return wallClock(zone, {
      year: date.year, month: date.month, day: date.day,
      hour: +h, minute: +mi, second: sec === undefined ? undefined : +sec,
    });
  }
  return null;
}

/**
 * Parse an alarm time. Naive times are read in `tzName` (a missing or blank
 * name means UTC). Throws an Error with a user-facing message.
 */
export function parseAlarmTime(s: string, tzName?: string | null, now: DateTime = DateTime.utc()): DateTime {
  const zone = resolveZone(tzName, () => "UTC");
  const strict = strictParse(s, zone, now);
  if (strict) return strict;
  // Fallback: chrono-node with forwardDate
  const results = chrono.parse(s, new Date(), { forwardDate: true });
  if (results.length > 0) {
    const date = results[0].start.date();
    const dt = DateTime.fromJSDate(date).setZone(zone, { keepLocalTime: true });
    if (dt.isValid) return dt;
  }
  throw new Error(`Could not parse alarm time: '${s}'`);
}
