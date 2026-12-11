#!/usr/bin/env node
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { buildServer } from "./server.js";

// serveStdio returns a handle, not a promise. Out-of-band errors go to stderr.
serveStdio(buildServer, {
  onerror: (err) => process.stderr.write(`time-mcp: stdio error: ${err.message}\n`),
});
// The banner reports the revision the SDK negotiates; it never hard-codes one.
process.stderr.write(
  `time-mcp: serving on stdio (MCP ${LATEST_PROTOCOL_VERSION} + legacy)\n`,
);
