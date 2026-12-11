// Deterministic interleavings. Writer A is a child process that stops at a
// pause point (TIME_MCP_TEST_PAUSE). Writer B then completes a whole change.
// A then resumes, or is killed by its pid.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadState, withState } from "../src/state.js";

const CHILD = resolve(import.meta.dir, "fixtures", "writer-child.ts");
const LIMIT_MS = 20_000;
let tmp: string;
let signals: string;
const savedDir = process.env.TIME_MCP_STATE_DIR;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-inter-"));
  signals = mkdtempSync(join(tmpdir(), "time-mcp-signal-"));
  process.env.TIME_MCP_STATE_DIR = tmp;
});

afterEach(() => {
  if (savedDir === undefined) delete process.env.TIME_MCP_STATE_DIR;
  else process.env.TIME_MCP_STATE_DIR = savedDir;
  rmSync(tmp, { recursive: true, force: true });
  rmSync(signals, { recursive: true, force: true });
});

const timer = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };

function startA(point: string, extra: Record<string, string> = {}, tag = "a"): { child: ChildProcess; done: Promise<number | null>; flag: string } {
  const flag = join(signals, `${tag}-${point}`);
  const child = spawn(process.execPath, [CHILD, tag, "1"], {
    env: { ...process.env, TIME_MCP_STATE_DIR: tmp, TIME_MCP_TEST_PAUSE: `${point}:${flag}`, ...extra },
    stdio: "ignore",
    timeout: LIMIT_MS,
  });
  const done = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
  return { child, done, flag };
}

async function waitFor(path: string): Promise<void> {
  const until = Date.now() + LIMIT_MS;
  while (!existsSync(path)) {
    if (Date.now() > until) throw new Error(`no ${path}`);
    await Bun.sleep(5);
  }
}

const ids = async () => Object.keys((await loadState()).timers).sort();
// Seeded state: a change from before both writers.
const seed = () => withState((s) => { s.timers.seed0001 = timer; });

{
// "claimed": the writer holds the number's claim and has not renamed its copy yet.
const POINTS = ["read", "temp", "claimed", "renamed", "committed"];
const path = "";
const setPath = () => undefined;

describe(`no partial revision is ever visible${path}`, () => {
  beforeEach(setPath);

  it("while A holds its number and has not finished, no name of a revision above the seed exists", async () => {
    await seed();
    const a = startA("claimed");
    await waitFor(`${a.flag}.at`);
    expect(readdirSync(tmp).filter((f) => /^state\.r\d+\.json$/.test(f))).toEqual(["state.r1.json"]);
    writeFileSync(`${a.flag}.go`, "");
    expect(await a.done).toBe(0);
    expect(await ids()).toEqual(["a-0", "seed0001"]);
  }, LIMIT_MS * 2);
});

describe(`a paused writer never overwrites a change made during its pause${path}`, () => {
  beforeEach(setPath);

  for (const point of POINTS) {
    it(`A pauses after "${point}", B writes, A resumes: both changes stay`, async () => {
      await seed();
      const a = startA(point);
      await waitFor(`${a.flag}.at`);
      const b = withState((s) => { s.timers.b0000001 = timer; });
      // A live claim holds its number until the rename: B waits for A there.
      if (point === "claimed") { await Bun.sleep(200); writeFileSync(`${a.flag}.go`, ""); }
      await b;
      writeFileSync(`${a.flag}.go`, "");
      expect(await a.done).toBe(0);
      expect(await ids()).toEqual(["a-0", "b0000001", "seed0001"]);
    }, LIMIT_MS * 2);
  }
});

describe(`a writer killed at any point blocks nobody and loses nothing committed${path}`, () => {
  beforeEach(setPath);

  for (const point of POINTS) {
    // After the rename, A's revision is committed and must survive; before it, A changed nothing.
    const committed = point === "renamed" || point === "committed";
    it(`A killed after "${point}": the next writer succeeds at once`, async () => {
      await seed();
      const a = startA(point);
      await waitFor(`${a.flag}.at`);
      a.child.kill("SIGKILL");
      await a.done;
      const t0 = Date.now();
      await withState((s) => { s.timers.b0000001 = timer; });
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(await ids()).toEqual(committed ? ["a-0", "b0000001", "seed0001"] : ["b0000001", "seed0001"]);
      // The dead writer's temporary file is removed by the next changes.
      for (let i = 0; i < 6; i++) await withState((s) => { s.timers[`c${i}000000`] = timer; });
      expect(readdirSync(tmp).filter((f) => /^state\.[tm]/.test(f))).toEqual([]);
    }, LIMIT_MS * 2);
  }
});
}

// Invariant: no decision of the store depends on the wall clock or a file time, so two writers
// whose clocks differ by hours behave as if their clocks agreed.
describe("writers whose wall clocks differ by two hours", () => {
  const H2 = String(2 * 3_600_000);
  for (const [aOff, bOff] of [[`-${H2}`, H2], [H2, `-${H2}`]]) {
    for (const bPoint of ["temp", "skipped", "claimed", "renamed", "removal"]) {
      it(`A (clock ${Number(aOff) > 0 ? "+" : "-"}2 h) holds number 2; B (clock ${Number(bOff) > 0 ? "+" : "-"}2 h) pauses after "${bPoint}": both changes stay`, async () => {
        await seed();
        const a = startA("claimed", { TIME_MCP_TEST_CLOCK_OFFSET_MS: aOff });
        await waitFor(`${a.flag}.at`);
        const b = startA(bPoint, { TIME_MCP_TEST_CLOCK_OFFSET_MS: bOff }, "b");
        const until = Date.now() + 1500; // B may wait for A's live claim and never reach its point
        while (!existsSync(`${b.flag}.at`) && Date.now() < until) await Bun.sleep(5);
        writeFileSync(`${a.flag}.go`, "");
        await Bun.sleep(300);
        writeFileSync(`${b.flag}.go`, "");
        expect(await a.done).toBe(0);
        expect(await b.done).toBe(0);
        expect(await ids()).toEqual(["a-0", "b-0", "seed0001"]);
      }, LIMIT_MS * 2);
    }
  }

  it("both clocks step an hour forward and back every 10 ms DURING the pauses: both changes stay", async () => {
    await seed();
    const step = { TIME_MCP_TEST_CLOCK_STEP: "1" };
    const a = startA("claimed", step);
    await waitFor(`${a.flag}.at`);
    const b = startA("skipped", step, "b");
    const until = Date.now() + 1500;
    while (!existsSync(`${b.flag}.at`) && Date.now() < until) await Bun.sleep(5);
    await Bun.sleep(1000); // the clocks step about 100 times while both wait
    writeFileSync(`${a.flag}.go`, "");
    await Bun.sleep(300);
    writeFileSync(`${b.flag}.go`, "");
    expect(await a.done).toBe(0);
    expect(await b.done).toBe(0);
    expect(await ids()).toEqual(["a-0", "b-0", "seed0001"]);
  }, LIMIT_MS * 2);
});

describe("a writer that skips a dead claim", () => {
  it("A skips the dead claim of number 2 and pauses; B takes number 2 and commits; A resumes: both changes stay", async () => {
    await seed();
    const dead = Bun.spawnSync([process.execPath, "-e", "0"]).pid;
    writeFileSync(join(tmp, "state.r2.claim"), String(dead));
    const a = startA("skipped");
    await waitFor(`${a.flag}.at`);
    rmSync(join(tmp, "state.r2.claim")); // the dead claim goes (as removal or a loser's cleanup does)
    await withState((s) => { s.timers.b0000001 = timer; }); // takes and commits number 2
    writeFileSync(`${a.flag}.go`, "");
    expect(await a.done).toBe(0);
    expect(await ids()).toEqual(["a-0", "b0000001", "seed0001"]);
  }, LIMIT_MS * 2);
});

// Invariant (the only guard of the rename, which replaces an existing name): only the holder of a
// claim renames to its number; a claim is removed only after its revision is gone; a number whose
// revision exists is never claimed again.
describe("the rename never replaces a committed revision", () => {
  it("a number that has a revision is never claimed again: A read the seed and pauses; B commits number 2; A resumes", async () => {
    await seed();
    const a = startA("temp");
    await waitFor(`${a.flag}.at`);
    await withState((s) => { s.timers.b0000001 = timer; });
    writeFileSync(`${a.flag}.go`, "");
    expect(await a.done).toBe(0);
    expect(await ids()).toEqual(["a-0", "b0000001", "seed0001"]);
  }, LIMIT_MS * 2);

  it("a late writer holds the claim of a freed number; removal takes that claim; A renames late and loses", async () => {
    await seed();
    const a = startA("temp+claimed", {}, "a");
    const af = (p: string) => `${join(signals, "a-temp+claimed")}-${p}`;
    await waitFor(`${af("temp")}.at`); // A read revision 1
    for (let i = 0; i < 8; i++) await withState((s) => { s.timers[`b${i}000000`] = timer; }); // numbers 2..9; 2..4 removed
    writeFileSync(`${af("temp")}.go`, "");
    await waitFor(`${af("claimed")}.at`); // A holds the claim of the freed number 2
    for (let i = 8; i < 12; i++) await withState((s) => { s.timers[`b${i}000000`] = timer; }); // removal may take A's claim
    writeFileSync(`${af("claimed")}.go`, "");
    expect(await a.done).toBe(0);
    const want = ["a-0", "seed0001", ...Array.from({ length: 12 }, (_, i) => `b${i}000000`)].sort();
    expect(await ids()).toEqual(want);
  }, LIMIT_MS * 2);
});
