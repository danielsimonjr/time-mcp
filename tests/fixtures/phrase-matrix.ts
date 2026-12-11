// The phrase matrix: phrases x reference instants x zones. The expected value of each cell is
// computed from a rule with luxon (never by calling the parser), so a wrong parser cannot
// pass by agreeing with itself. The rules are in the README ("Time phrases").
import { DateTime } from "luxon";
import { parseAlarmTime } from "../../src/parsers.ts";

export const ZONES = ["UTC", "America/Chicago", "Europe/London", "Asia/Kolkata", "Australia/Lord_Howe", "Pacific/Kiritimati"];
const SPRING: Record<string, string> = { "America/Chicago": "2030-03-10", "Europe/London": "2030-03-31", "Australia/Lord_Howe": "2030-10-06" };
const FALL: Record<string, string> = { "America/Chicago": "2030-11-03", "Europe/London": "2030-10-27", "Australia/Lord_Howe": "2030-04-07" };
export const REFS: Array<{ name: string; local: (zone: string) => string }> = [
  { name: "just before local midnight", local: () => "2030-06-12T23:59:30" },
  { name: "just after local midnight", local: () => "2030-06-13T00:00:30" },
  { name: "spring-forward day", local: (z) => `${SPRING[z] ?? "2030-03-10"}T00:30:00` },
  { name: "fall-back day", local: (z) => `${FALL[z] ?? "2030-11-03"}T00:30:00` },
  { name: "leap day", local: () => "2028-02-29T12:00:30" },
  { name: "leap day, exactly noon", local: () => "2028-02-29T12:00:00" },
  { name: "Friday before 14:00", local: () => "2030-06-14T10:00:30" },
  { name: "Friday after 14:00", local: () => "2030-06-14T15:00:30" },
  { name: "year end", local: () => "2030-12-31T23:30:00" },
];

type Expect = { at: number } | { error: RegExp } | { notFuture: true };

/** The instant of a wall-clock time in a zone: the first one when it occurs twice, "gap" when it never occurs. */
function localInstant(zone: string, y: number, mo: number, d: number, h: number, mi: number): number | "gap" {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const offsets = new Set<number>();
  for (let k = -48; k <= 48; k++) offsets.add(DateTime.fromMillis(wall + k * 3_600_000, { zone }).offset);
  const hits = [...offsets].map((o) => wall - o * 60_000).filter((t) => {
    const l = DateTime.fromMillis(t, { zone });
    return l.year === y && l.month === mo && l.day === d && l.hour === h && l.minute === mi;
  });
  return hits.length === 0 ? "gap" : Math.min(...hits);
}

const GAP = /spring-forward gap/;
const UNPARSABLE = /Could not parse|not recognised|unrecognised/i;

interface Phrase { text: string; rule: string; expect: (ref: DateTime) => Expect }
const wall = (ref: DateTime, days: number, h: number, mi: number): Expect => {
  const day = ref.plus({ days });
  const at = localInstant(ref.zoneName ?? "UTC", day.year, day.month, day.day, h, mi);
  return at === "gap" ? { error: GAP } : at <= ref.toMillis() ? { notFuture: true } : { at };
};
/** The next occurrence of a clock time: today if still ahead, else tomorrow. */
const next = (ref: DateTime, h: number, mi: number): Expect => {
  const today = wall(ref, 0, h, mi);
  return "at" in today ? today : "error" in today ? today : wall(ref, 1, h, mi);
};
const after = (seconds: number) => (ref: DateTime): Expect => (seconds > 0 ? { at: ref.toMillis() + seconds * 1000 } : { notFuture: true });
/** The first day from today on (up to 7 days) on which the weekday at that time is still ahead. */
const weekdayNext = (ref: DateTime, wd: number, h: number, mi: number): Expect => {
  for (let d = (wd - ref.weekday + 7) % 7; d <= 14; d += 7) {
    const e = wall(ref, d, h, mi);
    if (!("notFuture" in e)) return e;
  }
  return { notFuture: true };
};
const nextWeek = (ref: DateTime, wd: number) => ref.startOf("week").plus({ weeks: 1, days: wd - 1 }).diff(ref.startOf("day"), "days").days;
const iso = (y: number, mo: number, d: number, h: number, mi: number) => (ref: DateTime): Expect => {
  const at = localInstant(ref.zoneName ?? "UTC", y, mo, d, h, mi);
  return at === "gap" ? { error: GAP } : { at };
};

export const PHRASES: Phrase[] = [
  { text: "in 5 minutes", rule: "duration: now + the seconds", expect: after(300) },
  { text: "in 90 seconds", rule: "duration", expect: after(90) },
  { text: "in 2 hours and 15 minutes", rule: "duration", expect: after(8100) },
  { text: "in 1 minute", rule: "duration (singular)", expect: after(60) },
  { text: "in 5 minute", rule: "duration (unit number ignored)", expect: after(300) },
  { text: "IN 5 MINUTES", rule: "case-insensitive", expect: after(300) },
  { text: "in 5 MINUTES", rule: "case-insensitive units", expect: after(300) },
  { text: "  in   5   minutes  ", rule: "extra spaces", expect: after(300) },
  { text: "In 2 Hours and 15 Minutes", rule: "mixed case", expect: after(8100) },
  { text: "in 1h", rule: "compact duration", expect: after(3600) },
  { text: "in half an hour", rule: "duration in words", expect: after(1800) },
  { text: "in 0 minutes", rule: "zero is not in the future", expect: after(0) },
  { text: "in -5 minutes", rule: "negative is not in the future (or unparsable)", expect: () => ({ notFuture: true }) },
  { text: "yesterday", rule: "a past day is not in the future", expect: () => ({ notFuture: true }) },
  { text: "tomorrow at 9am", rule: "next calendar day at that wall time", expect: (r) => wall(r, 1, 9, 0) },
  { text: "tomorrow at 9:30", rule: "next calendar day", expect: (r) => wall(r, 1, 9, 30) },
  { text: "tomorrow at noon", rule: "next calendar day at 12:00", expect: (r) => wall(r, 1, 12, 0) },
  { text: "today at 23:59", rule: "today at that wall time", expect: (r) => wall(r, 0, 23, 59) },
  { text: "today at 02:30", rule: "a time in a spring-forward gap is refused", expect: (r) => wall(r, 0, 2, 30) },
  { text: "tomorrow at 02:30", rule: "gap", expect: (r) => wall(r, 1, 2, 30) },
  { text: "today at 01:30", rule: "a repeated time takes the first occurrence", expect: (r) => wall(r, 0, 1, 30) },
  { text: "tomorrow 9", rule: "text that is not understood is refused", expect: () => ({ error: UNPARSABLE }) },
  { text: "5pm", rule: "a clock time: the next occurrence", expect: (r) => next(r, 17, 0) },
  { text: "5 pm", rule: "next occurrence", expect: (r) => next(r, 17, 0) },
  { text: "at 5pm", rule: "next occurrence", expect: (r) => next(r, 17, 0) },
  { text: "17:00", rule: "next occurrence", expect: (r) => next(r, 17, 0) },
  { text: "5:30 PM", rule: "next occurrence", expect: (r) => next(r, 17, 30) },
  { text: "noon", rule: "next 12:00", expect: (r) => next(r, 12, 0) },
  { text: "midnight", rule: "next 00:00", expect: (r) => next(r, 0, 0) },
  { text: "tonight", rule: "a bare time of day (22:00): the next occurrence", expect: (r) => next(r, 22, 0) },
  { text: "this evening", rule: "next 20:00", expect: (r) => next(r, 20, 0) },
  { text: "tomorrow", rule: "a day word alone: the same wall time on the next day", expect: (r) => ({ at: r.plus({ days: 1 }).toMillis() }) },
  { text: "friday 14:00", rule: "the next occurrence of that weekday and time: today when still ahead", expect: (r) => weekdayNext(r, 5, 14, 0) },
  { text: "friday", rule: "weekday alone: 12:00, the next occurrence", expect: (r) => weekdayNext(r, 5, 12, 0) },
  { text: "next friday", rule: "the weekday of the next Monday-to-Sunday week, at 12:00", expect: (r) => wall(r, nextWeek(r, 5), 12, 0) },
  { text: "next monday", rule: "the weekday of the next Monday-to-Sunday week, at 12:00", expect: (r) => wall(r, nextWeek(r, 1), 12, 0) },
  { text: "next friday at 3pm", rule: "next week's weekday at that time", expect: (r) => wall(r, nextWeek(r, 5), 15, 0) },
  { text: "half past 3", rule: "not supported: refused", expect: () => ({ error: UNPARSABLE }) },
  { text: "banana", rule: "refused", expect: () => ({ error: UNPARSABLE }) },
  { text: "", rule: "refused", expect: () => ({ error: UNPARSABLE }) },
  { text: "2030-06-15T10:00:00", rule: "no offset: wall time in the alarm zone", expect: iso(2030, 6, 15, 10, 0) },
  { text: "2030-06-15 10:00", rule: "wall time in the alarm zone", expect: iso(2030, 6, 15, 10, 0) },
  { text: "2030-06-15T10:00:00+02:00", rule: "an explicit offset is exact", expect: () => ({ at: Date.UTC(2030, 5, 15, 8, 0) }) },
  { text: "2030-06-15T10:00:00Z", rule: "Z is UTC", expect: () => ({ at: Date.UTC(2030, 5, 15, 10, 0) }) },
  { text: "2030-06-15", rule: "a date alone: 12:00 in the alarm zone", expect: iso(2030, 6, 15, 12, 0) },
  { text: "2030-11-03T01:30:00", rule: "a repeated time: the first occurrence", expect: iso(2030, 11, 3, 1, 30) },
  { text: "2030-04-07T01:45:00", rule: "a repeated time (a 30-minute shift): the first occurrence", expect: iso(2030, 4, 7, 1, 45) },
  { text: "2030-03-10T02:30:00", rule: "a gap is refused", expect: iso(2030, 3, 10, 2, 30) },
  { text: "2030-10-06T02:15:00", rule: "a gap of 30 minutes is refused", expect: iso(2030, 10, 6, 2, 15) },
];

export interface Summary { cells: number; passed: number; byKind: Record<string, number>; failures: string[]; zone: string }

export function runMatrix(zones: string[] = ZONES): Summary {
  const s: Summary = { cells: 0, passed: 0, byKind: { instant: 0, gap: 0, unparsable: 0, notFuture: 0 }, failures: [], zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  for (const zone of zones) {
    for (const r of REFS) {
      const ref = DateTime.fromISO(r.local(zone), { zone });
      const now = ref.toUTC();
      for (const p of PHRASES) {
        s.cells++;
        const exp = p.expect(ref);
        let got: DateTime | Error;
        try { got = parseAlarmTime(p.text, zone, now); } catch (e) { got = e as Error; }
        const label = `${zone} | ${r.name} (${ref.toISO()}) | ${JSON.stringify(p.text)}`;
        let ok: boolean;
        if ("at" in exp) { ok = got instanceof DateTime && got.toMillis() === exp.at; if (ok) s.byKind.instant++; }
        else if ("notFuture" in exp) { ok = got instanceof Error || got.toMillis() <= now.toMillis(); if (ok) s.byKind.notFuture++; }
        else { ok = got instanceof Error && exp.error.test(got.message); if (ok) s.byKind[exp.error === GAP ? "gap" : "unparsable"]++; }
        if (ok) s.passed++;
        else s.failures.push(`${label}: expected ${"at" in exp ? new Date(exp.at).toISOString() : "error" in exp ? `error ${exp.error}` : "not in the future"}, got ${got instanceof Error ? `error "${got.message}"` : got.toUTC().toISO()}`);
      }
    }
  }
  return s;
}

if (import.meta.main) process.stdout.write(JSON.stringify(runMatrix()));
