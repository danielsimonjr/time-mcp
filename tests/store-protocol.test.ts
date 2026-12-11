// Attacks on the revision protocol: freed numbers, hostile names, damaged
// revisions after a crash, and busy errors from the file system.
import { describe, it, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commit, io, listRevs, readHead } from "../src/store.js";
import { loadState, withState } from "../src/state.js";

let tmp: string;
const savedDir = process.env.TIME_MCP_STATE_DIR;
const savedTimeout = process.env.TIME_MCP_LOCK_TIMEOUT_MS;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-proto-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
  spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  if (savedDir === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = savedDir;
  if (savedTimeout === undefined) delete process.env.TIME_MCP_LOCK_TIMEOUT_MS;
  else process.env.TIME_MCP_LOCK_TIMEOUT_MS = savedTimeout;
  rmSync(tmp, { recursive: true, force: true });
  mock.restore();
});

const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };
const doc = (id: string) => ({ timers: { [id]: timer }, stopwatches: {}, alarms: {} });
const far = () => performance.now() + 2000;
const ids = async () => Object.keys((await loadState()).timers).sort();

{
  const path = "";
  describe(`freed numbers${path}`, () => {

    it("a late writer that takes a freed number whose next revision still exists is told it lost", () => {
      expect(commit(tmp, null, doc("r1"), null, far())).toBe(true);
      expect(commit(tmp, readHead(tmp), doc("r2"), null, far())).toBe(true);
      const base = readHead(tmp); // revision 2
      for (let i = 3; i <= 8; i++) expect(commit(tmp, readHead(tmp), doc(`r${i}`), null, far())).toBe(true);
      expect(listRevs(tmp)).not.toContain(3);
      expect(listRevs(tmp)).toContain(4); // the real revision 4 names the old revision 3 as parent
      expect(commit(tmp, base, doc("late"), null, far())).toBe(false);
      expect(listRevs(tmp)).not.toContain(3);
      expect(Object.keys(readHead(tmp)?.doc.timers ?? {})).toEqual(["r8"]);
    });

    it("two late writers on the same freed number both lose", () => {
      expect(commit(tmp, null, doc("r1"), null, far())).toBe(true);
      const base = readHead(tmp);
      for (let i = 2; i <= 9; i++) expect(commit(tmp, readHead(tmp), doc(`r${i}`), null, far())).toBe(true);
      expect(commit(tmp, base, doc("lateA"), null, far())).toBe(false);
      expect(commit(tmp, base, doc("lateB"), null, far())).toBe(false);
      expect(Object.keys(readHead(tmp)?.doc.timers ?? {})).toEqual(["r9"]);
    });
  });
}

describe("names that people leave in the folder", () => {
  it("a leading zero, a suffix or a copy name is not a revision and breaks nothing", async () => {
    await withState((s) => { s.timers.keep0001 = timer; });
    for (const name of ["state.r099.json", "state.r0.json", "state.r12.json.bak", "state.r12 (1).json", "state.r9999999999999999999.json"]) {
      writeFileSync(join(tmp, name), "{}");
    }
    expect(listRevs(tmp)).toEqual([1]);
    await withState((s) => { s.timers.next0001 = timer; });
    expect(await ids()).toEqual(["keep0001", "next0001"]);
  });

  it("numeric order: revision 10 is above revision 9", async () => {
    for (let i = 0; i < 10; i++) await withState((s) => { s.timers[`n${i}`] = timer; });
    expect(readHead(tmp)?.n).toBe(10);
    expect(listRevs(tmp).at(-1)).toBe(10);
  });
});

describe("a damaged revision after a crash of the machine", () => {
  for (const content of ["", "{\"timers\": {", "[]", "{\"timers\":{}}"]) {
    it(`a highest revision ${JSON.stringify(content.slice(0, 12))} is set aside, kept, and changes go on`, async () => {
      await withState((s) => { s.timers.keep0001 = timer; });
      writeFileSync(join(tmp, "state.r2.json"), content);
      process.env.TIME_MCP_LOCK_TIMEOUT_MS = "2000";
      await withState((s) => { s.timers.next0001 = timer; });
      expect(await ids()).toEqual(["keep0001", "next0001"]);
      expect(readdirSync(tmp).some((f) => f.startsWith("state.r2.json.damaged-"))).toBe(true);
    });
  }
});

describe("claims of dead and stuck writers", () => {
  const deadPid = () => Bun.spawnSync([process.execPath, "-e", "0"]).pid;

  it("a claim of a killed writer does not block: the next change takes the number above it", async () => {
    await withState((s) => { s.timers.keep0001 = timer; });
    writeFileSync(join(tmp, "state.r2.claim"), String(deadPid()));
    await withState((s) => { s.timers.next0001 = timer; });
    expect(await ids()).toEqual(["keep0001", "next0001"]);
    expect(listRevs(tmp)).toEqual([1, 3]);
  });

  it("an empty claim (killed before it wrote its pid) blocks only until it is old", async () => {
    await withState((s) => { s.timers.keep0001 = timer; });
    writeFileSync(join(tmp, "state.r2.claim"), "");
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "8000";
    const t0 = performance.now();
    await withState((s) => { s.timers.next0001 = timer; });
    expect(performance.now() - t0).toBeLessThan(6000);
    expect(await ids()).toEqual(["keep0001", "next0001"]);
  });

  it("a claim of a live process that never renames blocks only for a bounded time", async () => {
    await withState((s) => { s.timers.keep0001 = timer; });
    writeFileSync(join(tmp, "state.r2.claim"), String(process.ppid)); // a live process, a reused pid
    process.env.TIME_MCP_LOCK_TIMEOUT_MS = "20000";
    const t0 = performance.now();
    await withState((s) => { s.timers.next0001 = timer; });
    expect(performance.now() - t0).toBeLessThan(15000);
    expect(await ids()).toEqual(["keep0001", "next0001"]);
  }, 30_000);

  it("claims and temporary files do not pile up", async () => {
    for (let i = 0; i < 30; i++) await withState((s) => { s.timers[`n${i}`] = timer; });
    const files = readdirSync(tmp);
    expect(files.filter((f) => f.endsWith(".claim")).length).toBeLessThanOrEqual(6);
    expect(files.filter((f) => f.startsWith("state.t"))).toEqual([]);
  });
});

describe("Windows busy errors (a name under removal, a held file) mean: look again", () => {
  const busy = (c: string) => Object.assign(new Error(`${c}: forced`), { code: c });
  for (const c of ["EPERM", "EACCES", "EBUSY"]) {
    for (const op of ["writeNew", "rename"] as const) {
      it(`${c} from ${op} the first two times: the change commits, nothing else changes`, async () => {
        await withState((s) => { s.timers.keep0001 = timer; });
        const real = io[op] as (...a: unknown[]) => unknown;
        let left = 2;
        (io as Record<string, unknown>)[op] = (...a: unknown[]) => {
          const target = String(a[op === "writeNew" ? 0 : 1]);
          if (left > 0 && (op !== "writeNew" || target.endsWith(".claim"))) { left--; throw busy(c); }
          return real(...a);
        };
        try {
          await withState((s) => { s.timers.next0001 = timer; });
        } finally {
          (io as Record<string, unknown>)[op] = real;
        }
        expect(await ids()).toEqual(["keep0001", "next0001"]);
      });
    }
  }
});

describe("a busy removal of an old revision", () => {
  it("never fails the change, and a later change removes the revision", async () => {
    for (let i = 0; i < 7; i++) await withState((s) => { s.timers[`seed000${i}`] = timer; });
    const real = io.unlink;
    io.unlink = (p) => { if (/state\.r\d+\.json$/.test(String(p))) throw Object.assign(new Error("EBUSY: forced"), { code: "EBUSY" }); real(p); };
    try {
      await withState((s) => { s.timers.during01 = timer; }); // removal fails inside this change: the change still commits
    } finally {
      io.unlink = real;
    }
    expect((await ids()).includes("during01")).toBe(true);
    const crowded = listRevs(tmp).length;
    expect(crowded).toBeGreaterThan(5);
    await withState((s) => { s.timers.after001 = timer; });
    expect(listRevs(tmp).length).toBeLessThan(crowded); // the revisions that were busy are removed now
    expect(listRevs(tmp).length).toBeLessThanOrEqual(6);
  });
});

describe("first start and upgrade", () => {
  it("a revision of a newer format is refused with a clear message and stays unchanged", async () => {
    writeFileSync(join(tmp, "state.r1.json"), JSON.stringify({ format: 2, timers: {}, revision: { n: 1, id: "f".repeat(24), parent: "", pid: 1 } }));
    await expect(withState((s) => { s.timers.new00001 = timer; })).rejects.toThrow(/format 2.*update time-mcp/);
    expect(listRevs(tmp)).toEqual([1]);
  });

  it("unknown top-level keys of a revision are kept", async () => {
    await withState((s) => { s.timers.a0000001 = timer; });
    const head = readHead(tmp);
    writeFileSync(join(tmp, "state.r2.json"), JSON.stringify({ ...head?.doc, future: { x: 1 }, revision: { n: 2, id: "e".repeat(24), parent: head?.id, pid: 1 } }));
    await withState((s) => { s.timers.b0000001 = timer; });
    expect(readHead(tmp)?.doc.future).toEqual({ x: 1 });
  });

  it("leftovers of the earlier lock format (state.json with a revision field, state.json.lock) break nothing", async () => {
    writeFileSync(join(tmp, "state.json"), JSON.stringify({ revision: 7, timers: { old00001: timer }, stopwatches: {}, alarms: {} }));
    writeFileSync(join(tmp, "state.json.lock"), "12345");
    await withState((s) => { s.timers.new00001 = timer; });
    expect(await ids()).toEqual(["new00001", "old00001"]);
  });
});

describe("state.json damaged while two processes read it", () => {
  it("a corrupt state.json that another process already moved aside does not fail the change", async () => {
    writeFileSync(join(tmp, "state.json"), "{not json");
    await withState((s) => { s.timers.a0000001 = timer; });
    expect(await ids()).toEqual(["a0000001"]);
    expect(existsSync(join(tmp, "state.json"))).toBe(true);
  });
});
