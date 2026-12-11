// Fault injection for a process under test: node --import <this file> <script>.
// FAULT_SPEC is a JSON array of rules: { fn, code?, ms?, flags?, match? }.
//   fn     the fs function to patch (openSync, readFileSync, renameSync, ...)
//   code   throw an error with this errno code (EACCES, EROFS, ENOSPC, ...)
//   ms     wait this long before the call (a slow disk)
//   flags  the rule applies to openSync calls with these flags only
//   match  the rule applies to paths that match this regular expression
// Only paths below FAULT_DIR are touched.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const rules = JSON.parse(process.env.FAULT_SPEC ?? "[]");
const dir = process.env.FAULT_DIR ?? "";
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

for (const fn of new Set(rules.map((r) => r.fn))) {
  const real = fs[fn];
  fs[fn] = (...args) => {
    const path = String(args[0]);
    for (const r of rules) {
      if (r.fn !== fn || !path.startsWith(dir)) continue;
      if (r.flags && args[1] !== r.flags) continue;
      if (r.match && !new RegExp(r.match).test(path)) continue;
      if (r.ms) sleep(r.ms);
      if (r.code) {
        const err = new Error(`${r.code}: injected fault, ${fn} '${path}'`);
        err.code = r.code;
        throw err;
      }
    }
    return real(...args);
  };
}
syncBuiltinESMExports();
