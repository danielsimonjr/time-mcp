// The notify hook (the shipped bundle) must never block a prompt: for a missing or
// unreadable folder, a damaged revision and a state of a newer format it exits 0 within a
// short time. It prints nothing unless it can announce, and it never overwrites a file.
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BUNDLE = resolve(import.meta.dir, "..", "plugin", "bundle", "notify-hook.mjs");
let root: string;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "time-mcp-refuse-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const due = { label: "tea", started_at: "2020-01-01T00:00:00.000Z", expires_at: "2020-01-01T00:05:00.000Z", cancelled_at: null };
const revision = (n: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ timers: { tea00001: due }, stopwatches: {}, alarms: {}, ...extra, revision: { n, id: "a".repeat(24), parent: "", pid: 1 } });

function hook(dir: string) {
  const t0 = performance.now();
  const r = spawnSync("node", [BUNDLE], { env: { ...process.env, TIME_MCP_STATE_DIR: dir }, input: "{}", encoding: "utf8", timeout: 20_000 });
  return { status: r.status, stdout: r.stdout, ms: performance.now() - t0 };
}
const listing = (dir: string) => readdirSync(dir).sort();

describe("the hook never blocks a prompt", () => {
  it("a folder that does not exist: exit 0, no output, the folder is not created", () => {
    const dir = join(root, "missing");
    const r = hook(dir);
    expect({ status: r.status, stdout: r.stdout, created: existsSync(dir) }).toEqual({ status: 0, stdout: "", created: false });
    expect(r.ms).toBeLessThan(5000);
  });

  it("a state 'folder' that is a regular file: exit 0, no output, the file is unchanged", () => {
    const file = join(root, "afile");
    writeFileSync(file, "not a folder");
    const r = hook(file);
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "" });
    expect(readFileSync(file, "utf8")).toBe("not a folder");
  });

  it("a state of a newer format: exit 0, no output, nothing is written", () => {
    const dir = join(root, "newer");
    mkdirSync(dir);
    writeFileSync(join(dir, "state.r1.json"), revision(1, { format: 2 }));
    const before = listing(dir);
    const r = hook(dir);
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "" });
    expect(listing(dir)).toEqual(before);
    expect(JSON.parse(readFileSync(join(dir, "state.r1.json"), "utf8")).format).toBe(2);
  });

  it("a damaged newest revision: exit 0; the damaged file is kept aside and the older state is announced", () => {
    const dir = join(root, "damaged");
    mkdirSync(dir);
    writeFileSync(join(dir, "state.r2.json"), revision(2));
    writeFileSync(join(dir, "state.r3.json"), '{"timers": {"tea00001": ');
    const r = hook(dir);
    expect(r.status).toBe(0);
    expect(r.ms).toBeLessThan(5000);
    expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toContain("(tea00001) expired");
    expect(listing(dir).some((n) => n.startsWith("state.r3.json.damaged-"))).toBe(true);
  });
});
