// Preloaded before every test file. Points the state folder at a fresh temporary
// folder, so that no test (and no child process that inherits the environment)
// reads or writes the real state folder in the home directory. The folder is
// removed after the last test.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "time-mcp-test-"));
process.env.TIME_MCP_STATE_DIR = dir;
// The child processes of the multi-process tests inherit this: the TIME_MCP_TEST_* switches need it.
process.env.NODE_ENV = "test";
afterAll(() => rmSync(dir, { recursive: true, force: true }));
