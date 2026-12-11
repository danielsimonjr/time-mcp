// Child process for the multi-process tests (not a test file itself).
// Usage: bun tests/fixtures/tool-child.ts <tool> <json arguments>
// Calls one tool handler and prints its result. TIME_MCP_STATE_DIR comes from the parent.
import { HANDLERS } from "../../src/tools.ts";

const [tool, args] = process.argv.slice(2);
const handler = HANDLERS[tool];
if (!handler) throw new Error(`no tool ${tool}`);
process.stdout.write(await handler(JSON.parse(args)));
