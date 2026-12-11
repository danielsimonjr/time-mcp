// Child process for the time zone matrix test (not a test file itself).
// Usage: bun tests/fixtures/tz-cases.ts   (the parent sets TZ)
// Prints one JSON object: the zone this process runs in and the result of each case.
import { DateTime } from "luxon";
import { parseAlarmTime } from "../../src/parsers.ts";

export const NOW = "2026-12-11T03:18:40.000Z";
export const NOW_BEFORE_DST = "2027-03-13T12:00:00.000Z"; // the day before the US spring-forward change

/** [when, timezone, now, expected fires_at or "error"] */
export const CASES: Array<[string, string | undefined, string, string]> = [
  ["in 2 hours", undefined, NOW, "2026-12-11T05:18:40.000Z"],
  ["in 2 hours", "Asia/Tokyo", NOW, "2026-12-11T05:18:40.000Z"],
  ["in 2h", "America/Chicago", NOW, "2026-12-11T05:18:40.000Z"],
  ["2030-12-31T23:59:00z", undefined, NOW, "2030-12-31T23:59:00.000Z"],
  ["2030-12-31T23:59:00Z", "Asia/Tokyo", NOW, "2030-12-31T23:59:00.000Z"],
  ["meet me at 5pm tomorrow please bring snacks", undefined, NOW, "2026-12-12T17:00:00.000Z"],
  ["meet me at 5pm tomorrow please bring snacks", "America/Chicago", NOW, "2026-12-11T23:00:00.000Z"],
  ["5pm tomorrow", "Asia/Tokyo", NOW, "2026-12-12T08:00:00.000Z"],
  ["5pm tomorrow", "Asia/Kolkata", NOW, "2026-12-12T11:30:00.000Z"],
  ["5pm tomorrow", "America/New_York", NOW_BEFORE_DST, "2027-03-14T21:00:00.000Z"],
  ["tomorrow at 09:00", "Asia/Tokyo", NOW, "2026-12-12T00:00:00.000Z"],
  ["in 2 hours", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-07T17:00:00.000Z"],
  ["in 1 hour 30 minutes", "Pacific/Chatham", "2026-03-07T15:00:00.000Z", "2026-03-07T16:30:00.000Z"],
  ["in 3 days", "America/New_York", NOW_BEFORE_DST, "2027-03-16T12:00:00.000Z"],
  ["2 hours from now", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-07T17:00:00.000Z"],
  ["in an hour", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-07T16:00:00.000Z"],
  ["in two hours", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-07T17:00:00.000Z"],
  ["in half an hour", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-07T15:30:00.000Z"],
  ["in 1.5 hours", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-07T16:30:00.000Z"],
  ["in 2 weeks", "Australia/Lord_Howe", "2026-03-07T15:00:00.000Z", "2026-03-21T15:00:00.000Z"],
];

export function runCases(): string[] {
  return CASES.map(([when, tz, now]) => {
    try {
      return parseAlarmTime(when, tz, DateTime.fromISO(now, { zone: "utc" })).toUTC().toISO() ?? "null";
    } catch (err) {
      return `error: ${(err as Error).message}`;
    }
  });
}

if (import.meta.main) {
  process.stdout.write(JSON.stringify({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, results: runCases() }));
}
