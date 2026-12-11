// Cross-process lock for the state file.
//
// The lock is a file created with O_EXCL ("wx"). It holds the owner pid, a
// random token and the creation time. A waiter takes over a lock when its owner
// process no longer exists, or when the lock is older than the lease. A waiter
// gives up after the wait limit with a clear error. Only the owner of the token
// removes the lock.
//
// Settings (milliseconds, from the environment):
//   TIME_MCP_LOCK_TIMEOUT_MS  how long a caller waits for the lock (default 5000)
//   TIME_MCP_LOCK_STALE_MS    the lease: an older lock is stale (default 30000)
import { randomBytes } from "node:crypto";
import { closeSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";

const DEFAULTS = { TIME_MCP_LOCK_TIMEOUT_MS: 5000, TIME_MCP_LOCK_STALE_MS: 30000 } as const;
const POLL_MIN_MS = 5;
const POLL_MAX_MS = 25;

function setting(name: keyof typeof DEFAULTS): number {
  const raw = process.env[name]?.trim();
  if (!raw) return DEFAULTS[name];
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number of milliseconds, got '${raw}'`);
  return n;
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
  if (Date.now() - held.at > staleMs) return true;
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

function tryCreate(path: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (err) {
    // EEXIST: another process holds the lock. On Windows a lock file that its
    // owner is removing gives EPERM, EACCES or EBUSY for a short time: wait too.
    if (BUSY_CODES.has((err as NodeJS.ErrnoException).code ?? "")) return false;
    throw err;
  }
  try {
    writeSync(fd, JSON.stringify(info));
  } finally {
    closeSync(fd);
  }
  return true;
}

/** Remove a stale lock, but only the one that was judged stale. */
function removeStale(path: string, judged: LockInfo): void {
  const aside = `${path}.stale-${randomBytes(6).toString("hex")}`;
  try {
    renameSync(path, aside);
  } catch {
    return; // another waiter moved it first
  }
  const moved = readInfo(aside);
  if (moved && moved.token !== judged.token) {
    // A new owner replaced the lock between the check and the move: put it back.
    try { linkSync(aside, path); } catch { /* a newer lock exists; it wins */ }
  }
  try { unlinkSync(aside); } catch { /* already gone */ }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run fn while this process holds the lock file at `path`. */
export async function withFileLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const timeoutMs = setting("TIME_MCP_LOCK_TIMEOUT_MS");
  const staleMs = setting("TIME_MCP_LOCK_STALE_MS");
  const mine: LockInfo = { pid: process.pid, token: randomBytes(12).toString("hex"), at: Date.now() };
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    mine.at = Date.now();
    if (tryCreate(path, mine)) break;
    const held = readInfo(path);
    if (held && isStale(held, staleMs)) {
      removeStale(path, held);
    } else if (Date.now() >= deadline) {
      throw new Error(
        `The state file is locked by process ${held?.pid || "unknown"} (lock file ${path}); gave up after ${timeoutMs} ms. Nothing was changed.`,
      );
    }
    await sleep(POLL_MIN_MS + Math.random() * (POLL_MAX_MS - POLL_MIN_MS));
  }
  try {
    return await fn();
  } finally {
    if (readInfo(path)?.token === mine.token) {
      try { unlinkSync(path); } catch { /* already gone */ }
    }
  }
}
