// Cross-process lock for the state file.
//
// The lock is a file created with O_EXCL ("wx"). It holds the owner pid, a
// random token and the creation time. A lock is stale when its owner process no
// longer exists, or when the difference between its time and the clock is
// larger than the lease in either direction (so a clock step back cannot make a
// lock immortal). A waiter gives up after the wait limit with a clear error.
//
// Every removal of the lock (a stale break or an owner release) happens while
// the remover holds a second file, the guard (`<lock>.guard`, also "wx"). The
// remover judges the lock again under the guard, so two waiters can never both
// break one stale lock, and a waiter can never remove a lock that a new owner
// created after the first judgement. The guard is held for a few file
// operations; a guard older than the lease is left by a crashed process and is
// removed.
//
// Guarantee: while every holder finishes inside the lease, only one process at
// a time holds the lock. A holder that pauses longer than the lease can lose the
// lock to a waiter; it then sees the loss before its save and saves nothing.
//
// Settings (milliseconds, from the environment; a blank, non-numeric, zero or
// negative value gives the default, and a value out of range is clamped):
//   TIME_MCP_LOCK_TIMEOUT_MS  how long a caller waits for the lock (default 5000, 1 to 60000)
//   TIME_MCP_LOCK_STALE_MS    the lease (default 30000, 1000 to 3600000)
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const SETTINGS = {
  TIME_MCP_LOCK_TIMEOUT_MS: { def: 5000, min: 1, max: 60_000 },
  TIME_MCP_LOCK_STALE_MS: { def: 30_000, min: 1000, max: 3_600_000 },
} as const;
const POLL_MIN_MS = 5;
const POLL_MAX_MS = 25;
const UNLINK_RETRIES = 10;
const UNLINK_BACKOFF_MS = 10;
// A create that fails with a permission error while no lock exists is retried for this long.
const PERMISSION_GRACE_MS = 250;

function setting(name: keyof typeof SETTINGS): number {
  const { def, min, max } = SETTINGS[name];
  const raw = process.env[name]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    process.stderr.write(`time-mcp: ${name}='${raw}' is not a positive number of milliseconds; using ${def}\n`);
    return def;
  }
  return Math.min(max, Math.max(min, n));
}

export function lockSettings(): { timeoutMs: number; staleMs: number } {
  return { timeoutMs: setting("TIME_MCP_LOCK_TIMEOUT_MS"), staleMs: setting("TIME_MCP_LOCK_STALE_MS") };
}

interface LockInfo { pid: number; token: string; at: number }

// A lock file whose content cannot be read yet (its owner is still writing it,
// or it holds garbage) has an unknown pid (0). Only its age can make it stale.
function readInfo(path: string): LockInfo | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<LockInfo>;
    if (typeof v.pid === "number" && typeof v.token === "string" && typeof v.at === "number") return v as LockInfo;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  try {
    return { pid: 0, token: "", at: statSync(path).mtimeMs };
  } catch {
    return null; // removed meanwhile
  }
}

function isStale(held: LockInfo, staleMs: number): boolean {
  if (Math.abs(Date.now() - held.at) > staleMs) return true;
  return held.pid > 0 && !processAlive(held.pid);
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

const BUSY_CODES = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

/** True when created; false when busy. Throws on any other error. */
function tryCreate(path: string, content: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (err) {
    // EEXIST: another process holds the file. On Windows a file that its owner
    // is removing gives EPERM, EACCES or EBUSY for a short time: wait too.
    if (BUSY_CODES.has((err as NodeJS.ErrnoException).code ?? "")) return false;
    throw new Error(`Cannot create the lock file ${path} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); nothing was changed`, { cause: err });
  }
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  return true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(POLL_MIN_MS + Math.random() * (POLL_MAX_MS - POLL_MIN_MS));

/** Remove a file. Transient Windows errors are retried a bounded number of times. */
async function removeFile(path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      unlinkSync(path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (code === "ENOENT") return;
      if (attempt < UNLINK_RETRIES - 1 && (code === "EPERM" || code === "EBUSY" || code === "EACCES")) {
        await sleep(UNLINK_BACKOFF_MS * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

/** Run fn while holding the guard of `lockPath`. Returns undefined when the guard was not free in time. */
async function underGuard<T>(lockPath: string, staleMs: number, deadline: number, fn: () => T | Promise<T>): Promise<{ v: T } | undefined> {
  const guard = `${lockPath}.guard`;
  for (;;) {
    if (tryCreate(guard, String(process.pid))) break;
    const info = readInfo(guard);
    if (info && Math.abs(Date.now() - info.at) > staleMs) {
      // Left by a process that crashed while it held the guard.
      try {
        unlinkSync(guard);
        continue;
      } catch {
        // Not removable now (or removed by another waiter): wait, within the deadline.
      }
    }
    if (Date.now() >= deadline) return undefined;
    await pause();
  }
  try {
    return { v: await fn() };
  } finally {
    await removeFile(guard);
  }
}

/** A function that tells whether this process still holds the lock. */
export type StillHeld = () => boolean;

/** Run fn while this process holds the lock file at `path`. */
export async function withFileLock<T>(path: string, fn: (stillHeld: StillHeld) => Promise<T>): Promise<T> {
  const { timeoutMs, staleMs } = lockSettings();
  const mine: LockInfo = { pid: process.pid, token: randomBytes(12).toString("hex"), at: Date.now() };
  const deadline = Date.now() + timeoutMs;
  let permissionSince = 0;
  for (;;) {
    mine.at = Date.now();
    if (tryCreate(path, JSON.stringify(mine))) break;
    const held = readInfo(path);
    if (!held && !existsSync(path)) {
      // The create failed, but no lock exists: a folder without write permission
      // fails the same way every time, a lock under removal clears at once.
      permissionSince ||= Date.now();
      if (Date.now() - permissionSince > PERMISSION_GRACE_MS) {
        throw new Error(`Cannot create the lock file ${path} in ${dirname(path)} (permission denied); nothing was changed`);
      }
    } else {
      permissionSince = 0;
    }
    if (held && isStale(held, staleMs)) {
      // Judge again under the guard: only the lock that is still stale is removed.
      const broke = await underGuard(path, staleMs, deadline, async () => {
        const now = readInfo(path);
        if (now && isStale(now, staleMs)) await removeFile(path);
      });
      if (broke) continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `The state file is locked by process ${held?.pid || "unknown"} (lock file ${path}); gave up after ${timeoutMs} ms. Nothing was changed.`,
      );
    }
    await pause();
  }
  const stillHeld: StillHeld = () => readInfo(path)?.token === mine.token;
  try {
    return await fn(stillHeld);
  } finally {
    // Release under the guard, so no waiter breaks the lock between the check and the removal.
    const released = await underGuard(path, staleMs, Date.now() + timeoutMs, async () => {
      if (stillHeld()) await removeFile(path);
    });
    if (!released) process.stderr.write(`time-mcp: could not release the lock file ${path}; it becomes stale after ${staleMs} ms\n`);
  }
}
