// The SDK answers `tools/call` itself. The server wraps that handler so that an unknown tool name and
// an error result are cleaned like every other text that a caller sent (src/server.ts).
import { describe, it, expect } from "bun:test";
import { buildServer } from "../src/server.js";

type Call = (request: { method: string; params: Record<string, unknown> }, ctx: unknown) => Promise<{ isError?: boolean; content?: Array<{ text: string }> }>;
const toolsCall = (): Call => {
  const handlers = (buildServer().server as unknown as { _requestHandlers: Map<string, Call> })._requestHandlers;
  const handler = handlers.get("tools/call");
  if (!handler) throw new Error("the SDK keeps no tools/call handler where the server looks: update src/server.ts");
  return handler;
};
// A stand-in for the context that the SDK hands to a handler; the SDK reads only what a handler of this server needs.
const CTX = { mcpReq: { requestState: () => undefined, id: 1, signal: new AbortController().signal } };
const unsafe = (text: string) => /\u{202E}|[\u{E0000}-\u{E007F}]|\u{AD}|\u{FE00}/u.test(text);

describe("protocol-level errors are cleaned", () => {
  it("an unknown tool name is answered with the cleaned name", async () => {
    const error = await toolsCall()({ method: "tools/call", params: { name: "x\u{E0041}\u{202E}y\n", arguments: {} } }, CTX).then(() => null, (e: Error) => e);
    expect(error?.message).toBe("Tool x  y  not found");
  });

  it("a name of an Object.prototype member is not found", async () => {
    for (const name of ["toString", "__proto__", "constructor"]) {
      await expect(toolsCall()({ method: "tools/call", params: { name, arguments: {} } }, CTX)).rejects.toThrow(`Tool ${name} not found`);
    }
  });

  it("a name that is not text is not found", async () => {
    await expect(toolsCall()({ method: "tools/call", params: { name: 5, arguments: {} } }, CTX)).rejects.toThrow("Tool 5 not found");
  });

  it("the error of an input that fails validation holds no unsafe code point", async () => {
    const r = await toolsCall()({ method: "tools/call", params: { name: "timer_list", arguments: { ["bad\u{E0041}\u{202E}"]: 1, other: "\u{AD}" } } }, CTX);
    expect(r.isError).toBe(true);
    expect(unsafe(r.content?.[0].text ?? "")).toBe(false);
  });

  it("a valid call still answers", async () => {
    const r = await toolsCall()({ method: "tools/call", params: { name: "get_current_time", arguments: { timezone: "UTC" } } }, CTX);
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(r.content?.[0].text ?? "{}").status).toBe("ok");
  });
});
