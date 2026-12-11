import { describe, it, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { CASES } from "./fixtures/tz-cases.ts";

// bun test runs in UTC, so the process time zone is varied in child processes.
const CHILD = resolve(import.meta.dir, "fixtures", "tz-cases.ts");
const ZONES = ["UTC", "Asia/Tokyo", "America/Chicago", "Asia/Kolkata", "America/Los_Angeles", "America/St_Johns", "Pacific/Chatham"];
const expected = CASES.map((c) => c[3]);

describe("D1: alarm times do not depend on the process time zone", () => {
  for (const tz of ZONES) {
    it(`gives the same instants under TZ=${tz}`, () => {
      const r = spawnSync(process.execPath, [CHILD], {
        env: { ...process.env, TZ: tz },
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout) as { zone: string; results: string[] };
      // Precondition: the child really runs in the zone under test.
      expect(out.zone === tz || (tz === "Asia/Kolkata" && out.zone === "Asia/Calcutta")).toBe(true);
      expect(out.results).toEqual(expected);
    });
  }
});
