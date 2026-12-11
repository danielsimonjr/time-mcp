import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { renameSync } from "node:fs";
import { DateTime } from "luxon";
import { z } from "zod";
import { retentionSettings } from "./settings.js";
import { printable } from "./text.js";
import { testSwitch } from "./test-switch.js";
export { retentionSettings };
import { commit, FORMAT, markOf, mirrorPath, otherHasTurn, pausePoint, readHead, readText, refuseNewerFormat, releaseTurn, setting, stateDir, takeTurn } from "./store.js";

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
// Unknown top-level keys (from a newer version) are kept the same way, and so are
// the unknown keys of a valid record (see withUnknownKeys).
interface Unparsed { records: Record<Kind, Record<string, unknown>>; extra: Record<string, unknown> }
const unparsedOf = new WeakMap<State, Unparsed>();

const SCHEMAS = {
  timers: TimerRecordSchema,
  stopwatches: StopwatchRecordSchema,
  alarms: AlarmRecordSchema,
} as const;

/** The keys that each record schema names. */
const KNOWN_KEYS: Record<Kind, ReadonlySet<string>> = {
  timers: new Set(Object.keys(TimerRecordSchema.shape)),
  stopwatches: new Set(Object.keys(StopwatchRecordSchema.shape)),
  alarms: new Set(Object.keys(AlarmRecordSchema.shape)),
};

/**
 * The parsed record with the keys that its schema does not name (a field of a newer version).
 * The schema drops them, and an older writer must not lose them. They are own keys, also for
 * `__proto__` and `constructor`, and no tool result shows them: the views name their fields.
 */
function withUnknownKeys(parsed: object, raw: Record<string, unknown>, known: ReadonlySet<string>): object {
  const out = { ...parsed };
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) Object.defineProperty(out, key, { value: raw[key], enumerable: true, writable: true, configurable: true });
  }
  return out;
}

const validated = new Map<string, object>();
const VALIDATED_MAX = 50_000;

function parseRecords(raw: unknown, kind: Kind, live: Record<string, unknown>, kept: Record<string, unknown>): void {
  if (!isPlainObject(raw)) return;
  for (const [id, val] of Object.entries(raw)) {
    // A record whose text passed validation before needs no second look: validation (a date parse
    // for each timestamp) was most of the time of one change at 10000 records.
    const key = isValidId(id) ? `${kind}:${JSON.stringify(val)}` : "";
    const known = key ? validated.get(key) : undefined;
    if (known !== undefined) {
      live[id] = { ...known }; // a copy: a tool changes the record it gets
      continue;
    }
    const result = isValidId(id) ? SCHEMAS[kind].safeParse(val) : null;
    if (result?.success) {
      const data = withUnknownKeys(result.data, val as Record<string, unknown>, KNOWN_KEYS[kind]);
      if (validated.size >= VALIDATED_MAX) validated.clear(); // a bound on memory
      validated.set(key, data);
      live[id] = { ...data };
      continue;
    }
    kept[id] = val;
    const reason = result ? result.error.message : "invalid id";
    process.stderr.write(
      `time-mcp: malformed ${kind} record ${JSON.stringify(printable(id))} is kept unchanged in the state file and not shown (${reason})\n`,
    );
  }
}

export { stateDir };

/** The copy of the current revision that older versions read (see store.ts). */
export function stateFile(): string {
  return mirrorPath(stateDir());
}

/** An 8-character base64url id. All-digit ids are skipped: they would sort before other keys. */
export function makeId(): string {
  for (;;) {
    const id = randomBytes(6).toString("base64url");
    if (!/^\d+$/.test(id)) return id;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  return readCurrent(opts.recoverCorrupt ?? false).state;
}

/**
 * The state as the next change would leave it, for the read tools: the same retention rule
 * (pruneFinished) applies to the loaded copy, and nothing is written or removed on disk.
 */
export async function viewState(): Promise<State> {
  const state = await loadState();
  pruneFinished(state, Date.now());
  return state;
}

interface Current { state: State; base: { n: number; id: string } | null; foreignText: string | null }

/**
 * The current state: the highest revision, with a state.json that another
 * program wrote (no revision mark) merged in. Without revisions, state.json is
 * the whole state (a file from an older version, or none).
 */
function readCurrent(recoverCorrupt: boolean): Current {
  const dir = stateDir();
  const head = readHead(dir, recoverCorrupt); // refuses a newer format before any damage is judged
  const raw = readText(stateFile());
  const foreign = raw !== null && !(head && (raw === head.text || markOf(parseLoose(raw)))); // a copy that equals the revision needs no parse
  const foreignDoc = foreign ? parseFile(raw, recoverCorrupt) : null; // refuses a newer format first
  const foreignState = foreignDoc && fromDoc(foreignDoc);
  const state = head ? fromDoc(head.doc) : (foreignState ?? defaultState());
  if (head && foreignState) {
    process.stderr.write("time-mcp: state.json was written by another program; its records are merged in\n");
    mergeInto(state, foreignState);
  }
  return { state, base: head && { n: head.n, id: head.id }, foreignText: foreign ? raw : null };
}

function parseLoose(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return null; }
}


/**
 * Merge records of `from` into `into`. A record only gains values (a cancel,
 * stop or notification time is set once and never cleared), so a field that is
 * set in either copy is set in the result, and no change of either is lost.
 */
function mergeInto(into: State, from: State): void {
  for (const kind of KINDS) {
    const target = into[kind] as Record<string, Record<string, unknown>>;
    for (const [id, rec] of Object.entries(from[kind] as Record<string, Record<string, unknown>>)) {
      const have = target[id];
      if (!have) { target[id] = rec; continue; }
      // An own-key test and a defined property: a key named like an Object.prototype member ('constructor',
      // '__proto__', 'toString') is a key of the record, not a member that it inherits.
      for (const [k, v] of Object.entries(rec)) {
        if (v != null && (!Object.hasOwn(have, k) || have[k] == null)) Object.defineProperty(have, k, { value: v, enumerable: true, writable: true, configurable: true });
      }
    }
    const keptFrom = unparsedOf.get(from)?.records[kind];
    const keptInto = unparsedOf.get(into)?.records[kind];
    if (keptFrom && keptInto) for (const [id, v] of Object.entries(keptFrom)) if (!Object.hasOwn(keptInto, id)) keptInto[id] = v;
  }
}

/**
 * Parse the text of state.json into its document. A corrupt file gives null (moved to a backup
 * with recoverCorrupt). A document of a newer format is refused before the shape is judged.
 */
function parseFile(raw: string, recoverCorrupt: boolean): Record<string, unknown> | null {
  const path = stateFile();
  let parsed: unknown;
  let why: string | null = null;
  try {
    // A byte order mark (written by some editors) is not part of the JSON text.
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (err) {
    why = printable((err as Error).message); // the engine message can quote a piece of the file
  }
  if (why === null) {
    refuseNewerFormat(stateDir(), parsed);
    // Valid JSON of the wrong shape is handled as a corrupt file: a save would lose it.
    why = wrongShape(parsed);
  }
  if (why === null) return parsed as Record<string, unknown>;
  if (!recoverCorrupt) {
    process.stderr.write(`time-mcp: state.json failed to parse; showing an empty state (${why})\n`);
    return null;
  }
  const backup = `${path}.corrupted.${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    renameSync(path, backup);
  } catch (e) {
    // Another process moved it aside first, or replaced it: either way this attempt reads no records from it.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return null;
  }
  process.stderr.write(`time-mcp: state.json failed to parse, moved to ${backup}; starting from empty state (${why})\n`);
  return null;
}

/** A state from a parsed document of the right shape. The revision mark is not kept. */
function fromDoc(p: Record<string, unknown>): State {
  const out = defaultState();
  const kept: Unparsed = { records: { timers: emptyMap(), stopwatches: emptyMap(), alarms: emptyMap() }, extra: emptyMap() };
  for (const kind of KINDS) {
    parseRecords(Object.hasOwn(p, kind) ? p[kind] : undefined, kind, out[kind], kept.records[kind]);
  }
  for (const [key, val] of Object.entries(p)) {
    if (!(KINDS as ReadonlyArray<string>).includes(key) && key !== "revision" && key !== "format") kept.extra[key] = val;
  }
  unparsedOf.set(out, kept);
  return out;
}



const millisOf = (v: unknown): number[] => (typeof v === "string" ? [DateTime.fromISO(v).toMillis()] : []);

/**
 * When a record settled, or null while it is live. A stopwatch settles when it
 * is stopped. A timer or alarm settles when it is cancelled or announced by the
 * hook (the later of the two). A running timer or stopwatch, a pending alarm and
 * a due record that nobody announced are live: they never age.
 */
function settledAt(kind: Kind, r: Record<string, unknown>, now: number): number | null {
  const stamps = kind === "stopwatches" ? millisOf(r.stopped_at) : [...millisOf(r.cancelled_at), ...millisOf(r.notified_at).filter((ms) => ms <= now)];
  return stamps.length > 0 ? Math.max(...stamps) : null;
}

/** The newest time that a start, cancel, stop or announcement wrote into the state. */
function newestWritten(state: State): number {
  let newest = -Infinity;
  for (const kind of KINDS) {
    for (const r of Object.values(state[kind] as Record<string, Record<string, unknown>>)) {
      for (const field of ["started_at", "cancelled_at", "stopped_at", "notified_at"]) {
        for (const ms of millisOf(r[field])) if (ms > newest) newest = ms;
      }
    }
  }
  return newest;
}

/**
 * Remove settled records older than the retention period. Kept malformed
 * records stay, and so does every live record. A record ages by its own settle
 * time against the earlier of the clock and the newest time written in the
 * state, so a clock that is set ahead for one call removes nothing early.
 */
export function pruneFinished(state: State, now: number): void {
  const period = retentionSettings().retentionDays * 86_400_000;
  const old: Array<[Kind, string, number]> = [];
  for (const kind of KINDS) {
    const map = state[kind] as Record<string, Record<string, unknown>>;
    for (const id of Object.keys(map)) {
      const at = settledAt(kind, map[id], now);
      if (at !== null && at < now - period) old.push([kind, id, at]);
    }
  }
  if (old.length === 0) return;
  const limit = Math.min(now, newestWritten(state)) - period;
  for (const [kind, id, at] of old) if (at < limit) delete (state[kind] as Record<string, unknown>)[id];
}

/** Thrown when a new record would pass TIME_MCP_MAX_RECORDS. */
export class RecordLimitError extends Error {}

/** Add a new record, or throw RecordLimitError when the state holds the most records allowed. */
export function addRecord<K extends Kind>(state: State, kind: K, id: string, record: State[K][string]): void {
  const { maxRecords, retentionDays } = retentionSettings();
  const count = KINDS.reduce((n, k) => n + Object.keys(state[k]).length, 0);
  if (count >= maxRecords) {
    // The cap removes nothing: only age removes records, and a live record never ages.
    const live = KINDS.reduce((n, k) => n + Object.values(state[k] as Record<string, Record<string, unknown>>).filter((r) => settledAt(k, r, Date.now()) === null).length, 0);
    throw new RecordLimitError(
      `The state file holds ${count} records (${live} live, ${count - live} settled), the most allowed (TIME_MCP_MAX_RECORDS=${maxRecords}). Nothing was removed. Cancel or stop records you no longer need; a settled record is removed ${retentionDays} days after it settled`,
    );
  }
  (state[kind] as Record<string, unknown>)[id] = record;
}

/** The document to save: unknown top-level keys and kept malformed records go back unchanged. */
function toDoc(state: State): Record<string, unknown> {
  const kept = unparsedOf.get(state);
  const out: Record<string, unknown> = Object.assign(emptyMap<unknown>(), kept?.extra, { format: FORMAT });
  for (const kind of KINDS) {
    out[kind] = Object.assign(emptyMap<unknown>(), kept?.records[kind], state[kind]);
  }
  return out;
}

/** Rounds lost before each committed change (recorded only with TIME_MCP_TEST_ROUNDS, for the stress). */
export const roundsLost: number[] = [];

/** Consecutive losses after which a writer asks for the turn, and how long others honour it. */
const TURN_AFTER = Number(testSwitch("TIME_MCP_TEST_TURN_AFTER")) || 3;
const TURN_LEASE_MS = Number(testSwitch("TIME_MCP_TEST_TURN_LEASE_MS")) || 250;

/** A wait between two attempts is at most this share of the time that is left before the deadline. */
const BACKOFF_SHARE = 8;

/** Thrown when other writers won every attempt until the bound. Nothing was changed. */
export class BusyError extends Error {}

/**
 * Read the current state, let `step` change it, and commit the result as the
 * next revision. When another writer commits first, the state is read again and
 * `step` runs again on it, until `deadline` (a performance.now() time, computed
 * once for the whole change; `timeoutMs` is only the number in the message).
 * `step` must have no effect outside the state it gets; only the result of the
 * committed attempt is returned.
 */
async function commitLoop<T>(step: (s: State) => Promise<T> | T, save: (result: T) => boolean, deadline: number, timeoutMs: number): Promise<T> {
  const dir = stateDir();
  let myTurn = false;
  // A call that waited in the queue of this process until its deadline passed does not run at all.
  if (performance.now() >= deadline) {
    throw new BusyError(`The state file could not be changed within ${timeoutMs} ms (the call waited for other changes of this process); nothing was changed, and the call is safe to repeat`);
  }
  try {
    for (let attempt = 0; ; attempt++) {
      // Liveness only: wait while another writer that lost TURN_AFTER times in a row has the turn
      // (a turn seen for TURN_LEASE_MS is ignored: a short lease on this process's monotonic clock).
      while (!myTurn && performance.now() < deadline && otherHasTurn(dir, TURN_LEASE_MS)) await sleep(2);
      const cur = readCurrent(true);
      pausePoint("read");
      const result = await step(cur.state);
      if (!save(result)) return result;
      // A slow disk: a change that did not start its commit by the deadline gives up, with nothing changed.
      if (performance.now() >= deadline) throw new BusyError(`The state file could not be changed within ${timeoutMs} ms (the disk is slow or other processes keep changing it); nothing was changed, and the call is safe to repeat`);
      if (commit(dir, cur.base, toDoc(cur.state), cur.foreignText, deadline)) {
        if (testSwitch("TIME_MCP_TEST_ROUNDS")) roundsLost.push(attempt);
        return result;
      }
      if (performance.now() >= deadline) {
        throw new BusyError(`The state file could not be changed within ${timeoutMs} ms (${attempt + 1} attempts: other processes changed it first, or the disk is slow); nothing was changed, and the call is safe to repeat`);
      }
      // Waits grow with consecutive losses (at most 100 ms); after TURN_AFTER losses the writer asks for the turn.
      // A wait is also at most 1/BACKOFF_SHARE of the time that is left, so it never runs past the deadline
      // and the last attempts of a short bound come close together.
      if (!myTurn && attempt + 1 >= TURN_AFTER) myTurn = takeTurn(dir);
      await sleep(Math.min(Math.random() * Math.min(100, 4 * 2 ** attempt), Math.max(0, deadline - performance.now()) / BACKOFF_SHARE));
    }
  } finally {
    if (myTurn) releaseTurn(dir);
  }
}

/**
 * Replace the whole state with `state` (tests and tools that build a state
 * from nothing). Any change committed meanwhile is replaced too.
 */
export async function saveState(state: State): Promise<void> {
  await withState((s) => {
    for (const kind of KINDS) (s as unknown as Record<string, unknown>)[kind] = state[kind];
    const kept = unparsedOf.get(state);
    if (kept) unparsedOf.set(s, kept);
    else unparsedOf.delete(s);
  });
}

let queue: Promise<unknown> = Promise.resolve();
// Set while a withState step runs: a nested call would wait for itself.
const inStep = new AsyncLocalStorage<boolean>();

/**
 * Load, change and save the state as one step (see store.ts). An in-process
 * queue orders the calls of this process. `fn` can run more than once, each
 * time on a fresh copy of the newest state: it must change only that copy.
 * The change has one deadline, `timeoutMs` after the call arrives (a time on the monotonic
 * clock, computed once, so the wait in the queue counts); a change that gave up is not tried
 * again, and its error says that nothing was changed.
 */
export async function withState<T>(
  fn: (s: State) => Promise<T> | T,
  opts: { saveIf?: (result: T) => boolean; timeoutMs?: number } = {},
): Promise<T> {
  if (inStep.getStore()) throw new Error("withState was called from inside withState (nested); nothing was changed");
  const timeoutMs = opts.timeoutMs ?? setting("TIME_MCP_LOCK_TIMEOUT_MS");
  const deadline = performance.now() + timeoutMs;
  const run = () => commitLoop(
    (s) => {
      // Before fn: fn sees no settled record older than the retention period.
      pruneFinished(s, Date.now());
      return inStep.run(true, () => fn(s));
    },
    (result) => !opts.saveIf || opts.saveIf(result),
    deadline,
    timeoutMs,
  );
  const next = queue.then(run);
  queue = next.catch(() => undefined); // don't poison the queue
  return next as Promise<T>;
}

