import { McpServer, fromJsonSchema, type JsonSchemaType } from "@modelcontextprotocol/server";
import { HANDLERS, TOOLS } from "./tools.js";
import { PKG_VERSION } from "./version.js";

/** Build a fresh MCP server instance with all time-mcp tools registered. */
export function buildServer(): McpServer {
  const server = new McpServer(
    { name: "time-mcp", version: PKG_VERSION },
    { capabilities: { tools: {} } },
  );
  // The SDK keeps its tools in a plain object, so a lookup of a name such as
  // 'toString' finds an Object.prototype member and answers "disabled". A map
  // with no prototype makes such a name "not found". When the SDK changes the
  // field, the server keeps the SDK behaviour and a test fails.
  const registry = server as unknown as { _registeredTools?: unknown };
  const current = registry._registeredTools;
  if (current && typeof current === "object" && Object.keys(current).length === 0) {
    registry._registeredTools = Object.create(null);
  }

  for (const tool of TOOLS) {
    const handler = HANDLERS[tool.name];
    const inputSchema = fromJsonSchema(tool.inputSchema as JsonSchemaType);

    server.registerTool(
      tool.name,
      {
        description: tool.description,
        annotations: tool.annotations,
        inputSchema,
      },
      async (args) => {
        try {
          const text = await handler(args ?? {});
          return { content: [{ type: "text" as const, text }] };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          process.stderr.write(`time-mcp: handler '${tool.name}' threw: ${msg}\n`);
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ status: "error", error: msg }) }],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}
