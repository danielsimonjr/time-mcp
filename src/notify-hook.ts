#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DateTime } from "luxon";
import { loadState, withState } from "./state.js";
import { printable } from "./text.js";
import type { State } from "./state.js";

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

export function collectNotifications(state: State, now: DateTime): { lines: string[]; state: State } {
  const lines: string[] = [];
  const nowIso = now.toISO() ?? "";

  for (const [timerId, record] of Object.entries(state.timers)) {
    if (record.cancelled_at || record.notified_at) continue;
    const expiresAt = DateTime.fromISO(record.expires_at);
    if (!expiresAt.isValid || now < expiresAt) continue; // loadState never gives an invalid one
    const ago = formatSeconds(Math.floor(now.diff(expiresAt, "seconds").seconds));
    lines.push(`\u{1F514} Timer${labelPart(record.label)} (${printable(timerId)}) expired ${ago} ago`);
    record.notified_at = nowIso;
  }

  for (const [alarmId, record] of Object.entries(state.alarms)) {
    if (record.cancelled_at || record.notified_at) continue;
    const firesAt = DateTime.fromISO(record.fires_at);
    if (!firesAt.isValid || now < firesAt) continue;
    const ago = formatSeconds(Math.floor(now.diff(firesAt, "seconds").seconds));
    lines.push(`\u{1F514} Alarm${labelPart(record.label)} (${printable(alarmId)}) fired ${ago} ago`);
    record.notified_at = nowIso;
  }

  return { lines, state };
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

  // The same lock as the server: a notification is marked and saved in one step.
  // On any error (lock timeout, read or save failure) the hook prints nothing and
  // the next prompt tries again.
  let lines: string[];
  try {
    // A read-only look first: with nothing due, the hook takes no lock and writes nothing.
    if (collectNotifications(await loadState(), DateTime.utc()).lines.length === 0) return 0;
    lines = await withState(
      (s) => collectNotifications(s, DateTime.utc()).lines,
      { saveIf: (found) => found.length > 0 },
    );
  } catch {
    return 0;
  }
  if (lines.length === 0) return 0;

  const payload = {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: lines.join("\n"),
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
