// Test-only switches (TIME_MCP_TEST_*). A production process ignores them: a
// value counts only when NODE_ENV is "test". This module imports nothing: the
// notify hook loads it on every prompt.

/** The value of a test switch, or undefined outside a test process. */
export function testSwitch(name: string): string | undefined {
  return process.env.NODE_ENV === "test" ? process.env[name] : undefined;
}
