// Child process for the guard test (not a test file itself).
// Usage: bun tests/fixtures/guard-child.ts   (the parent sets TIME_MCP_STATE_DIR)
// Runs one withState step and prints "done" when it returns.
import { withState } from "../../src/state.ts";

await withState((s) => {
  s.timers.guard001 = { label: null, started_at: "2030-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:05:00.000Z", cancelled_at: null };
});
process.stdout.write("done");
