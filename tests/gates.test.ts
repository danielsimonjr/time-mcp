// D7: the `gates` script judges the committed bundle against a fresh build. A step that rewrites
// plugin/bundle must not run before that check, or the check compares a fresh build with itself.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const pkg = JSON.parse(readFileSync(resolve(import.meta.dir, "..", "package.json"), "utf8")) as { scripts: Record<string, string> };
const steps = pkg.scripts.gates.split("&&").map((s) => s.trim());

describe("D7: the gates script checks the committed bundle before anything rewrites it", () => {
  it("runs check:bundle-content", () => {
    expect(steps).toContain("bun run check:bundle-content");
  });

  it("runs no step that writes plugin/bundle before it (and the CI order is kept: build, check, test)", () => {
    const check = steps.indexOf("bun run check:bundle-content");
    expect(steps.slice(0, check)).not.toContain("bun run bundle");
    expect(steps.indexOf("bun run build")).toBeLessThan(check);
    expect(steps.indexOf("bun test")).toBeGreaterThan(check);
  });
});
