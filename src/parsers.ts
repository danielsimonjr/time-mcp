import * as chrono from "chrono-node";
import { DateTime } from "luxon";
import { printable } from "./text.js";
import { resolveZone, wallClock } from "./time.js";

const DURATION_RE = /^\s*(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\s*$/;
const BARE_NUMBER_RE = /^\s*\d+\s*$/;
const RELATIVE_IN_RE = /^\s*in\s+(.+?)\s*$/i;
const RELATIVE_FROM_NOW_RE = /^\s*(.+?)\s+(?:from\s+now|later)\s*$/i;
const TODAY_AT_RE = /^\s*today\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/i;
const TOMORROW_AT_RE = /^\s*tomorrow\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/i;
// Accepts "YYYY-MM-DD HH:MM[:SS][Z|+HH:MM]" or "YYYY-MM-DDTHH:MM[:SS][Z|+HH:MM]"; 'z' is the same as 'Z'.
const ISO_RE =
  /^\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?([Zz]|[+-]\d{2}:?\d{2})?\s*$/;

/** Words that may stand next to a time without changing it ("at 5pm", "on friday"). */
const FILLER_RE = /\b(?:at|on|by|around|the)\b/gi;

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
        `Malformed duration '${printable(s)}'; expected forms like '5m', '1h30m', '90s', '2d'`
      );
    }
    const [, d, h, mi, sec] = m;
    total = (+(d ?? 0)) * 86400 + (+(h ?? 0)) * 3600 + (+(mi ?? 0)) * 60 + (+(sec ?? 0));
  }
  if (!Number.isSafeInteger(total) || total > MAX_DURATION_SECONDS) {
    throw new DurationRangeError(`Duration '${printable(s.trim())}' is too large; the maximum is ${MAX_DURATION_DAYS}d`);
  }
  return total;
}

const WORD_UNITS: ReadonlyArray<[RegExp, number]> = [
  [/^(?:w|wks?|weeks?)$/i, 7 * 86400],
  [/^(?:d|days?)$/i, 86400],
  [/^(?:h|hrs?|hours?)$/i, 3600],
  [/^(?:m|mins?|minutes?)$/i, 60],
  [/^(?:s|secs?|seconds?)$/i, 1],
];
const NUMBER_WORDS: ReadonlyArray<string> = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
];
// <amount> <unit>, where the amount is a number, a number word, "a", "an" or "half a(n)".
const WORD_PART_RE = /(half\s+an?|\d+(?:\.\d+)?|[a-z]+)\s*([a-z]+)\s*(?:,|and)?\s*/giy;

function amount(word: string): number | null {
  const w = word.toLowerCase().replace(/\s+/g, " ");
  if (/^\d/.test(w)) return Number(w);
  if (w === "a" || w === "an") return 1;
  if (w === "half a" || w === "half an") return 0.5;
  const i = NUMBER_WORDS.indexOf(w);
  return i >= 0 ? i : null;
}

/**
 * Seconds of a duration in words ("2 hours", "an hour", "two hours", "half an
 * hour", "1.5 hours", "1 hour 30 minutes", "2 weeks"), or null when the text is
 * not one. A day is 86400 seconds; a fraction of a second is rounded.
 */
function parseWordDuration(s: string): number | null {
  const text = s.trim();
  WORD_PART_RE.lastIndex = 0;
  let total = 0;
  let parts = 0;
  let m: RegExpExecArray | null;
  while (WORD_PART_RE.lastIndex < text.length && (m = WORD_PART_RE.exec(text))) {
    const unit = WORD_UNITS.find(([re]) => re.test(m?.[2] ?? ""));
    const n = amount(m[1]);
    if (!unit || n === null) return null;
    total += n * unit[1];
    parts++;
  }
  if (parts === 0 || WORD_PART_RE.lastIndex < text.length) return null;
  total = Math.round(total);
  if (!Number.isSafeInteger(total) || total > MAX_DURATION_SECONDS) {
    throw new DurationRangeError(`Duration '${printable(text)}' is too large; the maximum is ${MAX_DURATION_DAYS}d`);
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
    if (!dt.isValid) throw new Error(`Invalid date or time: '${printable(s.trim())}'`);
    return dt;
  }
  const rel = RELATIVE_IN_RE.exec(s) ?? RELATIVE_FROM_NOW_RE.exec(s);
  if (rel) {
    // A relative time is counted from the current instant, never from wall-clock fields.
    let seconds: number | null;
    try {
      seconds = parseDuration(rel[1]);
    } catch (err) {
      if (err instanceof DurationRangeError) throw err;
      seconds = parseWordDuration(rel[1]);
    }
    if (seconds !== null) return now.setZone(zone).plus({ seconds });
    // Otherwise the natural-language parser may read it.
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
  // Natural language: chrono-node reads the text against the current instant and
  // the zone's current offset, so the process time zone never takes part.
  const reference = { instant: now.toJSDate(), timezone: now.setZone(zone).offset };
  const [result] = chrono.parse(s, reference, { forwardDate: true });
  if (result) {
    // Text that chrono did not read ("tomorrow 9": the 9) would be dropped without a word and
    // give a wrong time: refuse it. Only filler words ("at", "on", "by") may stay unread.
    const unread = `${s.slice(0, result.index)} ${s.slice(result.index + result.text.length)}`.replace(FILLER_RE, " ").replace(/[\s,.;:!]+/g, " ").trim();
    if (unread) throw new Error(`Could not parse alarm time: '${printable(s)}' (text not understood: '${printable(unread)}')`);
    const start = result.start;
    // An explicit zone in the text, or a relative phrase ("in 2 hours"): chrono's instant is exact.
    if (start.isCertain("timezoneOffset")) return DateTime.fromJSDate(result.date()).setZone(zone);
    // A wall-clock reading: rebuild it in the IANA zone, so the offset on that
    // date applies (not today's offset) and the wall-clock rules hold.
    // A weekday without a modifier ("friday 14:00", "friday"): the next occurrence of that weekday
    // and time, today when the time is still ahead. chrono's own forward step depends on the zone
    // offset, so the day is chosen here.
    if (start.isCertain("weekday") && !start.isCertain("day") && !/\b(?:next|last|past|previous|this)\b/i.test(result.text)) {
      const today = now.setZone(zone);
      const weekday = start.get("weekday") || 7; // chrono: 0 is Sunday; luxon: 7 is Sunday
      for (let days = (weekday - today.weekday + 7) % 7; ; days += 7) {
        const day = today.plus({ days });
        const at = wallClock(zone, { year: day.year, month: day.month, day: day.day, hour: start.get("hour") ?? 12, minute: start.get("minute") ?? 0, second: start.get("second") ?? 0 });
        if (at > now) return at;
      }
    }
    const at = wallClock(zone, {
      year: start.get("year") ?? now.year,
      month: start.get("month") ?? now.month,
      day: start.get("day") ?? now.day,
      hour: start.get("hour") ?? 0,
      minute: start.get("minute") ?? 0,
      second: start.get("second") ?? 0,
    });
    // One rule for every bare time of day (5pm, noon, midnight, tonight, this evening): a time
    // that is not after the current instant means its next occurrence, on the next calendar day.
    // A phrase that names a day (a weekday, a date, tomorrow) is not rolled.
    const namesDay = start.isCertain("weekday") || (start.isCertain("day") && !/\btonight\b/i.test(result.text));
    if (!namesDay && at <= now) {
      const d = at.plus({ days: 1 });
      return wallClock(zone, { year: d.year, month: d.month, day: d.day, hour: at.hour, minute: at.minute, second: at.second });
    }
    return at;
  }
  throw new Error(`Could not parse alarm time: '${printable(s)}'`);
}
