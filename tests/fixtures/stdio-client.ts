// A minimal MCP client for the shipped bundle: one node child process over stdio,
// newline-delimited JSON-RPC. Used by the contract tests (not a test file itself).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Reply { result?: Record<string, unknown>; error?: { code: number; message: string } }

export class StdioClient {
  private child: ChildProcessWithoutNullStreams;
  private pending = new Map<number, (r: Reply) => void>();
  private nextId = 1;
  private buffer = "";
  stderr = "";
  exitCode: number | null | undefined;

  constructor(bundle: string, env: Record<string, string>) {
    this.child = spawn("node", [bundle], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", (d) => this.onData(String(d)));
    this.child.stderr.on("data", (d) => { this.stderr += String(d); });
    this.child.on("exit", (code) => { this.exitCode = code; });
  }

  private onData(text: string): void {
    this.buffer += text;
    for (let i = this.buffer.indexOf("\n"); i >= 0; i = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as Reply & { id?: number };
      if (msg.id !== undefined) this.pending.get(msg.id)?.(msg);
    }
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<Reply> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${method} within ${timeoutMs} ms`)), timeoutMs);
      this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async initialize(): Promise<void> {
    await this.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "contract-test", version: "1" } });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  }

  /** Close stdin and wait for the process to end by itself. */
  close(timeoutMs = 10_000): Promise<number | null> {
    return new Promise((resolve, reject) => {
      if (this.exitCode !== undefined) return resolve(this.exitCode);
      const timer = setTimeout(() => { this.child.kill(); reject(new Error("the server did not exit after stdin closed")); }, timeoutMs);
      this.child.on("exit", (code) => { clearTimeout(timer); resolve(code); });
      this.child.stdin.end();
    });
  }
}

/** The text of the first content item of a tool result. */
export function textOf(r: Reply): string {
  const content = (r.result ?? {}).content as Array<{ text: string }> | undefined;
  return String(content?.[0]?.text ?? "");
}

/** A digest of a folder: every file name, size and content; "absent" when the folder does not exist. */
export function snapshot(dir: string): string {
  if (!existsSync(dir)) return "absent";
  const h = createHash("sha256");
  for (const name of readdirSync(dir).sort()) h.update(`${name}\0`).update(readFileSync(join(dir, name))).update("\0");
  return h.digest("hex");
}
