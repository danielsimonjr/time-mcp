import { DateTime, IANAZone } from "luxon";
import { printable } from "./text.js";

const HHMM_RE = /^(\d{1,2}):(\d{2})$/;

/**
 * The one zone validator of every tool. Only IANA names are valid (fixed-offset
 * names such as 'UTC+5' are not). A missing or blank name means the tool's
 * default zone. An invalid name throws "Unknown IANA timezone: '<name>'".
 */
export function resolveZone(name: string | null | undefined, fallback: () => string): string {
  if (name == null || name.trim() === "") return fallback();
  if (!IANAZone.isValidZone(name)) throw new Error(`Unknown IANA timezone: '${printable(name)}'`);
  return name;
}

export function systemZone(): string {
  const z = DateTime.local().zoneName;
  return z && IANAZone.isValidZone(z) ? z : "UTC";
}

export interface WallClock { year: number; month: number; day: number; hour: number; minute: number; second?: number }

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A wall-clock time in an IANA zone, with one rule for every tool:
 * - an hour above 23, a minute above 59 or a second above 59 is refused;
 * - a date that does not exist (such as 2030-02-30) is refused;
 * - a time inside a DST spring-forward gap is refused, with a message that names the gap;
 * - a time that occurs twice (DST fall-back) takes the earlier offset, which is the first occurrence.
 */
export function wallClock(zone: string, w: WallClock): DateTime {
  const second = w.second ?? 0;
  const hhmm = `${pad(w.hour)}:${pad(w.minute)}`;
  const date = `${w.year}-${pad(w.month)}-${pad(w.day)}`;
  if (w.hour > 23 || w.minute > 59 || second > 59) {
    throw new Error(`Invalid clock time '${hhmm}${w.second === undefined ? "" : `:${pad(second)}`}'; expected 00:00 to 23:59`);
  }
  const dt = DateTime.fromObject({ ...w, second, millisecond: 0 }, { zone });
  if (!dt.isValid || dt.day !== w.day || dt.month !== w.month) {
    throw new Error(`Date '${date}' does not exist`);
  }
  if (dt.hour !== w.hour || dt.minute !== w.minute) {
    throw new Error(`Time '${hhmm}' does not exist in ${zone} on ${date} (DST spring-forward gap)`);
  }
  // Fall-back: the same wall clock one hour earlier in UTC is the first occurrence.
  const earlier = dt.minus({ hours: 1 });
  if (earlier.hour === w.hour && earlier.minute === w.minute && earlier.day === w.day) return earlier;
  return dt;
}

function snapshot(dt: DateTime): { timezone: string; datetime: string; time: string; is_dst: boolean } {
  return {
    timezone: dt.zoneName ?? "UTC",
    datetime: dt.toISO({ suppressMilliseconds: true, includeOffset: true }) ?? "",
    time: dt.toFormat("HH:mm:ss"),
    is_dst: dt.isInDST,
  };
}

const errorJson = (err: unknown) => JSON.stringify({ status: "error", error: (err as Error).message });

export function getCurrentTime(tzName: string | null | undefined): string {
  let zone: string;
  try {
    zone = resolveZone(tzName, systemZone);
  } catch (err) {
    return errorJson(err);
  }
  const dt = DateTime.now().setZone(zone);
  return JSON.stringify({ status: "ok", ...snapshot(dt) });
}

export function convertTime(sourceTz: string, time: string, targetTz: string): string {
  let source: string;
  let target: string;
  try {
    // Both zones are required by the schema; a blank one is still refused here.
    source = resolveZone(sourceTz, () => { throw new Error(`Unknown IANA timezone: '${printable(sourceTz)}'`); });
    target = resolveZone(targetTz, () => { throw new Error(`Unknown IANA timezone: '${printable(targetTz)}'`); });
  } catch (err) {
    return errorJson(err);
  }
  const malformed = () => JSON.stringify({ status: "error", error: `Malformed time '${printable(time)}'; expected 24-hour HH:MM (e.g., '14:30')` });
  const m = HHMM_RE.exec(time);
  if (!m) return malformed();
  const hour = +m[1];
  const minute = +m[2];
  if (hour > 23 || minute > 59) return malformed();
  const today = DateTime.now().setZone(source);
  let sourceDt: DateTime;
  try {
    sourceDt = wallClock(source, { year: today.year, month: today.month, day: today.day, hour, minute });
  } catch (err) {
    return errorJson(err);
  }
  const targetDt = sourceDt.setZone(target);
  const offsetHours = (targetDt.offset - sourceDt.offset) / 60;
  return JSON.stringify({
    status: "ok",
    source: snapshot(sourceDt),
    target: snapshot(targetDt),
    offset_hours: offsetHours,
  });
}
