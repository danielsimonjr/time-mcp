// The contract of every tool, over stdio, against the shipped bundle under node:
// a structured error for every bad call, never a stack trace or a crash, and the
// state folder unchanged by every call that fails.
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StdioClient, snapshot, type Reply } from "./fixtures/stdio-client.js";

const BUNDLE = resolve(import.meta.dir, "..", "plugin", "bundle", "index.mjs");
const KIND_OF: Record<string, string> = { timer_id: "timer", stopwatch_id: "stopwatch", alarm_id: "alarm" };
const REQUIRED: Record<string, string[]> = {
  get_current_time: [], convert_time: ["source_timezone", "time", "target_timezone"],
  timer_start: ["duration"], timer_check: ["timer_id"], timer_list: [], timer_cancel: ["timer_id"],
  stopwatch_start: [], stopwatch_check: ["stopwatch_id"], stopwatch_stop: ["stopwatch_id"], stopwatch_list: [],
  alarm_set: ["when"], alarm_check: ["alarm_id"], alarm_list: [], alarm_cancel: ["alarm_id"],
};
const VALID: Record<string, Record<string, unknown>> = {
  get_current_time: { timezone: "UTC" }, convert_time: { source_timezone: "UTC", time: "12:00", target_timezone: "Asia/Tokyo" },
  timer_start: { duration: "5m", label: "t" }, timer_list: {}, stopwatch_start: { label: "s" }, stopwatch_list: {},
  alarm_set: { when: "in 2 hours", label: "a" }, alarm_list: {},
};
const STRING_FIELDS: Record<string, string[]> = {
  get_current_time: ["timezone"], convert_time: ["source_timezone", "time", "target_timezone"], timer_start: ["duration", "label"],
  stopwatch_start: ["label"], alarm_set: ["when", "label", "timezone"],
};

let dir: string;
let client: StdioClient;
const ids: Record<string, string> = {};

interface Outcome { kind: "ok" | "tool-error" | "rpc-error"; text: string }
async function call(name: string, args: Record<string, unknown>): Promise<Outcome> {
  const r: Reply = await client.request("tools/call", { name, arguments: args });
  if (r.error) return { kind: "rpc-error", text: r.error.message };
  const result = r.result ?? {};
  const text = String((result.content as Array<{ text: string }>)[0].text);
  const bad = result.isError === true || JSON.parse(text).status === "error";
  return { kind: bad ? "tool-error" : "ok", text };
}

/** Pass a bad call: an error, no stack trace, a live process, and the folder unchanged. */
async function expectRefused(label: string, name: string, args: Record<string, unknown>): Promise<void> {
  const before = snapshot(dir);
  const out = await call(name, args);
  expect({ label, kind: out.kind }).not.toEqual({ label, kind: "ok" });
  expect(out.text).not.toMatch(/\n\s+at |node:internal|\.ts:\d+|\.mjs:\d+/);
  expect(client.exitCode).toBeUndefined();
  expect({ label, changed: snapshot(dir) !== before }).toEqual({ label, changed: false });
}

beforeAll(async () => {
  dir = join(mkdtempSync(join(tmpdir(), "time-mcp-contract-")), "state"); // the folder does not exist yet
  client = new StdioClient(BUNDLE, { TIME_MCP_STATE_DIR: dir });
  await client.initialize();
});

afterAll(async () => {
  await client.close().catch(() => {});
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

describe("tools/list", () => {
  it("lists the 14 tools, each with a closed object schema that names its required fields", async () => {
    const r = await client.request("tools/list");
    const tools = r.result?.tools as Array<{ name: string; description: string; inputSchema: { required?: string[]; additionalProperties?: boolean } }>;
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(REQUIRED).sort());
    for (const t of tools) {
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.inputSchema.required ?? []).toEqual(REQUIRED[t.name]);
      expect(t.description.length).toBeGreaterThan(10);
    }
  });
});

describe("every tool: valid input first, then every kind of bad input", () => {
  it("valid input answers ok and creates the records", async () => {
    for (const [name, args] of Object.entries(VALID)) {
      const out = await call(name, args);
      expect({ name, kind: out.kind }).toEqual({ name, kind: "ok" });
      const body = JSON.parse(out.text) as Record<string, string>;
      for (const key of Object.keys(KIND_OF)) if (body[key]) ids[KIND_OF[key]] = body[key];
    }
    expect(Object.keys(ids).sort()).toEqual(["alarm", "stopwatch", "timer"]);
  });

  for (const name of Object.keys(REQUIRED)) {
    it(`${name}: missing field, wrong type, extra field`, async () => {
      for (const field of REQUIRED[name]) {
        const args = { ...(VALID[name] ?? Object.fromEntries(REQUIRED[name].map((f) => [f, "x"]))) };
        delete args[field];
        await expectRefused(`${name} without ${field}`, name, args);
      }
      const base = VALID[name] ?? Object.fromEntries(REQUIRED[name].map((f) => [f, "x"]));
      for (const field of REQUIRED[name]) {
        for (const bad of [123, null, ["x"], { a: 1 }, true]) await expectRefused(`${name}.${field}=${JSON.stringify(bad)}`, name, { ...base, [field]: bad });
      }
      await expectRefused(`${name} with an extra field`, name, { ...base, bogus: 1 });
    });
  }

  for (const [name, [field]] of Object.entries(REQUIRED).filter(([, f]) => f.length === 1 && KIND_OF[f[0]])) {
    it(`${name}: an id that does not exist, an id of the wrong kind, a prototype name, a long string`, async () => {
      const own = KIND_OF[field];
      for (const other of Object.values(KIND_OF).filter((k) => k !== own)) await expectRefused(`${name} with a ${other} id`, name, { [field]: ids[other] });
      for (const id of ["nosuchid", "__proto__", "constructor", "toString", "hasOwnProperty", "", "a b", "x".repeat(10_000)]) {
        await expectRefused(`${name} with id ${JSON.stringify(id.slice(0, 20))}`, name, { [field]: id });
      }
    });
  }

  for (const [name, fields] of Object.entries(STRING_FIELDS)) {
    it(`${name}: a 10000-character string in each string field`, async () => {
      for (const field of fields) {
        for (const bad of [123, null, ["x"], true]) await expectRefused(`${name}.${field}=${JSON.stringify(bad)}`, name, { ...VALID[name], [field]: bad });
        const out = await call(name, { ...VALID[name], [field]: "x".repeat(10_000) });
        expect(out.text).not.toMatch(/\n\s+at |node:internal/);
        expect(client.exitCode).toBeUndefined();
        if (out.kind === "ok") expect(out.text.length).toBeLessThan(2000); // never echoes 10000 characters back
      }
    });
  }
});

describe("the server ends by itself when stdin closes", () => {
  it("exits 0", async () => {
    expect(await client.close()).toBe(0);
  });
});
