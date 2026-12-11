import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CHILD = resolve(import.meta.dir, "fixtures", "writer-child.ts");
const CHILD_TIMEOUT_MS = 60_000;

let tmp: string;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ["TIME_MCP_STATE_DIR", "TIME_MCP_LOCK_TIMEOUT_MS", "TIME_MCP_LOCK_STALE_MS"];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-multi-"));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.TIME_MCP_STATE_DIR = tmp;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(tmp, { recursive: true, force: true });
});

/** Resolves to "exit <code>", with the child's stderr appended when the code is not 0. */
function runChild(tag: string, count: number): Promise<string> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CHILD, tag, String(count)], {
      env: { ...process.env, TIME_MCP_STATE_DIR: tmp },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: CHILD_TIMEOUT_MS,
    });
    let err = "";
    child.stderr.on("data", (d) => { err += String(d); });
    child.on("close", (code) => done(code === 0 ? "exit 0" : `exit ${code}: ${err}`));
  });
}

describe("D3: changes of separate processes are never lost", () => {
  it("two processes that add 60 timers each save all 120", async () => {
    const codes = await Promise.all([runChild("a", 60), runChild("b", 60)]);
    expect(codes).toEqual(["exit 0", "exit 0"]);
    const onDisk = JSON.parse(readFileSync(join(tmp, "state.json"), "utf8"));
    expect(Object.keys(onDisk.timers)).toHaveLength(120);
  }, CHILD_TIMEOUT_MS * 2);
});
