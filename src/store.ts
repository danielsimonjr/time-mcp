// Revision store for the state file. This module imports no large package: the
// notify hook loads it on every prompt.
//
// Each change makes a new revision file `state.r<N>.json`. A writer reads the
// highest revision N, writes the new content to its own temporary file, and
// links that file to the name of revision N+1. A link fails when the name
// exists, so the file system lets one writer take each number, and the content
// is complete when the name appears. The link is the commit: there is no lock
// to hold and nothing to take over after a crash.
//
// Old revisions are removed, so a writer that paused for a long time can link a
// freed number below the highest revision. The commit test finds this case:
// revision R is committed when no revision above R exists, or when revision R+1
// names R as its parent. Removal walks up from the lowest revision, and stops at
// the first revision whose writer has not finished (its temporary file still
// exists and its process runs), so the evidence for an unfinished writer stays.
//
// `state.json` is a copy of the highest revision for older versions and people.
// A `state.json` without the revision mark was written by another program.
import { randomBytes } from "node:crypto";
import {
  closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, statSync, unlinkSync, writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Settings (milliseconds, from the environment; a blank, non-numeric, zero or
// negative value gives the default, and a value out of range is clamped):
//   TIME_MCP_LOCK_TIMEOUT_MS  how long a change tries again when other writers win (default 5000, 1 to 60000)
//   TIME_MCP_HOOK_TIMEOUT_MS  the same bound for the notify hook (default 1000, 1 to 60000)
// TIME_MCP_LOCK_STALE_MS is no longer read: no lease exists.
const SETTINGS = {
  TIME_MCP_LOCK_TIMEOUT_MS: { def: 5000, min: 1, max: 60_000 },
  TIME_MCP_HOOK_TIMEOUT_MS: { def: 1000, min: 1, max: 60_000 },
} as const;

export function setting(name: keyof typeof SETTINGS): number {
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

/** Revisions kept below the highest one. */
const KEEP = 4;
/** Rename and read retries for transient Windows errors: total wait about 1.3 s. */
const RETRY_DELAYS_MS = [2, 5, 10, 20, 40, 80, 150, 300, 700];
const TRANSIENT = new Set(["EBUSY", "EPERM", "EACCES"]);
const REV_RE = /^state\.r(\d{1,15})\.json$/;
const TMP_RE = /^state\.t(\d+)-([0-9a-f]{24})\.json$/;

/** The mark that every revision carries under the key `revision`. */
export interface Mark { n: number; id: string; parent: string; pid: number }
export type Doc = Record<string, unknown>;
/** The highest complete revision; `top` is the highest number in use (above `n` only when newer files do not parse). */
export interface Head { n: number; id: string; doc: Doc; top: number }

/** The state folder. A blank TIME_MCP_STATE_DIR counts as absent. */
export function stateDir(): string {
  const fromEnv = process.env.TIME_MCP_STATE_DIR?.trim();
  return fromEnv ? fromEnv : join(homedir(), ".time-mcp");
}
export const mirrorPath = (dir: string) => join(dir, "state.json");
const revPath = (dir: string, n: number) => join(dir, `state.r${n}.json`);
const tmpPath = (dir: string, pid: number, id: string) => join(dir, `state.t${pid}-${id}.json`);

const code = (err: unknown) => (err as NodeJS.ErrnoException).code ?? "";

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Test hook: TIME_MCP_TEST_PAUSE="<point>:<file>" stops at <point> until <file>.go exists. */
export function pausePoint(point: string): void {
  const spec = process.env.TIME_MCP_TEST_PAUSE;
  if (!spec || !spec.startsWith(`${point}:`)) return;
  const file = spec.slice(point.length + 1);
  const fd = openSync(`${file}.at`, "w");
  closeSync(fd);
  while (!existsSync(`${file}.go`)) sleepSync(5);
}

/** Revision numbers in the folder, lowest first. A missing folder gives none. */
export function listRevs(dir: string): number[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (code(err) === "ENOENT") return [];
    throw err;
  }
  const out: number[] = [];
  for (const name of names) {
    const m = REV_RE.exec(name);
    if (m) out.push(Number(m[1]));
  }
  return out.sort((a, b) => a - b);
}

/** File text, or null when it does not exist. Transient Windows errors are retried. */
export function readText(path: string): string | null {
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      if (code(err) === "ENOENT") return null;
      if (TRANSIENT.has(code(err)) && attempt < RETRY_DELAYS_MS.length) {
        sleepSync(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw new Error(`Cannot read the state file ${path} (${code(err) || (err as Error).message}); nothing was changed`, { cause: err });
    }
  }
}

const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** The revision mark of a parsed document, or null. */
export function markOf(doc: unknown): Mark | null {
  const m = isObject(doc) ? doc.revision : undefined;
  if (!isObject(m)) return null;
  const { n, id, parent, pid } = m;
  if (typeof n !== "number" || typeof id !== "string" || typeof parent !== "string" || typeof pid !== "number") return null;
  return { n, id, parent, pid };
}

function parseDoc(text: string): Doc | null {
  try {
    const v: unknown = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The highest complete revision, or null when none exists. A listed name that
 * is gone when read was removed as old: the list is read again. A revision that
 * does not parse is skipped (only the fallback writer, without links, makes one
 * while it writes).
 */
export function readHead(dir: string): Head | null {
  for (let pass = 0; ; pass++) {
    const revs = listRevs(dir);
    let gone = false;
    for (let i = revs.length - 1; i >= 0; i--) {
      const text = readText(revPath(dir, revs[i]));
      if (text === null) { gone = true; break; }
      const doc = parseDoc(text);
      const mark = markOf(doc);
      if (doc && mark && mark.n === revs[i]) return { n: mark.n, id: mark.id, doc, top: revs[revs.length - 1] };
    }
    if (!gone) return null;
    if (pass > 100) throw new Error(`The revisions in ${dir} change too fast to read; nothing was changed`);
  }
}

/** True when the process may run (EPERM: it runs as another user). */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return code(err) === "EPERM";
  }
}
function removeQuietly(path: string): void {
  try { unlinkSync(path); } catch { /* gone already, or busy: removal tries again later */ }
}

/** Write a new file that no other process can have open. */
function writeNew(path: string, text: string): void {
  const fd = openSync(path, "wx");
  try {
    writeSync(fd, text);
    // No fsync: it costs about 80 ms per file on Windows. After a power loss a revision can be empty;
    // readers skip it, and the next writer takes the number above it.
  } finally {
    closeSync(fd);
  }
}

// Link errors that mean "this file system has no hard links" (FAT, exFAT, some shares).
const NO_LINK = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EINVAL", "EISDIR", "EACCES"]);

function linksWork(tmp: string): boolean {
  const probe = `${tmp}.probe`;
  try {
    linkSync(tmp, probe);
  } catch {
    return false;
  }
  removeQuietly(probe);
  return true;
}

/** Make `name` hold the content of `tmp`. False when `name` exists or is busy. */
function claim(tmp: string, name: string, text: string): boolean {
  if (!process.env.TIME_MCP_TEST_NO_LINK) {
    try {
      linkSync(tmp, name);
      return true;
    } catch (err) {
      if (code(err) === "EEXIST") return false;
      if (!NO_LINK.has(code(err))) throw err;
      // On NTFS a name under removal also gives EPERM or EACCES. A link to a
      // fresh name tells whether links work here at all.
      if (linksWork(tmp)) return false; // the name is busy: read again and retry
    }
  }
  // Fallback without links: an exclusive create, then the content. Readers skip
  // the file until it parses.
  try {
    writeNew(name, text);
    return true;
  } catch (err) {
    if (code(err) === "EEXIST") return false;
    throw err;
  }
}

/**
 * The commit test for revision n with id `id`, after its name was taken.
 * True: no revision above n exists, or revision n+1 names this one as parent.
 */
function isCommitted(dir: string, n: number, id: string, deadline: number): boolean {
  for (;;) {
    if (!listRevs(dir).some((r) => r > n)) return true;
    const next = readText(revPath(dir, n + 1));
    if (next === null) return false; // removed: a revision this old was never the parent
    const mark = markOf(parseDoc(next));
    if (mark) return mark.parent === id;
    // Only the fallback writer leaves an unparsed file, while it writes.
    if (performance.now() > deadline) throw new Error(`Revision ${n + 1} in ${dir} stays unreadable; the result of this change is unknown`);
    sleepSync(5);
  }
}

/**
 * Try to commit `body` as the revision after `base` (null: the first one).
 * True when committed; false when another writer took the number first (read
 * again and apply the change again). After the commit test, nothing throws.
 * `deadline` is a performance.now() time: a step of the wall clock changes nothing.
 */
export function commit(dir: string, base: { n: number; id: string } | null, body: Doc, foreignText: string | null, deadline: number): boolean {
  mkdirSync(dir, { recursive: true });
  const n = (base?.n ?? 0) + 1;
  const mark: Mark = { n, id: randomBytes(12).toString("hex"), parent: base?.id ?? "", pid: process.pid };
  const text = JSON.stringify({ ...body, revision: mark }, null, 2);
  const tmp = tmpPath(dir, process.pid, mark.id);
  const name = revPath(dir, n);
  let mine = false;
  try {
    writeNew(tmp, text);
    pausePoint("temp");
    if (!claim(tmp, name, text)) return false;
    pausePoint("linked");
    mine = isCommitted(dir, n, mark.id, deadline);
    if (!mine) removeQuietly(name); // a freed number below the highest revision: no reader uses it
    return mine;
  } finally {
    if (mine) afterCommit(dir, n, foreignText);
    removeQuietly(tmp); // for a committed revision: the "writer finished" signal for removal
    if (mine) collect(dir);
  }
}
// The turn: a hint for fairness only. A writer that lost twice creates
// `state.turn` (exclusive create) with its pid; other writers wait while the
// turn belongs to a live process and is younger than `maxAgeMs`. The link
// alone decides which writer commits, so no race on this file (a removal and
// a create at the same time, a wrong age after a clock step) can lose a change:
// at worst a writer waits or retries.
const turnPath = (dir: string) => join(dir, "state.turn");

/** True when this process now holds the turn. */
export function takeTurn(dir: string): boolean {
  try {
    writeNew(turnPath(dir), String(process.pid));
    return true;
  } catch {
    return false;
  }
}

/** True when another live process holds a turn younger than maxAgeMs. A dead or old turn is removed. */
export function otherHasTurn(dir: string, maxAgeMs: number): boolean {
  let text: string | null;
  let mtime: number;
  try {
    text = readFileSync(turnPath(dir), "utf8");
    mtime = statSync(turnPath(dir)).mtimeMs;
  } catch {
    return false;
  }
  const pid = Number(text);
  if (pid === process.pid) return false;
  if (processAlive(pid) && Math.abs(Date.now() - mtime) < maxAgeMs) return true;
  removeQuietly(turnPath(dir));
  return false;
}

/** Give the turn back, if this process holds it. */
export function releaseTurn(dir: string): void {
  try {
    if (readFileSync(turnPath(dir), "utf8") === String(process.pid)) unlinkSync(turnPath(dir));
  } catch { /* gone already */ }
}

/** Rename with retries for a target that another process has open (Windows). */
function renameRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (!TRANSIENT.has(code(err)) || attempt >= RETRY_DELAYS_MS.length) throw err;
      sleepSync(RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * Copy the highest revision to state.json. A state.json without the mark that
 * differs from `foreignText` (the foreign file merged into this change) is a new
 * write by another program: it stays, and the next change merges it.
 */
function writeMirror(dir: string, n: number, foreignText: string | null): void {
  for (let pass = 0; pass < 5; pass++) {
    const current = readText(mirrorPath(dir));
    if (current !== null && current !== foreignText && !markOf(parseDoc(current))) {
      process.stderr.write(`time-mcp: ${mirrorPath(dir)} was changed by another program; the next change merges it\n`);
      return;
    }
    const text = readText(revPath(dir, n));
    if (text === null) return; // removed: a higher revision exists, and its writer writes the copy
    const tmp = join(dir, `state.m${process.pid}-${randomBytes(12).toString("hex")}.json`);
    try {
      writeNew(tmp, text);
      renameRetry(tmp, mirrorPath(dir));
    } finally {
      removeQuietly(tmp);
    }
    // A slower writer can copy an older revision last: copy the highest again.
    const top = listRevs(dir).at(-1) ?? n;
    if (top <= n) return;
    n = top;
  }
}

function afterCommit(dir: string, n: number, foreignText: string | null): void {
  try {
    pausePoint("committed");
    writeMirror(dir, n, foreignText);
  } catch (err) {
    process.stderr.write(`time-mcp: the change is saved, but the copy ${mirrorPath(dir)} was not updated (${(err as Error).message})\n`);
  }
}

const MTMP_RE = /^state\.m(\d+)-[0-9a-f]{24}\.json$/;

/**
 * Remove old revisions, lowest first, and stop at the first one whose writer
 * has not finished or that cannot be removed. Remove temporary files of
 * processes that no longer run.
 */
function collect(dir: string): void {
  try {
    const revs = listRevs(dir);
    const limit = (revs.at(-1) ?? 0) - KEEP;
    for (const r of revs) {
      if (r >= limit) break;
      const text = readText(revPath(dir, r));
      if (text === null) continue;
      const mark = markOf(parseDoc(text));
      if (mark && existsSync(tmpPath(dir, mark.pid, mark.id))) {
        if (processAlive(mark.pid)) break;
        unlinkSync(tmpPath(dir, mark.pid, mark.id));
      }
      unlinkSync(revPath(dir, r));
    }
    for (const name of readdirSync(dir)) {
      const pid = TMP_RE.exec(name)?.[1] ?? MTMP_RE.exec(name)?.[1];
      if (pid && !processAlive(Number(pid))) removeQuietly(join(dir, name));
    }
  } catch {
    // Busy or removed meanwhile: the next change tries again.
  }
}
