// Child process for the multi-process tests (not a test file itself).
// Usage: bun tests/fixtures/writer-child.ts <tag> <count>
// Adds <count> timers through withState. TIME_MCP_STATE_DIR comes from the parent.
import { roundsLost, withState } from "../../src/state.ts";

// TIME_MCP_TEST_CLOCK_STEP=1: the wall clock steps one hour forward and back every 10 ms.
if (process.env.TIME_MCP_TEST_CLOCK_STEP === "1") {
  const real = Date.now.bind(Date);
  Date.now = () => real() + (Math.floor(real() / 10) % 2 ? 3_600_000 : -3_600_000);
}

// TIME_MCP_TEST_CLOCK_OFFSET_MS=<ms>: the wall clock is that far off (forward or back).
const offset = Number(process.env.TIME_MCP_TEST_CLOCK_OFFSET_MS ?? 0);
if (offset) {
  const real = Date.now.bind(Date);
  Date.now = () => real() + offset;
}

const tag = process.argv[2];
const count = Number(process.argv[3]);
// A step that sees its own change already in the state means that a committed change was
// reported as lost and applied again: exit 3 (the stress counts it as a failure).
let selfSeen = 0;
// On a failed change, stderr names how many changes were committed before it and how long the
// failed one waited: "COMMITTED <k> WAITED <ms>", then the error.
let current = 0;
let started = 0;
process.on("uncaughtException", (err) => {
  process.stderr.write(`COMMITTED ${current} WAITED ${(performance.now() - started).toFixed(0)}\n${err.stack ?? err}\n`);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  process.stderr.write(`COMMITTED ${current} WAITED ${(performance.now() - started).toFixed(0)}\n${(err as Error).stack ?? err}\n`);
  process.exit(1);
});
for (let i = 0; i < count; i++) {
  current = i;
  started = performance.now();
  await withState((s) => {
    if (Object.hasOwn(s.timers, `${tag}-${i}`)) selfSeen++;
    s.timers[`${tag}-${i}`] = {
      label: null,
      started_at: "2030-01-01T00:00:00.000Z",
      expires_at: "2030-01-01T00:05:00.000Z",
      cancelled_at: null,
    };
  });
}
if (selfSeen > 0) {
  process.stderr.write(`SELF-SEEN ${tag}: ${selfSeen}\n`);
  process.exit(3);
}
process.stderr.write(`ROUNDS ${roundsLost.join(",")}\n`);
