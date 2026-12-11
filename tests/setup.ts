// Preloaded before every test file. Points the state folder at a fresh temporary
// folder, so that no test (and no child process that inherits the environment)
// reads or writes the real state folder in the home directory.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TIME_MCP_STATE_DIR = mkdtempSync(join(tmpdir(), "time-mcp-test-"));
