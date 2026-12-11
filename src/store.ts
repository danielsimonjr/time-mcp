// Revision store for the state file. This module imports no large package: the
// notify hook loads it on every prompt.
//
// Each change makes a new revision file `state.r<N>.json`. A writer reads the
// highest revision N, claims number N+1 with an exclusive create of
// `state.r<N+1>.claim`, writes and flushes a complete copy, and renames it to the
// revision name, so the content is complete when the name appears.
//
// Old revisions are removed, so a writer that paused for a long time can claim a
// freed number below the highest revision. The commit test finds this case:
// revision R is committed when nothing above R exists and no live claim waits
// above R, or when the next revision above R names R's random id as parent.
// Removal walks up from the lowest revision, and stops at
// the first revision whose writer has not finished (its temporary file still
// exists and its process runs), so the evidence for an unfinished writer stays.
//
// `state.json` is a copy of the highest revision for older versions and people.
// A `state.json` without the revision mark was written by another program.
import { randomBytes } from "node:crypto";
import {
  closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, unlinkSync, writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setting } from "./settings.js";
import { printable } from "./text.js";
import { testSwitch } from "./test-switch.js";

// The numeric settings (TIME_MCP_LOCK_TIMEOUT_MS, TIME_MCP_HOOK_TIMEOUT_MS, TIME_MCP_MAX_STATE_BYTES)
// are in settings.ts, with the one rule for all of them.
export { setting };

/** Revisions kept below the highest one. */
const KEEP = 4;
// No decision of the store reads the wall clock or a file time. Age is what THIS process has
// observed on its own monotonic clock: unchangedFor(key, text) is how long the same key has shown
// the same text since this process first saw it. A clock step changes nothing.
const seen = new Map<string, { text: string; since: number }>();

function unchangedFor(key: string, text: string): number {
  const now = performance.now();
  const s = seen.get(key);
  if (!s || s.text !== text) {
    if (seen.size > 1000) seen.clear(); // a bound on memory: forgetting only delays a judgement
    seen.set(key, { text, since: now });
    return 0;
  }
  return now - s.since;
}

// Removal stops at a revision whose writer has not finished. A reused process id would stop it
// for ever, so it stops no longer once STALL_LIMIT revisions lie above AND this process has seen
// the writer's temporary file for STALL_AGE_MS (twice the longest bound of a change).
const STALL_LIMIT = 64;
const STALL_AGE_MS = 120_000;

function stalled(dir: string, mark: Mark, r: number, top: number): boolean {
  return r < top - STALL_LIMIT && unchangedFor(tmpPath(dir, mark.pid, mark.id), "tmp") > STALL_AGE_MS;
}
/** Rename and read retries for transient Windows errors: total wait about 1.3 s. */
const RETRY_DELAYS_MS = [2, 5, 10, 20, 40, 80, 150, 300, 700];
const TRANSIENT = new Set(["EBUSY", "EPERM", "EACCES"]);
// No leading zero: one number has one name. At most 15 digits: an exact integer.
const REV_RE = /^state\.r([1-9]\d{0,14})\.json$/;
const CLAIM_RE = /^state\.r([1-9]\d{0,14})\.claim$/;
const TMP_RE = /^state\.t(\d+)-([0-9a-f]{24})\.json$/;

/** The mark that every revision carries under the key `revision`. */
export interface Mark { n: number; id: string; parent: string; pid: number }
export type Doc = Record<string, unknown>;
export interface Head { n: number; id: string; doc: Doc; text: string }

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

/**
 * Test hook: TIME_MCP_TEST_PAUSE="<point>:<file>" stops at <point> until <file>.go exists.
 * "<p1>+<p2>:<file>" stops at each listed point once, with the files <file>-<point>.at and .go.
 */
const pausedAt = new Set<string>();
export function pausePoint(point: string): void {
  const spec = testSwitch("TIME_MCP_TEST_PAUSE");
  if (!spec) return;
  const colon = spec.indexOf(":");
  const points = spec.slice(0, colon).split("+");
  if (!points.includes(point)) return;
  let file = spec.slice(colon + 1);
  if (points.length > 1) {
    if (pausedAt.has(point)) return;
    pausedAt.add(point);
    file = `${file}-${point}`;
  }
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
  return numbersOf(names, REV_RE);
}

function numbersOf(names: string[], re: RegExp): number[] {
  const out: number[] = [];
  for (const name of names) {
    const m = re.exec(name);
    if (m) out.push(Number(m[1]));
  }
  return out.sort((a, b) => a - b);
}

/** Thrown, before any byte is read, when a file is larger than TIME_MCP_MAX_STATE_BYTES. */
export class FileTooLargeError extends Error {}

/**
 * File text, or null when it does not exist. Transient Windows errors are
 * retried. A file larger than TIME_MCP_MAX_STATE_BYTES is refused before it is
 * read, so a hand-edited or hostile file costs no memory and nothing is changed.
 */
export function readText(path: string): string | null {
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = openSync(path, "r");
      try {
        const size = fstatSync(fd).size;
        const limit = setting("TIME_MCP_MAX_STATE_BYTES");
        if (size > limit) {
          throw new FileTooLargeError(`The state file ${path} is ${size} bytes, more than the limit of ${limit} bytes (TIME_MCP_MAX_STATE_BYTES); nothing was changed. Check the file, or raise the limit`);
        }
        return readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    } catch (err) {
      if (err instanceof FileTooLargeError) throw err;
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

function headOf(text: string, n: number, doc: Doc | null = parseDoc(text)): Head | null {
  const mark = markOf(doc);
  return doc && mark && mark.n === n ? { n, id: mark.id, doc, text } : null;
}

/** The revision format. A document with a `format` that this version does not know is refused, never overwritten. */
export const FORMAT = 1;

/**
 * Refuse a document of a newer or unknown format, wherever it comes from (a revision, or a
 * state.json of another program). The rule: no `format` means format 1; a number above FORMAT
 * refuses (also Infinity); a `format` that is present and not a number (a string, a boolean, null,
 * an array, an object) refuses too, because a version that writes such a value is not this one.
 * Every reader runs this on anything that parses as a JSON object BEFORE any judgment of damage,
 * so nothing is renamed, moved aside or written.
 */
export function refuseNewerFormat(dir: string, doc: unknown): void {
  if (!isObject(doc) || !Object.hasOwn(doc, "format")) return;
  const format = doc.format;
  if (typeof format === "number" && format <= FORMAT) return;
  const shown = typeof format === "number" ? String(format) : (JSON.stringify(format) ?? String(format));
  throw new Error(`The state in ${dir} has format ${printable(shown)}, newer than this version reads (${FORMAT}); update time-mcp. Nothing was changed`);
}

/**
 * The highest complete revision, or null when none exists. A listed name that
 * is gone when read was removed as old: the list is read again.
 *
 * A revision name appears only with its complete content (a rename of a
 * closed file), so a revision that does not parse is damage: a crash of the
 * computer before the data reached the disk, or a file that a person changed.
 * It can never become readable. Readers skip it. With `repair` (writers only),
 * each such revision above the newest one that parses is read once more after
 * a short wait and then renamed aside to `state.r<N>.json.damaged-<id>`, so
 * that the next change can take its number. Nothing is deleted.
 */
export function readHead(dir: string, repair = false): Head | null {
  for (let pass = 0; ; pass++) {
    const revs = listRevs(dir);
    let gone = false;
    const damaged: number[] = [];
    let head: Head | null = null;
    for (let i = revs.length - 1; i >= 0; i--) {
      const text = readText(revPath(dir, revs[i]));
      if (text === null) { gone = true; break; }
      const doc = parseDoc(text);
      refuseNewerFormat(dir, doc); // before any judgment of damage: a mark that this version cannot read is not damage
      head = headOf(text, revs[i], doc);
      if (head) break;
      damaged.push(revs[i]);
    }
    if (!gone) {
      if (!repair || damaged.length === 0 || setAside(dir, damaged)) return head;
    } else if (pass > 100) {
      throw new Error(`The revisions in ${dir} change too fast to read; nothing was changed`);
    }
  }
}

/** Rename damaged revisions aside. False when one parses on a second read (read the list again). */
function setAside(dir: string, damaged: number[]): boolean {
  sleepSync(50);
  for (const n of damaged) {
    const text = readText(revPath(dir, n));
    if (text !== null && headOf(text, n)) return false;
  }
  for (const n of damaged) {
    const to = `${revPath(dir, n)}.damaged-${randomBytes(6).toString("hex")}`;
    try {
      renameSync(revPath(dir, n), to);
      process.stderr.write(`time-mcp: revision ${n} does not parse (a crash before it reached the disk, or an edit); it is kept as ${to}\n`);
    } catch (err) {
      if (code(err) !== "ENOENT") throw err; // another writer set it aside first
    }
  }
  return true;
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
  try { io.unlink(path); } catch { /* gone already, or busy: removal tries again later */ }
}

/** Write a new file that no other process can have open. */
function writeNew(path: string, text: string, flush = false): void {
  const fd = openSync(path, "wx");
  try {
    const bytes = Buffer.from(text, "utf8");
    for (let off = 0; off < bytes.length; ) off += writeSync(fd, bytes, off, bytes.length - off);
    if (flush) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Each revision is flushed to the disk before it gets its name (about 3 ms); TIME_MCP_FSYNC=0 turns this off. */
const durable = () => process.env.TIME_MCP_FSYNC?.trim() !== "0";

/** The file operations whose Windows errors the store classifies; tests replace them to force errors. */
export const io = { writeNew, rename: renameSync, unlink: unlinkSync };

// One path on every file system: a writer creates `state.r<N>.claim` (exclusive create), writes
// and flushes a complete copy, and renames it to the revision name. A rename replaces an
// existing name, so the only guard is: only the holder of a claim renames to its number, a claim
// is removed only after its revision is gone, and a number whose revision exists is never claimed
// again (an existing claim refuses the create). A claim whose revision does not exist and whose
// process is gone is skipped: the writer claims the next number, so numbers can have gaps.
const claimPath = (dir: string, n: number) => join(dir, `state.r${n}.claim`);
// A claim holds "<pid> <id>". It counts as live while its process runs, unless this process has
// seen the same claim unchanged for CLAIM_STALE_MS on its own monotonic clock (a reused process id
// cannot block a number for ever); a claim with no pid yet is live for CLAIM_PID_GRACE_MS of
// observation. A claim that cannot be read (busy) counts as live: look again later.
// Judging a live claim dead is safe: the writer that skips it holds a claim above it and looks
// again (claimByRename), and the claimant's commit test waits for that live claim.
const CLAIM_STALE_MS = 10_000;
const CLAIM_PID_GRACE_MS = 2000;

function claimLive(dir: string, n: number): boolean {
  let text: string | null;
  try {
    text = readText(claimPath(dir, n));
  } catch {
    return true;
  }
  if (text === null) return false;
  const pid = Number(text.split(" ")[0]);
  const age = unchangedFor(claimPath(dir, n), text);
  return Number.isInteger(pid) && pid > 0 ? processAlive(pid) && age < CLAIM_STALE_MS : age < CLAIM_PID_GRACE_MS;
}

/** Take the first free number from n on. The number, or null when revision n exists or its claim is live. */
function claimByRename(dir: string, n: number): number | null {
  for (let m = n; ; m++) {
    try {
      io.writeNew(claimPath(dir, m), `${process.pid} ${randomBytes(6).toString("hex")}`);
      // Holding claim m, look again at each skipped number: a writer may have taken one
      // after it looked dead. Any later commit below m now sees this live claim above it and
      // waits for it (the commit test), so one look after the claim closes the race.
      let stale = existsSync(revPath(dir, m));
      for (let k = n; k < m && !stale; k++) stale = existsSync(revPath(dir, k)) || claimLive(dir, k);
      if (!stale) return m;
      removeQuietly(claimPath(dir, m));
      return null;
    } catch (err) {
      // EPERM, EACCES, EBUSY: the name is under removal or held: busy, the caller looks again.
      if (TRANSIENT.has(code(err))) return null;
      if (code(err) !== "EEXIST") throw err;
    }
    if (existsSync(revPath(dir, m)) || claimLive(dir, m)) return null;
    pausePoint("skipped");
  }
}

/**
 * The commit test for revision n with id `id`, after its name was taken. True
 * when no revision above n exists and no live claim above n waits for its
 * rename, or when the next revision above n names this one as parent.
 */
function isCommitted(dir: string, n: number, id: string, deadline: number): boolean {
  for (;;) {
    const names = readdirSync(dir);
    const revs = numbersOf(names, REV_RE);
    const next = revs.find((r) => r > n);
    if (next === undefined) {
      const waiting = numbersOf(names, CLAIM_RE).filter((c) => c > n && !revs.includes(c) && claimLive(dir, c));
      if (waiting.length === 0) return true;
    } else {
      const text = readText(revPath(dir, next));
      // A damaged revision above counts as a loss: the change is applied again (all changes are idempotent).
      const above = text === null ? undefined : headOf(text, next);
      if (above !== undefined) return markOf(above?.doc)?.parent === id;
      continue; // removed as old meanwhile: read the list again
    }
    if (performance.now() > deadline) throw new Error(`A writer of ${dir} does not finish; the result of this change is unknown`);
    sleepSync(5);
  }
}

/**
 * Run a step that creates a file. When the file system refuses (permission, a
 * read-only folder, a full disk, a path that is not a folder), the error has one
 * clear message that names the folder and the code, and nothing was changed.
 */
function guarded<T>(dir: string, step: () => T): T {
  try {
    return step();
  } catch (err) {
    throw new Error(`Cannot write to the state folder ${dir} (${code(err) || (err as Error).message}); nothing was changed`, { cause: err });
  }
}

/**
 * Try to commit `body` as the revision after `base` (null: the first one).
 * True when committed; false when another writer took the number first (read
 * again and apply the change again). After the commit test, nothing throws.
 * `deadline` is a performance.now() time: a step of the wall clock changes nothing.
 */
export function commit(dir: string, base: { n: number; id: string } | null, body: Doc, foreignText: string | null, deadline: number): boolean {
  guarded(dir, () => mkdirSync(dir, { recursive: true }));
  let n = (base?.n ?? 0) + 1;
  const id = randomBytes(12).toString("hex");
  const textFor = (k: number) => JSON.stringify({ ...body, revision: { n: k, id, parent: base?.id ?? "", pid: process.pid } satisfies Mark }, null, 2);
  const tmp = tmpPath(dir, process.pid, id);
  let mine = false;
  let taken = false;
  let claimed: number | null = null;
  try {
    guarded(dir, () => writeNew(tmp, "")); // the "writer not finished" evidence for removal, named by this revision's id
    pausePoint("temp");
    // A slow disk: past the deadline, no new phase starts. Nothing is committed before the rename.
    if (performance.now() > deadline) return false;
    const m = guarded(dir, () => claimByRename(dir, n));
    if (m === null) return false;
    claimed = m;
    n = m;
    if (performance.now() > deadline) return false; // no new phase after the deadline: the claim is removed below
    const copy = tmpPath(dir, process.pid, randomBytes(12).toString("hex"));
    try {
      guarded(dir, () => writeNew(copy, textFor(n), durable()));
      pausePoint("claimed");
      if (performance.now() > deadline) return false;
      try {
        renameRetry(copy, revPath(dir, n));
        taken = true;
      } catch (err) {
        if (!TRANSIENT.has(code(err))) throw err; // held past the retries: nothing changed, look again
      }
    } finally {
      removeQuietly(copy);
    }
    if (!taken) return false;
    pausePoint("renamed");
    mine = isCommitted(dir, n, id, deadline);
    if (!mine) removeQuietly(revPath(dir, n)); // a number below the highest revision: no reader builds on it
    return mine;
  } finally {
    // A claim goes only after its revision: a claim without a revision must not block others.
    if (claimed !== null && !mine && !existsSync(revPath(dir, claimed))) removeQuietly(claimPath(dir, claimed));
    if (mine) afterCommit(dir, n, foreignText);
    removeQuietly(tmp); // for a committed revision: the "writer finished" signal for removal
    if (mine) collect(dir);
  }
}
// The turn: a hint for fairness only. A writer that lost twice creates
// `state.turn` (exclusive create) with its pid; other writers wait while the
// turn belongs to a live process and this process has not seen the same turn
// for `maxAgeMs` (its own monotonic clock; no file time). The claim alone
// decides which writer commits, so no race on this file can lose a change:
// at worst a writer waits or retries.
const turnPath = (dir: string) => join(dir, "state.turn");
let myTurn: string | null = null;

/** True when this process now holds the turn. */
export function takeTurn(dir: string): boolean {
  const text = `${process.pid} ${randomBytes(6).toString("hex")}`;
  try {
    writeNew(turnPath(dir), text);
    myTurn = text;
    return true;
  } catch {
    return false;
  }
}

/** True when another live process holds a turn seen for less than maxAgeMs. A dead or old turn is removed. */
export function otherHasTurn(dir: string, maxAgeMs: number): boolean {
  let text: string;
  try {
    text = readFileSync(turnPath(dir), "utf8");
  } catch {
    return false;
  }
  const pid = Number(text.split(" ")[0]);
  if (pid === process.pid) return false;
  if (processAlive(pid) && unchangedFor(turnPath(dir), text) < maxAgeMs) return true;
  removeQuietly(turnPath(dir));
  return false;
}

/** Give the turn back, if this process holds it. */
export function releaseTurn(dir: string): void {
  try {
    if (myTurn !== null && readFileSync(turnPath(dir), "utf8") === myTurn) unlinkSync(turnPath(dir));
  } catch { /* gone already */ }
  myTurn = null;
}

/** Rename with retries for a target that another process has open (Windows). */
function renameRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      io.rename(from, to);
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
    const top = revs.at(-1) ?? 0;
    const limit = top - KEEP;
    let lowest = top;
    for (const r of revs) {
      lowest = r;
      if (r >= limit) break;
      const text = readText(revPath(dir, r));
      if (text === null) continue;
      const mark = markOf(parseDoc(text));
      // A process id can be reused: past STALL_LIMIT revisions the evidence no longer stops removal
      // (that writer then reads "lost" and applies its change again, which every change allows).
      if (mark && existsSync(tmpPath(dir, mark.pid, mark.id)) && !stalled(dir, mark, r, top)) {
        if (processAlive(mark.pid)) break;
        io.unlink(tmpPath(dir, mark.pid, mark.id));
      }
      pausePoint("removal");
      io.unlink(revPath(dir, r));
    }
    const names = readdirSync(dir);
    // Revisions go lowest first, so a claim below the lowest revision is a removed or skipped number.
    for (const c of numbersOf(names, CLAIM_RE)) if (c < lowest) removeQuietly(claimPath(dir, c));
    for (const name of names) {
      const pid = TMP_RE.exec(name)?.[1] ?? MTMP_RE.exec(name)?.[1];
      if (pid && !processAlive(Number(pid))) removeQuietly(join(dir, name));
    }
  } catch {
    // Busy or removed meanwhile: the next change tries again.
  }
}
