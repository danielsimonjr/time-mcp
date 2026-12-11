import { McpServer, ProtocolError, ProtocolErrorCode, fromJsonSchema, type JsonSchemaType } from "@modelcontextprotocol/server";
import { HANDLERS, TOOLS } from "./tools.js";
import { printable, sanitizeText } from "./text.js";
import { PKG_VERSION } from "./version.js";

type SdkHandler = (request: { params?: { name?: unknown } }, ctx: unknown) => Promise<unknown>;

/** The text of an error result, cleaned: an SDK message (a validation error) can repeat what the caller sent. */
function cleanErrorResult(result: unknown): unknown {
  const r = result as { isError?: boolean; content?: Array<{ type?: string; text?: unknown }> } | null;
  if (!r?.isError || !Array.isArray(r.content)) return result;
  return { ...r, content: r.content.map((c) => (c.type === "text" && typeof c.text === "string" ? { ...c, text: sanitizeText(c.text) } : c)) };
}

/**
 * The SDK answers `tools/call` itself: an unknown name gets "Tool <name> not found" with the raw name,
 * and an input that fails validation gets an error that can repeat the input. This wraps the SDK handler:
 * a name that is not a tool of this server is answered here with the cleaned name, and the text of an
 * error result is cleaned. When the SDK keeps its handler somewhere else, the SDK answers as before and
 * a test fails.
 */
function cleanProtocolErrors(server: McpServer): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, SdkHandler> })._requestHandlers;
  const sdkCall = handlers?.get("tools/call");
  if (!handlers || !sdkCall) return;
  const names = new Set(TOOLS.map((t) => t.name));
  handlers.set("tools/call", async (request, ctx) => {
    const name = request?.params?.name;
    if (typeof name !== "string" || !names.has(name)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${printable(String(name))} not found`);
    }
    return cleanErrorResult(await sdkCall(request, ctx));
  });
}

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
          // sanitizeText, not printable: a message of this program can be longer than a label.
          // The engine and library messages in it (a JSON parse error quotes the file) are cleaned where they are built.
          const msg = sanitizeText(err instanceof Error ? err.message : String(err));
          process.stderr.write(`time-mcp: handler '${tool.name}' threw: ${msg}\n`);
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ status: "error", error: msg }) }],
            isError: true,
          };
        }
      },
    );
  }
  cleanProtocolErrors(server);

  return server;
}
