// README.md against the code: the settings table (D5) and the registration and hook text (D8).
import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTINGS } from "../src/settings.js";

const readme = readFileSync(resolve(import.meta.dir, "..", "README.md"), "utf8");
const flat = readme.replace(/\s+/g, " ");

describe("D5: the README settings table equals the table in src/settings.ts", () => {
  const rows = readme.split("\n").filter((l) => /^\| `TIME_MCP_[A-Z_]+` \|/.test(l)).map((l) => l.split("|").map((c) => c.trim()));

  it("lists every numeric setting once, with its default and range", () => {
    const table = Object.fromEntries(rows.map(([, name, def, range]) => {
      const m = /^(\d+) to (\d+)$/.exec(range);
      return [name.replace(/`/g, ""), { def: Number(def), min: Number(m?.[1]), max: Number(m?.[2]) }];
    }));
    expect(rows).toHaveLength(Object.keys(SETTINGS).length);
    const code = Object.fromEntries(Object.entries(SETTINGS).map(([name, r]) => [name, { def: r.def, min: r.min, max: r.max }]));
    expect(table).toEqual(code);
  });

  it("states one warning rule for every setting", () => {
    expect(flat).not.toContain("the other settings do not");
    expect(flat).toContain("Every numeric setting writes one warning to stderr");
  });
});

describe("D8: the registration and hook text match the code", () => {
  it("does not name a registration path that Claude Code does not read", () => {
    expect(flat).not.toContain("local-marketplace/mcp-host");
  });

  it("registers the committed bundle, not dist/ (dist/ needs node_modules)", () => {
    const section = flat.slice(flat.indexOf("## Register with Claude Code"), flat.indexOf("## Notification hook"));
    expect(section).toContain("plugin/bundle/index.mjs");
    expect(section).not.toContain("dist/index.js");
  });

  it("says that the hook reads the highest revision, and that state.json is a copy", () => {
    const section = flat.slice(flat.indexOf("## Notification hook"), flat.indexOf("## Development"));
    expect(section).not.toContain("the hook reads `~/.time-mcp/state.json`");
    expect(section).toContain("highest revision");
    expect(section).toContain("`TIME_MCP_STATE_DIR`");
  });
});

describe("the newer-format text matches the code", () => {
  it("says that the tools answer with one message and that the hook prints nothing", () => {
    expect(flat).toContain("Every tool answers with one message");
    expect(flat).toContain("The hook prints nothing and exits 0");
    expect(flat).not.toContain("by every tool and by the hook with one message");
  });
});

describe("the README states the cut rule of printable", () => {
  it("names the grapheme boundary, the limit and the oversized grapheme", () => {
    expect(flat).toContain("cut at the last grapheme boundary that leaves at most 200 characters, and ends with `...`");
    expect(flat).toContain("A first grapheme above 200 characters is dropped, and the result is `...`");
  });
});
