// A production process ignores the TIME_MCP_TEST_* switches: they count only when NODE_ENV is "test".
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const BUNDLE = resolve(import.meta.dir, "..", "plugin", "bundle", "notify-hook.mjs");
let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "time-mcp-switch-"));
  const due = { label: "tea", started_at: "2030-01-01T00:00:00.000Z", expires_at: new Date(Date.now() - 60_000).toISOString(), cancelled_at: null };
  writeFileSync(join(tmp, "state.json"), JSON.stringify({ timers: { tea00001: due }, stopwatches: {}, alarms: {} }));
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function hook(nodeEnv: string) {
  const flag = join(tmp, "pause");
  const r = spawnSync("node", [BUNDLE], {
    env: { ...process.env, NODE_ENV: nodeEnv, TIME_MCP_STATE_DIR: tmp, TIME_MCP_TEST_PAUSE: `read:${flag}` },
    input: "{}",
    encoding: "utf8",
    timeout: 4000,
  });
  return { r, paused: existsSync(`${flag}.at`) };
}

describe("test switches", () => {
  it("a production process does not stop at a test pause point", () => {
    const { r, paused } = hook("production");
    expect(paused).toBe(false);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("(tea00001) expired");
  }, 20_000);

  it("a process with NODE_ENV=test honours the pause point", () => {
    const { r, paused } = hook("test");
    expect(paused).toBe(true);
    expect(r.status).toBeNull(); // still paused when the timeout stopped it
  }, 20_000);
});
