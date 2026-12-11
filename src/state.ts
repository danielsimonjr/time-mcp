import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DateTime } from "luxon";
import { z } from "zod";
import { lockSettings, withFileLock, type StillHeld } from "./lock.js";

// ---------------------------------------------------------------------------
// Zod schemas for record validation
// ---------------------------------------------------------------------------

/** An ISO 8601 timestamp that Luxon can read. */
const Timestamp = z.string().refine((v) => DateTime.fromISO(v).isValid, "not an ISO 8601 timestamp");

const TimerRecordSchema = z.object({
  label: z.string().nullable(),
  started_at: Timestamp,
  expires_at: Timestamp,
  cancelled_at: Timestamp.nullable(),
  notified_at: Timestamp.nullable().optional(),
});

const StopwatchRecordSchema = z.object({
  label: z.string().nullable(),
  started_at: Timestamp,
  stopped_at: Timestamp.nullable(),
});

const AlarmRecordSchema = z.object({
  label: z.string().nullable(),
  fires_at: Timestamp,
  cancelled_at: Timestamp.nullable(),
  notified_at: Timestamp.nullable().optional(),
});

export type TimerRecord = z.infer<typeof TimerRecordSchema>;
export type StopwatchRecord = z.infer<typeof StopwatchRecordSchema>;
export type AlarmRecord = z.infer<typeof AlarmRecordSchema>;

export interface State {
  timers: Record<string, TimerRecord>;
  stopwatches: Record<string, StopwatchRecord>;
  alarms: Record<string, AlarmRecord>;
}

type Kind = keyof State;
const KINDS: ReadonlyArray<Kind> = ["timers", "stopwatches", "alarms"];

// Record ids are caller strings. They index maps that have no prototype, they
// are read with an own-key test, and they must match this format. A name of an
// Object.prototype member is never a valid id.
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidId(id: string): boolean {
  return ID_RE.test(id) && !(id in Object.prototype);
}

/** A record map with no prototype: no key reaches Object.prototype. */
export function emptyMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/** Own-key lookup of a record by a caller-supplied id. */
export function getRecord<T>(map: Record<string, T>, id: string): T | undefined {
  return isValidId(id) && Object.hasOwn(map, id) ? map[id] : undefined;
}

function defaultState(): State {
  return { timers: emptyMap(), stopwatches: emptyMap(), alarms: emptyMap() };
}

// Records that fail validation are not shown by any tool. They stay attached to
// the loaded state and saveState writes them back unchanged, so no save loses them.
// Unknown top-level keys (from a newer version) are kept the same way.
interface Unparsed { records: Record<Kind, Record<string, unknown>>; extra: Record<string, unknown> }
const unparsedOf = new WeakMap<State, Unparsed>();

const SCHEMAS: Record<Kind, z.ZodType<unknown>> = {
  timers: TimerRecordSchema,
  stopwatches: StopwatchRecordSchema,
  alarms: AlarmRecordSchema,
};

function parseRecords(raw: unknown, kind: Kind, live: Record<string, unknown>, kept: Record<string, unknown>): void {
  if (!isPlainObject(raw)) return;
  for (const [id, val] of Object.entries(raw)) {
    const result = isValidId(id) ? SCHEMAS[kind].safeParse(val) : null;
    if (result?.success) {
      live[id] = result.data;
      continue;
    }
    kept[id] = val;
    const reason = result ? result.error.message : "invalid id";
    process.stderr.write(
      `time-mcp: malformed ${kind} record ${JSON.stringify(id)} is kept unchanged in the state file and not shown (${reason})\n`,
    );
  }
}

/** The state folder. A blank TIME_MCP_STATE_DIR counts as absent. */
export function stateDir(): string {
  const fromEnv = process.env.TIME_MCP_STATE_DIR?.trim();
  return fromEnv ? fromEnv : join(homedir(), ".time-mcp");
}

export function stateFile(): string {
  return join(stateDir(), "state.json");
}

/** An 8-character base64url id. All-digit ids are skipped: they would sort before other keys. */
export function makeId(): string {
  for (;;) {
    const id = randomBytes(6).toString("base64url");
    if (!/^\d+$/.test(id)) return id;
  }
}

const RETRIES = 3;
const BACKOFF_MS = 10;
const TRANSIENT = new Set(["EBUSY", "EPERM", "EACCES"]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Raw file text, or null when the file does not exist. Any other error throws. */
async function readRaw(path: string): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (code === "ENOENT") return null;
      if (TRANSIENT.has(code) && attempt < RETRIES - 1) {
        await sleep(BACKOFF_MS * 2 ** attempt);
        continue;
      }
      throw new Error(
        `Cannot read the state file ${path} (${code || (err as Error).message}); nothing was changed`,
        { cause: err },
      );
    }
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A message when the parsed file is not an object whose record fields are objects; otherwise null. */
function wrongShape(parsed: unknown): string | null {
  if (!isPlainObject(parsed)) return "the top level is not an object";
  for (const kind of KINDS) {
    if (Object.hasOwn(parsed, kind) && !isPlainObject(parsed[kind])) return `'${kind}' is not an object`;
  }
  return null;
}

/**
 * Load the state. This function writes nothing. A missing file gives an empty
 * state; any other read error throws. A file that is not valid JSON gives an
 * empty state with a warning, and so does valid JSON of the wrong shape. With
 * recoverCorrupt (mutating callers only), the file is first moved to a
 * .corrupted.<time> backup.
 */
export async function loadState(opts: { recoverCorrupt?: boolean } = {}): Promise<State> {
  const path = stateFile();
  const raw = await readRaw(path);
  const out = defaultState();
  if (raw === null) return out;
  let parsed: unknown;
  try {
    // A byte order mark (written by some editors) is not part of the JSON text.
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
    // Valid JSON of the wrong shape is handled as a corrupt file: a save would lose it.
    const shapeError = wrongShape(parsed);
    if (shapeError) throw new Error(shapeError);
  } catch (err) {
    const why = (err as Error).message;
    if (!opts.recoverCorrupt) {
      process.stderr.write(`time-mcp: state.json failed to parse; showing an empty state (${why})\n`);
      return out;
    }
    const backup = `${path}.corrupted.${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(path, backup);
    process.stderr.write(`time-mcp: state.json failed to parse, moved to ${backup}; starting from empty state (${why})\n`);
    return out;
  }
  const kept: Unparsed = { records: { timers: emptyMap(), stopwatches: emptyMap(), alarms: emptyMap() }, extra: emptyMap() };
  if (isPlainObject(parsed)) {
    const p = parsed;
    for (const kind of KINDS) {
      parseRecords(Object.hasOwn(p, kind) ? p[kind] : undefined, kind, out[kind], kept.records[kind]);
    }
    for (const [key, val] of Object.entries(p)) {
      if (!(KINDS as ReadonlyArray<string>).includes(key)) kept.extra[key] = val;
    }
  }
  unparsedOf.set(out, kept);
  return out;
}

/**
 * Write the state to a new temporary file, then rename it over the state file.
 * With `stillHeld`, the lock is checked again just before the rename; a lost
 * lock throws and nothing is saved.
 */
export async function saveState(state: State, stillHeld?: StillHeld): Promise<void> {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  // Unknown top-level keys and kept malformed records go back unchanged.
  const kept = unparsedOf.get(state);
  const out: Record<string, unknown> = Object.assign(emptyMap<unknown>(), kept?.extra);
  for (const kind of KINDS) {
    out[kind] = Object.assign(emptyMap<unknown>(), kept?.records[kind], state[kind]);
  }
  const tmp = join(dir, `.state-${randomBytes(12).toString("hex")}.tmp`);
  const target = stateFile();
  try {
    writeFileSync(tmp, JSON.stringify(out, null, 2), { encoding: "utf8", flag: "wx" });
    for (let attempt = 0; ; attempt++) {
      if (stillHeld && !stillHeld()) {
        throw new Error("The state file lock was lost to another process (the lease ran out); nothing was saved");
      }
      try {
        renameSync(tmp, target);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (TRANSIENT.has(code) && attempt < RETRIES - 1) {
          await sleep(BACKOFF_MS * 2 ** attempt);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    process.stderr.write(`time-mcp: save_state failed: ${(err as Error).message}\n`);
    try { unlinkSync(tmp); } catch { /* the temporary file may not exist */ }
    throw err;
  }
}

// Retention and size (from the environment; a blank, non-numeric or
// non-positive value gives the default):
//   TIME_MCP_RETENTION_DAYS  finished records older than this are removed on the next change (default 30)
//   TIME_MCP_MAX_RECORDS     the most valid records the state file holds (default 10000)
const RETENTION = {
  TIME_MCP_RETENTION_DAYS: { def: 30, max: 36500 },
  TIME_MCP_MAX_RECORDS: { def: 10000, max: 1_000_000 },
} as const;

function positive(name: keyof typeof RETENTION): number {
  const { def, max } = RETENTION[name];
  const n = Number(process.env[name]?.trim() || NaN);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(max, Math.floor(n));
}

export function retentionSettings(): { retentionDays: number; maxRecords: number } {
  return { retentionDays: positive("TIME_MCP_RETENTION_DAYS"), maxRecords: positive("TIME_MCP_MAX_RECORDS") };
}

/**
 * The time a record finished, or null while it runs. A timer or alarm finishes
 * when it is cancelled, or else at its expiry or fire time (also without a
 * notification, so a setup without the hook does not grow for ever).
 */
function finishedAt(kind: Kind, r: Record<string, unknown>): string | null {
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  if (kind === "stopwatches") return str(r.stopped_at);
  return str(r.cancelled_at) ?? str(kind === "timers" ? r.expires_at : r.fires_at);
}

/** Remove valid finished records older than the retention period. Kept malformed records stay. */
export function pruneFinished(state: State, now: number): void {
  const limit = now - retentionSettings().retentionDays * 86_400_000;
  for (const kind of KINDS) {
    const map = state[kind] as Record<string, Record<string, unknown>>;
    for (const id of Object.keys(map)) {
      const at = finishedAt(kind, map[id]);
      if (at !== null && DateTime.fromISO(at).toMillis() < limit) delete map[id];
    }
  }
}

/** Thrown when a new record would pass TIME_MCP_MAX_RECORDS. */
export class RecordLimitError extends Error {}

/** Add a new record, or throw RecordLimitError when the state holds the most records allowed. */
export function addRecord<K extends Kind>(state: State, kind: K, id: string, record: State[K][string]): void {
  const { maxRecords } = retentionSettings();
  const count = KINDS.reduce((n, k) => n + Object.keys(state[k]).length, 0);
  if (count >= maxRecords) {
    throw new RecordLimitError(
      `The state file holds ${count} records, the most allowed (TIME_MCP_MAX_RECORDS=${maxRecords}); cancel or stop old ones, or wait until finished ones are removed`,
    );
  }
  (state[kind] as Record<string, unknown>)[id] = record;
}

const TMP_RE = /^\.state-[0-9a-f]{24}\.tmp$/;

/**
 * Remove temporary files that a crashed save left behind. Only names that
 * saveState makes, and only files older than the lock lease, are removed: a
 * younger file can belong to a holder that is still saving.
 */
function sweepTempFiles(dir: string): void {
  const limit = Date.now() - lockSettings().staleMs;
  for (const name of readdirSync(dir)) {
    if (!TMP_RE.test(name)) continue;
    const path = join(dir, name);
    try {
      if (statSync(path).mtimeMs < limit) unlinkSync(path);
    } catch { /* removed meanwhile, or busy: the next change tries again */ }
  }
}

let queue: Promise<unknown> = Promise.resolve();
// Set while a withState step runs: a nested call would wait for itself.
const inStep = new AsyncLocalStorage<boolean>();

/**
 * Load, change and save the state as one step. An in-process queue orders the
 * calls of this process; a lock file (see lock.ts) orders separate processes,
 * such as the server and the notify hook.
 */
export async function withState<T>(
  fn: (s: State) => Promise<T> | T,
  opts: { saveIf?: (result: T) => boolean } = {},
): Promise<T> {
  if (inStep.getStore()) throw new Error("withState was called from inside withState (nested); nothing was changed");
  const next = queue.then(async () => {
    mkdirSync(stateDir(), { recursive: true });
    return withFileLock(`${stateFile()}.lock`, async (stillHeld) => {
      const s = await loadState({ recoverCorrupt: true });
      // Before fn: fn sees only records inside the retention period, and the
      // hook never shows a record that finished longer ago than that.
      pruneFinished(s, Date.now());
      const result = await inStep.run(true, () => fn(s));
      if (!opts.saveIf || opts.saveIf(result)) {
        sweepTempFiles(stateDir());
        await saveState(s, stillHeld);
      }
      return result;
    });
  });
  queue = next.catch(() => undefined); // don't poison the queue
  return next as Promise<T>;
}
