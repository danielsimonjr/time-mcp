// Child process for the multi-process tests (not a test file itself).
// Usage: bun tests/fixtures/writer-child.ts <tag> <count>
// Adds <count> timers through withState. TIME_MCP_STATE_DIR comes from the parent.
import { withState } from "../../src/state.ts";

// TIME_MCP_TEST_CLOCK_STEP=1: the wall clock steps one hour forward and back every 10 ms.
if (process.env.TIME_MCP_TEST_CLOCK_STEP === "1") {
  const real = Date.now.bind(Date);
  Date.now = () => real() + (Math.floor(real() / 10) % 2 ? 3_600_000 : -3_600_000);
}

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
