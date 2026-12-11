#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { markOf, mirrorPath, readHead, readText, refuseNewerFormat, setting, stateDir, type Doc } from "./store.js";

const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

// The ECMAScript date time string format with a zone: every engine reads it the same way.
const ZONED_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** True when a notification time is in the form the hook writes and is not after `now` (a later one came from a clock set ahead). */
function announcedBy(notifiedAt: unknown, now: number): boolean {
  if (!notifiedAt) return false;
  const at = typeof notifiedAt === "string" && ZONED_ISO.test(notifiedAt) ? Date.parse(notifiedAt) : NaN;
  return at <= now; // an unusual form is not "announced" here: the full step decides
}

/** True when a record of `map` is due: not cancelled or notified, and its time passed (however long ago). */
function anyDue(map: unknown, field: string, now: number): boolean {
  if (!isObject(map)) return false;
  for (const rec of Object.values(map)) {
    if (!isObject(rec) || rec.cancelled_at || announcedBy(rec.notified_at, now)) continue;
    const v = rec[field];
    // Only the form that the tools write (a date, a time and an explicit zone) is read
    // here: Date.parse and luxon read a date alone or a time without a zone differently.
    const at = typeof v === "string" && ZONED_ISO.test(v) ? Date.parse(v) : NaN;
    if (Number.isNaN(at)) return true; // an unusual form: the full step decides
    if (at <= now) return true;
  }
  return false;
}

/**
 * A cheap look without luxon or zod. True when a timer or alarm may be due, or
 * when a file does not parse (the full step then decides). A false answer is
 * exact for records that the full step accepts.
 */
export function mayBeDue(now: number): boolean {
  const dir = stateDir();
  const docs: unknown[] = [];
  const head = readHead(dir);
  if (head) docs.push(head.doc);
  const raw = readText(mirrorPath(dir));
  if (raw !== null && !(head && raw === head.text)) { // a copy that equals the revision adds nothing
    let mirror: unknown;
    try { mirror = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); } catch { return true; }
    refuseNewerFormat(dir, mirror); // throws: the hook prints nothing and exits 0
    // A copy with the mark repeats a revision; without the mark (or without revisions) it adds records.
    if (!head || !markOf(mirror)) docs.push(mirror);
  }
  return docs.some((d) => !isObject(d) || anyDue(d.timers, "expires_at", now) || anyDue(d.alarms, "fires_at", now));
}
async function readStdin(): Promise<void> {
  return new Promise((resolve) => {
    process.stdin.on("data", () => {});
    process.stdin.on("end", () => resolve());
    process.stdin.on("error", () => resolve());
    // If nothing is piped in, resolve quickly.
    setTimeout(() => resolve(), 50);
  });
}

async function main(): Promise<number> {
  try { await readStdin(); } catch { /* ignore */ }
  // With nothing due, the hook reads the newest revision, writes nothing and
  // loads no large package. On any error, or when other writers win until
  // TIME_MCP_HOOK_TIMEOUT_MS, it prints nothing: nothing was marked, so the
  // records stay due and the next prompt shows them.
  let lines: string[];
  let header: string;
  try {
    if (!mayBeDue(Date.now())) return 0;
    const step = await import("./notify-step.js");
    lines = await step.notifyDue(setting("TIME_MCP_HOOK_TIMEOUT_MS"));
    header = step.DATA_HEADER;
  } catch {
    return 0;
  }
  if (lines.length === 0) return 0;

  const payload = {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: [header, ...lines].join("\n"),
    },
  };
  // Wait until the payload is flushed: process.exit could cut a large write to a pipe.
  await new Promise<void>((done) => process.stdout.write(JSON.stringify(payload) + "\n", () => done()));
  return 0;
}

/** True when `argv1` names this module, also through a symlink or another spelling of the path. */
export function isEntryPoint(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

// Only run as CLI entry point, not when imported by tests or other modules.
if (isEntryPoint(process.argv[1], import.meta.url)) {
  main().then((code) => process.exit(code)).catch(() => process.exit(0));
}
