# Scripts

Helper scripts for this repository. Run each one through its package script, not by hand.

| Script | Purpose | Run as |
|---|---|---|
| `build.mjs` | Bundles `src/` into the committed `plugin/bundle/index.mjs` and `plugin/bundle/notify-hook.mjs` with esbuild, and injects the version from `package.json`. | `bun run bundle` |
| `check-bundle-content.mjs` | Builds every bundle into a temporary folder and fails (exit 1) when a committed bundle differs from the fresh build. Reads `plugin/bundle/` only. | `bun run check:bundle-content` |
| `stress.ts` | Multi-process stress test of the state store. Each writer adds `--count` timers per run; `--kill` kills one writer at a random time; `--clock` steps each writer's wall clock. | `bun scripts/stress.ts --procs 8 --count 50 --runs 30 [--kill] [--clock]` |

`bun run gates` runs typecheck, lint, build, `check:bundle-content` and the tests in one command. After a change of `src/`, run `bun run bundle` and commit the rebuilt bundles.
