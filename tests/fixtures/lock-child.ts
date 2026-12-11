// Child process for the cross-process lock test (not a test file itself).
// Usage: bun tests/fixtures/lock-child.ts <tag> <count>
// Adds <count> timers through withState. TIME_MCP_STATE_DIR comes from the parent.
import { withState } from "../../src/state.ts";

const tag = process.argv[2];
const count = Number(process.argv[3]);
for (let i = 0; i < count; i++) {
  await withState((s) => {
    s.timers[`${tag}-${i}`] = {
      label: null,
      started_at: "2030-01-01T00:00:00.000Z",
      expires_at: "2030-01-01T00:05:00.000Z",
      cancelled_at: null,
    };
  });
}
