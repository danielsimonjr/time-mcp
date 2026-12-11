// Phrases x reference instants x zones, expected by rule (see fixtures/phrase-matrix.ts and the
// README), in this process and in child processes with three other process time zones.
import { describe, it, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PHRASES, REFS, ZONES, runMatrix, type Summary } from "./fixtures/phrase-matrix.ts";

const CHILD = resolve(import.meta.dir, "fixtures", "phrase-matrix.ts");

describe("natural-language times: the matrix", () => {
  const here = runMatrix();

  it(`covers ${PHRASES.length} phrases x ${REFS.length} reference instants x ${ZONES.length} zones`, () => {
    expect(PHRASES.length).toBeGreaterThanOrEqual(25);
    expect(here.cells).toBe(PHRASES.length * REFS.length * ZONES.length);
  });

  it("every cell is the expected instant or the expected error", () => {
    expect(here.failures.slice(0, 40)).toEqual([]);
    expect(here.passed).toBe(here.cells);
    // Every kind of cell occurs: exact instants, DST gaps, unparsable text, and not-in-the-future results.
    for (const kind of Object.keys(here.byKind)) expect(here.byKind[kind]).toBeGreaterThan(0);
  });

  for (const tz of ["America/Los_Angeles", "Asia/Tokyo", "Pacific/Chatham"]) {
    it(`gives the same results with the process time zone ${tz}`, () => {
      const r = spawnSync(process.execPath, [CHILD], { env: { ...process.env, TZ: tz }, encoding: "utf8", timeout: 60_000 });
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout) as Summary;
      expect(out.zone).toBe(tz); // the child really runs in the zone under test
      expect(out.failures.slice(0, 10)).toEqual([]);
      expect({ cells: out.cells, passed: out.passed, byKind: out.byKind }).toEqual({ cells: here.cells, passed: here.passed, byKind: here.byKind });
    }, 90_000);
  }
});
