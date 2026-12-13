# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`renovate.json`: self-hosted Renovate config for dev dependencies only.** Renovate opens dependency-update pull requests for the bun-managed root, which Dependabot cannot update. This repository commits a build bundle that Renovate cannot rebuild, so runtime, optional and peer dependencies, the `overrides` and `resolutions` pins, and the lock file stay with a human: those dependency types are disabled and lock file maintenance is off. The bundler and the dev dependencies that the source imports (`esbuild`) are also left to a human. A security alert on a runtime dependency opens no pull request. The config sets no day or hour limit: the start time of the Renovate run is the only schedule. At most one pull request is open, and at most one new pull request opens per hour. Non-major `devDependencies` updates form one group. The `github-actions` manager is off (Dependabot owns it), and `engines` and `packageManager` are never bumped.

### Security

- Lockfile refresh clears the high and critical advisories reported by `bun audit` (@modelcontextprotocol/server 2.0.0 to 2.3.0, zod 4.5.4 to 4.6.6). No dependency range and no source file changed; the committed plugin bundle is rebuilt from the updated lockfile.

## [0.6.1] - 2026-12-11

### Fixed

- **The cut of a long text ends at a grapheme boundary.** A text of more than 200 code points was cut at the 200th code point, after the cleaner had kept the zero-width joiner (U+200D) or the variation selector (U+FE0F) of an emoji sequence. The result could end with a joiner or a selector before the `...`, or with half of a sequence (a family, a keycap, a flag, a skin tone, a letter with its marks). The cut now takes the last grapheme boundary that leaves at most 200 code points. A first grapheme of more than 200 code points is dropped, and the result is `...`. This applies to every tool result, the hook output and the log lines.

## [0.6.0] - 2026-12-11

### Security

- **Every tool result cleans the text that it prints.** The read tools printed a label from the state file as it was written. Tag characters (U+E0000 to U+E007F), bidi controls, variation selectors, the soft hyphen and a label above 200 characters reached `timer_list`, `timer_check`, `timer_cancel`, `stopwatch_*` and `alarm_*`. A label that another program or a person wrote into the state file could hide text from a reader and show it to a model. One function now cleans each label and each id of a record, and each id, time zone, duration and time that a caller typed and that an error message repeats. The set of code points comes from Unicode properties (`Default_Ignorable_Code_Point`, `Cc`, `Cf`, `Cs`, `Co`, `Cn`, `Zl`, `Zp`), not from a table, so code points that a table missed (U+2065, U+206A to U+206F, U+FFF0 to U+FFF8, U+E0080 to U+E0FFF and others) and lone surrogates become a space too; U+200D and U+FE0F stay only inside an emoji sequence. The server answers an unknown tool name with the cleaned name and cleans the text of every error result. A JSON parse message that quotes the state file, and the text of a bad setting, are cleaned on stderr. The state file keeps its text unchanged.
- **Record ids can no longer reach `Object.prototype`.** Ids such as `__proto__`, `constructor` and `toString` made `timer_cancel`, `stopwatch_stop` and `alarm_cancel` write onto `Object.prototype`, and made the check tools answer `ok` for records that do not exist. Record maps now have no prototype (also after a load), every lookup is an own-key test, and an id must match `[A-Za-z0-9_-]{1,64}` and must not name an `Object.prototype` member. Such ids now give "not found".
- **Labels cannot forge notification lines.** The notify hook printed labels unescaped into `additionalContext`. Start tools now replace control characters, line and paragraph separators, bidi controls and invisible characters (zero-width space, marks, word joiner, byte order mark) with a space, and refuse a label above 200 code points. The hook cleans labels and ids again when it prints them, and prints at most `TIME_MCP_HOOK_MAX_LINES` records per prompt (default 20) plus one line that counts the others.
- **`tools/call` with the name `toString`, `__proto__` or `constructor` answers "not found".** The MCP SDK found an `Object.prototype` member and answered "Tool toString disabled".

### Fixed

- **The list and check tools show the retention view.** They showed every settled record that no change had removed yet, also one older than `TIME_MCP_RETENTION_DAYS`. They now apply the rule of the next change to the state that they read, without a write: a settled record that the next change would remove is not shown, and a check of it answers "not found".
- **Unknown keys of a valid record are kept.** The record schema dropped every key that it does not name when a change saved the state. A field of a newer version is now kept in the record, and no tool result shows it.
- **A `state.json` of a newer format is refused.** A `state.json` without a revision mark and with `format: 2` was read, and the next change saved it as `format: 1`. A newer format is now refused wherever it comes from, before anything else is judged: every tool answers with one message, the hook prints nothing and exits 0, and nothing is written. A `format` that is not a number (`"2"`, `true`, `[2]`) is refused too, and so is a newer revision whose revision mark this version cannot read; a writer renamed that revision aside as damaged and wrote over it before. The file is not moved aside as a corrupt file.
- **One rule for every numeric setting.** `TIME_MCP_MAX_STATE_BYTES` and the two timeout settings wrote a warning for a bad value, and the other settings did not. Every numeric setting now writes one warning to stderr for each distinct bad text. One table in `src/settings.ts` holds each default and range, and the README table repeats it. A test compares the two.
- **One deadline for the whole change.** A change that lost its race until `TIME_MCP_LOCK_TIMEOUT_MS` was tried again with a second full bound, so it took about twice that time (864 ms for a bound of 300 ms). The deadline is now set once, when the call arrives, and every attempt, wait and step reads it. A call that waited in the queue of its process until the deadline passed fails without running (five concurrent calls took 348 to 1585 ms for a bound of 300 ms). A wait between attempts is at most one eighth of the time that is left, so a tight bound keeps its last attempts: over 900 changes of 6 processes, a bound of 600 ms failed 0 times where the first form of this fix failed 14 times, and the old second try with a bound of 300 ms failed 7 times. No wait runs past the deadline, and no new phase of a commit starts after it. A change that gave up is not tried again.
- **`bun run gates` checks the committed bundle before anything rewrites it.** The script rebuilt the bundles and then compared the new build with the new build, so a stale committed bundle passed. The script no longer rebuilds: a stale committed bundle fails the gate, as it does in CI.
- **README: registration, hook and settings text.** The registration example named a path that Claude Code does not read and the build in `dist/`, and the hook section said that the hook reads `state.json`. The text now registers `plugin/bundle/index.mjs`, and says that the hook reads the highest revision.
- **Alarm times do not depend on the process time zone.** Natural-language times (`in 2 hours`, `5pm tomorrow`) shifted by the offset between the system zone and the alarm zone. They are now read against the current instant and the alarm zone's offset; a wall-clock result uses the offset of its own date. A lowercase `z` suffix is read as UTC.
- **No data loss on a read error.** Only a missing state file means an empty state. Any other read error fails the tool call with a clear message and writes nothing. Transient sharing errors are retried for about 1.3 s first.
- **No lost updates between processes, and no lock.** Each change of the server or the notify hook is a new revision file `state.r<N>.json`. A writer takes number N+1 by an exclusive create of `state.r<N+1>.claim`, then renames a complete, flushed copy to the revision name (one path on every file system); a writer that loses reads the new state and applies its change again, for at most `TIME_MCP_LOCK_TIMEOUT_MS` (default 5000; the hook uses `TIME_MCP_HOOK_TIMEOUT_MS`, default 1000, and on give-up leaves its records due). A commit test finds a writer that took a number freed by the removal of old revisions. No lease, guard file or clock decides safety, and a killed writer blocks nobody; its temporary file is removed once its process is gone. `state.json` is a copy for older versions; a copy written by 0.5.0 (no revision mark) is merged into the next change. `TIME_MCP_LOCK_STALE_MS` is ignored. With nothing due, the hook reads one revision and loads neither luxon nor zod; it reads only zoned ISO times itself and leaves any other form to the full step. A claim is removed only after its revision and a number with a revision is never claimed again, so the rename never replaces a revision; a partial revision is never visible and a killed writer never blocks; a dead or old claim is skipped. A revision that does not parse (a crash of the computer; each revision file is now flushed before it gets its name, `TIME_MCP_FSYNC=0` turns that off) is renamed to `state.r<N>.json.damaged-<id>` and changes go on from the newest revision that parses. Revision file names with a leading zero are ignored. A revision of a newer `format` is refused. Removal of old revisions waits for an unfinished writer for at most 64 revisions and 2 minutes. No decision of the store reads the wall clock or a file time; EPERM, EACCES and EBUSY mean "look again". A change that loses its race backs off longer after each loss (at most 100 ms); after 3 losses in a row it asks for the turn, which others honour for at most 250 ms; the error of a change that gives up says that nothing changed and the call is safe to repeat.
- **`in 2 hours`, `in an hour`, `2 weeks from now` are counted from the current instant.** Durations in words gave a result one hour off for some pairs of process zone and alarm zone.
- **A state file with a byte order mark is read.** A mutating tool moved it aside as corrupt before.
- **Valid JSON of the wrong shape is backed up like a corrupt file.** A save replaced a file such as `[]` or `{"timers":"x"}` with no backup.
- **Unknown top-level keys in the state file are kept** on save (they were dropped).
- **Malformed records are kept.** A record that fails validation is not shown, is named on stderr, and is written back unchanged on the next save.
- **Timestamps are validated on load.** A record with a timestamp that is not ISO 8601 is handled as a malformed record. The hook no longer prints `NaNd ago`.
- **A blank `TIME_MCP_STATE_DIR` counts as absent.** Every mutating tool threw `ENOENT` before.
- **No stray files.** A failed save removes its temporary file (no `.tmp.failed` files). Read-only tools no longer rename a corrupt state file; the next change moves it to `state.json.corrupted.<timestamp>`.
- **The notify hook runs when started through a symlink.** The entry guard now compares real paths. The hook also waits for its output to flush before it exits.
- **Docs match the code.** README names oxlint and protocol revision 2025-11-25; the skill names `plugin/skills/time/` and the `convert_time(source_timezone, time, target_timezone)` order. Stale comments are gone.

### Changed

- **The state file is bounded, and a live record is never removed.** Each change removes records that settled (cancelled, announced by the hook, or stopped) more than `TIME_MCP_RETENTION_DAYS` (default 30) ago. A running timer or stopwatch, a pending alarm and a due record that nobody announced never age out, and the hook announces a due record of any age. A record ages against the earlier of the clock and the newest time written in the state, so a clock set ahead for one call removes nothing early. A start tool refuses a new record above `TIME_MCP_MAX_RECORDS` (default 10000) valid records, names the live and settled counts, and removes nothing.
- **A folder that refuses writes gives one clear message, and a slow disk honours the time bound.** A read-only folder or a full disk showed the raw error with the name of a temporary file. A changing tool now says `Cannot write to the state folder <folder> (<code>); nothing was changed`. A change or hook run whose bound has passed no longer starts its next step: under a disk that took 400 ms for each create, a hook with a bound of 300 ms ran 2.1 s and still committed; it now ends in under 1 s and leaves the record due. The error for a change that gave up says that other processes or a slow disk are the cause.
- **One rule for every bare time of day, and weekday phrases use the next occurrence.** `5pm`, `noon`, `midnight`, `tonight` and `this evening` give their next occurrence: today when it is after the current instant, else tomorrow (`tonight` gave a time in the past, and `noon` asked at exactly 12:00 gave the current instant). `friday 14:00` asked on a Friday gave next week before 14:00 in some zones and a time in the past after 14:00; it now gives today before 14:00 and in 7 days after.
- **A clock set ahead no longer silences an alarm.** A notification time after the current instant does not count as an announcement: the hook announced a pending alarm early when its clock was a year ahead and never again at the real time. It now announces the record again when it is due by the right clock.
- **A change at 10,000 records takes about 70 ms, not 180 ms.** A record that passed validation is not validated again, and a copy of `state.json` that equals the revision is not parsed again.
- **The hook output is marked as data and bounded in bytes.** The output starts with one line that says the records are data, not instructions. A label is printed as a JSON string, so it cannot close its own quotes. Tag characters (U+E0000 to U+E007F), variation selectors, the soft hyphen, filler characters and interlinear annotation controls now become a space as well. The hook prints at most `TIME_MCP_HOOK_MAX_BYTES` bytes of record lines (default 4096), also when `TIME_MCP_HOOK_MAX_LINES` is 1000; the others are counted and stay due.
- **A state file above `TIME_MCP_MAX_STATE_BYTES` is refused before it is read.** The default is 32 MiB. A file of 200 MB was read whole, was shown as an empty state, and a changing tool moved it aside as corrupt. Now every tool fails with a message that names the file, its size and the limit, and writes nothing; the hook prints nothing and exits 0.
- **One rule for numeric settings.** A decimal number is held to the range of its setting and rounded down when the setting is a whole number; blank, text, a hexadecimal form, zero and a negative number give the default. `0x10` was accepted before; a number below 1 gave the default for the retention settings and now gives 1.
- **Durations above 36500 days are refused** with "is too large". They threw a library internal error before.
- **Invalid clock times are refused.** `today at 25:99`, `tomorrow at 24:00` and ISO times with an hour above 23 or a minute or second above 59 no longer roll into the next day.
- **A DST-gap time is refused by `alarm_set`,** with the same message as `convert_time`. `alarm_set` moved it forward before. A time that occurs twice at a fall-back takes the earlier offset in both tools.
- **One zone validator for every tool.** Only IANA names are valid: `alarm_set` no longer accepts `UTC+5`. A blank `timezone` means the tool's default zone. An invalid zone gives `Unknown IANA timezone: '<name>'` in every tool (`convert_time` said "Unknown source/target timezone"; `alarm_set` said "Could not parse alarm time").
- **A failed `timer_cancel`, `stopwatch_stop` or `alarm_cancel` writes nothing.** An unknown id, an id of another kind or a prototype name committed a new revision (and created the state folder when it was missing). These tools now save only when a record changes, so a repeated cancel or stop writes nothing either.
- **Test switches work only in a test process.** A `TIME_MCP_TEST_*` variable (pause points, turn settings, round counts) counts only when `NODE_ENV` is `test`. A production process that inherits one no longer stops at a pause point.
- **`label: null` and `timezone: null` are refused by the validator,** as the published schema already refused them. The served `tools/list` output is unchanged.

### CI

- **CI job names no longer carry the Bun version.** The `build` job in `.github/workflows/ci.yml` now has the explicit name `build (${{ matrix.os }})`, so a Bun bump no longer renames the required checks. The required names are `build (ubuntu-latest)` and `build (windows-latest)`.
- **CI proves the committed plugin bundles equal a fresh build, on every OS.** `bun run check:bundle-content` builds both bundles into a temporary folder and compares bytes with `plugin/bundle/`. It exits 1 and names the first differing byte on any mismatch. `plugin/bundle/**` is marked `-text` in `.gitattributes`, so a Windows `core.autocrlf` checkout cannot write CRLF into the bundles and fail the byte check.

## 2026-10-01

- **Removed the dead root `npm` Dependabot entry.** No dependency-update ecosystem works on a
  Bun-managed root right now: `bun` fails with "Unsupported bun.lock 'lockfileVersion' 2" and `npm`
  aborts during file fetching with "npm_and_yarn ecosystem cannot update bun.lock". Each error
  recommends the other. Measured fleet-wide 2026-10-01: 19 dead updater jobs. The entry was failing
  weekly and proposing nothing, so it was removed and the reason recorded in `dependabot.yml`.
  Security alerts are unaffected; automated remediation is what stops. `github-actions` updates
  continue.

## [0.5.0] - 2026-09-17

### Changed

- **TypeScript raised to `^7.0.2`, unblocked by replacing `typescript-eslint` with
  `oxlint`.** The previous entry recorded TS 7 as blocked here. It was blocked by the
  LINTER, not by anything in this repo: `typescript-eslint` needs TypeScript's
  programmatic Compiler API, which TS 7.0 does not ship. oxlint parses TypeScript
  itself and never loads that API, so the block simply does not apply to it.

  **Rule coverage was measured, not assumed.** The old config was
  `tseslint.configs.recommended` (NOT type-checked) plus two explicit errors:
  `no-explicit-any` and `no-non-null-assertion`. `.oxlintrc.json` enables the
  `correctness` category with the `typescript` plugin and both of those rules --
  **113 active rules**. Verified failure-capable: a probe containing `any`, a
  non-null assertion and an unused variable produces three errors and exit 1;
  removing it returns exit 0.

  This mattered because the naive swap SILENTLY loses coverage: with oxlint's
  defaults, `any` and `!` were not flagged at all and it still exited 0. A linter
  that reports nothing looks exactly like a clean tree.

  `eslint`, `@eslint/js` and `typescript-eslint` are removed along with
  `eslint.config.mjs`.

### Fixed

- **Reverted the TypeScript 7.0.2 bump: it broke `lint` and turned CI red.**
  `typescript-eslint` refuses TS 7 outright (`typescript-eslint does not support TS
  7.0.`) because TS 7.0 shipped without the stable programmatic Compiler API. The bump
  was landed by a sweep that ran typecheck, test and build but NOT lint -- a gate that
  is not run is indistinguishable from one that passed. TypeScript returns to `^6.0.3`.

- **The CI Bun matrix still installed 1.4.0** while the manifest declared 1.4.2,
  because the matrix value is written with DOUBLE quotes (`["1.4.0"]`) and the sweep's
  pattern only matched single quotes. Now 1.4.2, so the job name and the manifest
  finally agree.

### Changed

- **TypeScript raised to `^7.0.2` and Bun pinned to 1.4.2.** Part of the fleet move to
  the current releases of both. `packageManager`, `engines.bun` and the CI workflow
  move together -- a version the manifest declares but CI does not install is a pin
  that enforces nothing.

### Fixed

- **Dependabot reverted from the `bun` ecosystem back to `npm`.** The 09-04 Bun migration pointed
  Dependabot at the `bun` ecosystem, reasoning that the npm ecosystem edits `package.json` only and
  leaves `bun.lock` stale. That reasoning was right about the symptom and **wrong about the fix**:
  Dependabot's bun parser supports only `lockfileVersion 1` and Bun 1.4 writes 2, so the very next
  run failed with `Unsupported bun.lock 'lockfileVersion' 2 in /bun.lock`.
  This fleet had already diagnosed and fixed the identical thing twice before this repo hit it
  (`deepthinking-mcp` 524ada7f, `fzf-mcp` 387ee494; and again in `Mathts` c0dd0d1).
  **It hides well, which is why it earns an entry rather than a quiet revert:** security ALERTS are
  dependency-graph based and keep working, so nothing goes red. What dies is automated
  REMEDIATION — and "0 open PRs" then reads as health when it partly means Dependabot cannot open
  one. `bun.lock` stays authoritative and is regenerated by `bun install`.


### Changed

- **Complete TypeScript-on-Bun toolchain migration.** Replace Vitest with `bun:test`
  (`bunfig.toml`, drop `vitest.config.ts` / `vitest` dep). Declare `engines.bun >= 1.4.0`;
  scripts and CI run via Bun (`bun install`, `bun test`, `bun run typecheck|lint|build|bundle`).
  CI matrix is Bun-first on Linux/Windows; Node 24 remains installed so the smoke step can
  spawn the production launcher (`node dist/index.js`). Refresh stale npm wording in the README.
  End users are unchanged: Claude Code still launches with `node`.
- **Local dev and CI now run on Bun; Node remains the production runtime.** `bun.lock` is
  committed and `package-lock.json` is removed, so there is ONE lockfile rather than two that can
  disagree. CI keeps `setup-node` alongside `setup-bun` deliberately: Bun is the toolchain, Node
  is what this server ships on, and dropping Node would remove the only check that the published
  artifact still loads for consumers.
- **Dependabot moves from the `npm` ecosystem to `bun`.** The npm ecosystem edits `package.json`
  only and leaves `bun.lock` untouched, so every Dependabot PR would have failed
  `bun install --frozen-lockfile`. Five already-migrated repos in this workspace use the `bun`
  ecosystem; this follows that pattern instead of working around the symptom.

### Added

- **Node runtime smoke step in CI.** Imports the built `dist/index.js` under Node after the build
  and fails the job if it throws. Known failure-capable: a bogus entry path exits 1.

### Fixed

- **The startup banner advertised a protocol revision this server cannot speak.** It read
  `MCP 2026-07-28`, but `@modelcontextprotocol/server@2.0.0` reports
  `LATEST_PROTOCOL_VERSION = "2025-11-25"`, and a stdio probe confirmed the server negotiates
  2025-11-25 even when a client explicitly asks for 2026-07-28. The banner is now DERIVED from
  the SDK constant rather than hardcoded, so it cannot drift from what is actually negotiated.
  (`2026-07-28` appears in the SDK only inside client error text naming a *future* protocol era,
  which is why it read as a real revision.) Same defect class as the one fixed in
  `deepthinking-mcp` `2cacf69` the same day.


## [0.4.0] - 2026-08-31

### Changed

- **MCP 2026-07-28 (MCP 2.0) support.** Upgraded from `@modelcontextprotocol/sdk` v1 to
  `@modelcontextprotocol/server` v2 and switched the stdio entry from a hand-wired
  `Server.connect(StdioServerTransport)` to `serveStdio(buildServer)`. The server now
  implements the stateless `server/discover` handshake and serves both modern
  (2026-07-28) and legacy (2025-era `initialize`) clients on the same stdio connection.
- **Tool registration via `McpServer.registerTool`.** The low-level `tools/list` and
  `tools/call` handlers are replaced by a `buildServer()` factory that registers all 14
  tools on a fresh `McpServer` instance per connection era.

### Added

- **Protocol conformance tests** (`tests/protocol.test.ts`) exercising `server/discover`,
  `tools/list`, and `tools/call` over the 2026-07-28 revision via `createMcpHandler`.

### Changed

- **The plugin now lives in `plugin/`.** The marketplace entry installed the whole
  repository root. The root carries `package.json` and `bun.lock`, so Claude Code's
  installer ran `bun install --frozen-lockfile --ignore-scripts` on every install, and
  the cached plugin held **74.3 MB** of `node_modules` (76.8 MB total) — typescript,
  oxlint and esbuild, none of which the shipped artifacts run. The installer has no
  omit-dev option, so the only fix is to install a directory that has no lockfile.

  `plugin/` now holds `.claude-plugin/plugin.json`, `.mcp.json`, `bundle/` and `skills/`
  and NOTHING else — no `package.json`, no lockfile. The repository root keeps its own
  `package.json` and `bun.lock` for development, and `scripts/build.mjs` writes both
  artifacts into `plugin/bundle/`. `absWorkingDir` is already the repository root, so the
  output paths stay relative. The marketplace entry must become `git-subdir` with
  `path: "plugin"`.

  **The notify hook moves with it: it is now `plugin/bundle/notify-hook.mjs`.** Anyone
  who wired the old `bundle/notify-hook.mjs` path into `settings.json` must update it.
  README is updated throughout.

  Both bundles are fully self-contained: **zero runtime externals** — `luxon` and `zod`
  are runtime dependencies, but esbuild inlines them. Verified by copying `plugin/` alone
  into an empty directory (no `node_modules`, `package.json` or lockfile anywhere above
  it) and driving the real artifacts:
  - the server over stdio — `initialize` and `tools/list` succeed and return **14 tools**;
  - the hook with a state file holding an already-expired timer, which is the path that
    actually produces output — it emits its `UserPromptSubmit` payload. Running it with
    nothing expired proves nothing, because that path exits 0 silently.

  Both repeated with every non-builtin `import` and `require` denied by a loader hook:
  same results, zero denials. The guard is failure-capable — a control doing
  `import ts from "typescript"` fails under it with `DENIED_EXTERNAL_IMPORT` and exit 1.

  Version 0.5.0, not 0.4.0. The plugin cache is keyed by version and already holds
  `local-marketplace/time-mcp/0.4.0/`, so 0.4.0 would have reinstalled nothing.


## [0.3.2] - 2026-08-15

### Security

- 🔴 **The shipped bundle did not contain the 2026-08-08 dependency patches.**
  `bundle/index.mjs` is the artifact the plugin actually loads, and esbuild inlines
  dependencies into it — but it was last built **2026-07-26**, thirteen days before
  `f9def20` patched `js-yaml` / `fast-uri` / `nanoid` / `dompurify`. A bundle built on
  07-26 cannot contain a change made on 08-08, so those fixes reached the lockfile and
  stopped there. Rebuilt: `index.mjs` 1,319,166 → 1,282,516 bytes and
  `notify-hook.mjs` 803,499 → 782,281. Verified by rebuilding and diffing against the
  committed artifact, then re-running a real MCP `initialize` handshake against the
  result — not by trusting the lockfile.

### Fixed

- **`package.json` was never bumped past 0.2.0, and the repo had no tags at all.**
  `.claude-plugin/plugin.json` had been moved to 0.3.0 and then 0.3.1 (the latter
  explicitly "to force redeploy of the fast-uri security fix"), but `package.json`
  stayed at `0.2.0` and nothing was ever tagged — so the version the plugin cache keys
  on had nothing behind it, and the forced redeploy shipped a bundle that predated the
  next security patch anyway. `package.json`, `plugin.json` and the marketplace entry
  now all read `0.3.2`; `v0.3.0` and `v0.3.1` are tagged retroactively so
  `git describe` has something to measure.
- **Package marked `private`.** The npm name `time-mcp` belongs to another maintainer,
  so this repo is GitHub-release-only; `private: true` makes that structural rather
  than remembered.
- **The server version was a second source of truth, and that is why the drift was
  invisible.** `src/index.ts` hard-coded `version: "0.2.0"` in the MCP `serverInfo`,
  so the running server reported `0.2.0` to every client no matter what
  `package.json`, `plugin.json` or the marketplace said. The literal is gone: the
  version is now injected at bundle time from `package.json` via esbuild `define`
  (`__PKG_VERSION__`), leaving one place a version is written. Verified by an
  `initialize` handshake against the rebuilt bundle, which now answers `0.3.2`.
- **`npm run bundle` failed with "esbuild is not recognized".** `esbuild` is a
  devDependency but was absent from this repo's `node_modules`, so both bundle scripts
  died immediately. The two ad-hoc `bundle:server` / `bundle:hook` shell invocations are
  replaced by `scripts/build.mjs`, which uses esbuild's JS API and fails loudly rather
  than silently leaving a stale artifact in place.

  **Correction (2026-08-15).** This entry originally attributed that failure to esbuild's
  postinstall being blocked machine-wide. **That was wrong.** `npm config get
  ignore-scripts` returns `false` on this machine, and Starship independently measured
  `@esbuild` present across 21 repos. esbuild loads here fine. The actual cause was a
  stale `node_modules` in this repo plus a guard of mine (`ls node_modules || npm ci`)
  that skipped the reinstall because the directory merely existed. The durable finding is
  unchanged and is the important one — **the committed bundle was thirteen days older
  than its own security patch and nothing detected it** — but the cause is "nobody
  rebuilt after the change", which wants a rebuild-check in CI, not a tooling unblock.

### Security (2026-08-04)

Lock-only via `npm update`; no manifest changed. Transitive dependencies of the
MCP SDK / server stack:

- `ip-address` -> 10.4.0 (1 high + 2 medium; needed 10.3.1)
- `hono` -> 4.13.0 (medium; needed 4.12.34)
- `fast-uri` -> 3.1.5 (high; needed 3.1.5)

Only the packages present in this repo's tree are listed above by the resolver;
`npm audit` reports 0 vulnerabilities. Verified with `npm ci` plus this repo's
own build and test scripts.


### Added

- **Windows CI leg.** CI ran on `ubuntu-latest` only — but Windows is the *production*
  platform for this MCP server (it runs on the user's Windows box), so CI had never once
  tested the OS the server actually ships on. The `build` job now runs a
  `[ubuntu-latest, windows-latest]` matrix.

### Security

- **Removed a HIGH-severity vulnerability from the shipped bundle: `fast-uri` 3.1.2 → 3.1.4**
  via an npm `overrides` entry. It reaches us transitively —
  `@modelcontextprotocol/sdk@1.29.0 → ajv@8.20.0 → fast-uri` — and `ajv` uses it for schema
  `$ref` resolution during tool-argument validation, so it is genuinely present in the artifact
  (6 references in `bundle/index.mjs`). Bumping the SDK was **not** an option: it is already at
  the latest published version (1.29.0), so the vulnerable range is pinned inside its current tree.
  Advisories: GHSA-v2hh-gcrm-f6hx, GHSA-4c8g-83qw-93j6 (host confusion via literal backslash /
  failed IDN canonicalization). Production audit: 4 vulns (1 high) → **3 vulns, 0 high**.
  - `bundle/index.mjs` regenerated so the fix actually ships (`be990fd8…` → `86a5c1f1…`).
    `bundle/notify-hook.mjs` is byte-identical, as expected — the hook does not use the SDK.
- **Deliberately NOT fixed: `@hono/node-server` <2.0.5 (moderate, serve-static path traversal).**
  The fix requires a **major** bump (1.19.14 → ≥2.0.5) forced inside the SDK's own tree, and the
  vulnerable code is **not reachable and not present**: this server imports only
  `StdioServerTransport` (`.mcp.json` type `stdio`), never an HTTP/SSE transport, and esbuild
  tree-shakes it out — **`serveStatic` appears 0 times in `bundle/index.mjs`**. Forcing a major
  on the SDK to silence an advisory for code absent from the binary would add more risk than it
  removes. Revisit when the SDK itself moves to hono 2.x.
  The remaining `postcss` / `brace-expansion` highs are dev-only (0 references in the bundle).

### Changed

- **Dependabot now ignores TypeScript `>=7.0.0`, ending a permanently-red CI branch.**
  PR #12 (`typescript` 5.9.3 → 7.0.2) had failed CI on every run since 2026-07-15. The
  cause was *not* TS 7 breaking our code — CI never reached `typecheck`. It died in
  `npm ci` with `ERESOLVE`, because `typescript-eslint@8.65.0` (and every published
  `8.65.1-alpha`) declares `peer typescript ">=4.8.4 <6.1.0"`. No stable
  `typescript-eslint` 9.x exists yet, so the bump is simply not installable.
  Verified locally: TS 7.0.2 conflicts, TS 6.0.3 resolves cleanly.
  - Deliberately **not** fixed with `--legacy-peer-deps`/`--force`, which would have
    installed a knowingly-broken lint toolchain to turn the check green.
  - Scoped to `>=7.0.0` rather than "all majors" so TS 6.x upgrades still flow.
  - The ignore entry documents its own removal trigger
    (`npm view typescript-eslint peerDependencies.typescript`).

### Fixed

- **Forward-compat with TypeScript 6: `compilerOptions.types` is now explicit (`["node"]`).**
  Under TS 6, `tsc --noEmit` failed with 22 errors — `TS2591: Cannot find name 'process'`
  and `TS2503: Cannot find namespace 'NodeJS'` — even though `@types/node` 26.1.1 was
  installed *and* visibly in the program (21 files, zero errors with `skipLibCheck` off).
  TypeScript 6 no longer auto-includes `@types/*` packages as a source of **global**
  declarations: the `node:*` imports still resolved as modules, but the ambient globals
  were never applied. Listing `node` explicitly restores them.
  - Measured, not guessed: `types: ["node"]` → **0 errors**; `module/moduleResolution:
    nodenext` → 22; `node18` → 22; unchanged baseline → 22.
  - Verified green under **both** TS 5.9.3 (currently pinned) and TS 6.0.3 —
    typecheck, lint (`--max-warnings 0`), 92/92 tests, and build.
  - Also good hygiene independent of TS 6: an explicit `types` list narrows the global
    scope and shortens compile time.

- **`UserPromptSubmit` hook died with `MODULE_NOT_FOUND` on a fresh clone — the hook was
  wired to a gitignored build artifact.** `~/.claude/settings.json` ran
  `node .../time-mcp/dist/notify-hook.js`, but `dist/` is in `.gitignore`, so it never
  arrived with the EVO-X2 migration (`node_modules` was absent too — the repo had never
  been built on that machine). Every prompt submission threw
  `Error: Cannot find module ... at node:internal/modules/cjs/loader:1517`. The MCP
  *server* was immune because `.mcp.json` launches the **committed** `bundle/index.mjs`;
  only the hook depended on an artifact that cannot survive `git clone`.
  - Added **`bundle/notify-hook.mjs`** — a committed, self-contained esbuild bundle
    (764 kB), the same durability pattern the server already used. Verified to run with
    `node_modules` renamed away.
  - Added reproducible **`npm run bundle` / `bundle:server` / `bundle:hook`** scripts and
    pinned **`esbuild` 0.28.1** as a devDependency. Both bundles had been produced by
    hand-typed `npx esbuild` invocations recorded nowhere in the repo; now anyone can
    regenerate them. (`bundle:server` verified to emit a bundle that completes an MCP
    `initialize` handshake; `bundle/index.mjs` itself is left unchanged here to keep this
    commit atomic.)
  - **README corrected** — it documented `dist/notify-hook.js` as *the* hook path in three
    places, which is the upstream cause of this class of failure. It now points at the
    bundle and states why, and the Installation section documents that `dist/` is
    gitignored and needs `node_modules`.
- **`nowIso()` UTC hazard** — the `?? new Date().toISOString()` fallback returned
  local time (corrupting UTC comparisons) and was unreachable. Replaced with an
  explicit null-check that throws. Same pattern fixed in `timer_start` and
  `alarm_set`.
- **Single clock read per cancel/stop handler** — `timer_cancel`, `alarm_cancel`,
  and `stopwatch_stop` previously made two independent `DateTime.utc()` calls: one
  to stamp `cancelled_at`/`stopped_at`, another to build the returned view. A race
  could produce a view inconsistent with the persisted timestamp. Now a single
  `DateTime.utc()` is captured and used for both.
- **Zod validation of persisted records** — malformed records (missing required
  fields like `expires_at`) were loaded with `as` casts, causing
  `DateTime.fromISO(undefined)` → NaN in `remaining_seconds`/`elapsed_seconds`.
  `loadState()` now validates each record via Zod `safeParse`, dropping and logging
  malformed entries instead of propagating NaN.

### Added
- **Companion skill** — `time` (`time-mcp:time`, `/time`), a judgment layer
  over the 14 tools that steers between timer/stopwatch/alarm families and
  keeps the `_id`-based check/cancel/list flow correct. Ships at
  `skills/time/SKILL.md`.
- **`eslint` flat-config lint gate** — `npm run lint` runs eslint 9 +
  `typescript-eslint` recommended over `src/` and `tests/`, `--max-warnings 0`.
  Rules: `no-non-null-assertion` and `no-explicit-any` as errors.
- **Optional `timezone` param for `alarm_set`** — pass an IANA zone name (e.g.
  `"America/New_York"`) to anchor naive times like `"today at 23:00"` in a
  specific timezone instead of UTC. Fully additive; omitting it preserves
  existing behavior.
- **Coverage tests** — timer_list/alarm_list/stopwatch_list status paths
  (`cancelled`, `expired`, `fired`, `stopped`); missing-required-arg error
  paths for check/cancel/stop handlers.

### Removed
- **Stale Python test files** (`tests/__init__.py`, `test_alarm.py`,
  `test_notify_hook.py`, `test_parsers.py`, `test_state.py`,
  `test_stopwatch.py`, `test_time.py`, `test_timer.py`, `__pycache__/`)
  — left over from the pre-0.2.0 Python implementation.

### Changed
- **Conversion docs tracked** — `docs/superpowers/plans/` and
  `docs/superpowers/specs/` added to version control.
- `.gitignore` note corrected: runtime state lives at `~/.time-mcp/state.json`
  (outside the repo); the old `.time-mcp-state.json` entry was wrong.

### Tests
- 92 vitest tests across 9 files (up from 75 across 9 at start of this pass).

---

## [0.2.0] - 2026-05-23

### Changed
- **Rewrote in TypeScript** on `@modelcontextprotocol/sdk`. The Python
  `time_mcp_server` package is retired; the server is now `node dist/index.js`,
  and the UserPromptSubmit hook is now `node dist/notify-hook.js`. Tool JSON
  output is byte-identical to the Python implementation for valid sequential
  calls. The state file at `~/.time-mcp/state.json` is read in place — existing
  timers/alarms/stopwatches survive the migration unchanged.
- **`stopwatch_stop` is now idempotent.** Stopping an already-stopped stopwatch
  returns `status: "ok"` with the original `stopped_at` (first-stop wins),
  instead of `"Stopwatch '<id>' is already stopped"`. This is the only
  observable behavior delta in the port. Aligns with `timer_cancel` and
  `alarm_cancel`, which were already idempotent.

### Fixed
- **Concurrent state-mutation race.** Each tool's load → mutate → save cycle is
  now serialized via a Promise-chain mutex (`withState`). The previous Python
  implementation ran handlers concurrently via `asyncio.to_thread` and could
  silently lose one update when two saves landed in close succession.
- **Silent corrupted-state recovery.** When `state.json` fails to parse, the
  bad file is now moved to `state.json.corrupted.<ISO-timestamp>` and a line
  is logged to stderr before falling back to empty defaults. The Python
  implementation silently discarded all timers/alarms/stopwatches.
- **Stderr logging on save failures** — previously silent.

### Added
- `readOnlyHint` / `destructiveHint` annotations on all 14 tools (8 read-only,
  6 mutating but non-destructive). FastMCP did not surface these; the
  TypeScript MCP SDK does.

### Removed
- Python source: `src/time_mcp_server/`, `pyproject.toml`. Replaced by
  `src/*.ts`, `package.json`, `tsconfig.json`, `vitest.config.ts`.

### Tests
- 76 vitest tests across 8 files: state persistence + mutex + corruption
  recovery (10), parsers (14), time/DST (9), 4 handler suites (24), notify-hook
  pure-function coverage (12), tool-definition annotations (6), `TOOLS↔HANDLERS`
  symmetry smoke test (1).

---

## [0.1.0] - 2026-04-26 (Python — retroactively versioned)

The complete Python implementation, never tagged as a release. All entries
below describe the Python codebase that landed before the TypeScript rewrite.
Note: in this Python version, `stopwatch_stop` was **not** idempotent (0.2.0
changes this — see above).

### Added
- `time_mcp_server.notify_hook` module — Claude Code `UserPromptSubmit`
  hook that injects emoji-prefixed notifications for expired timers and
  fired alarms into the session context. One-shot semantics via a
  `notified_at` field on each record (existing records without the field
  are treated as pending; schema-repair on first save). Designed to fail
  silently (always returns exit 0) so a malformed state file or other
  unexpected error never blocks the user's prompt.
- 11 unit tests for the hook including pure-function `collect_notifications`
  coverage (empty state, expired timer, fired alarm, cancelled-skip,
  already-notified-skip, running-skip, unlabeled-items, multiple-items,
  legacy records without `notified_at`) plus 2 subprocess smoke tests
  (no-state exit, expired-timer JSON output + persistence).
- README "Notification hook (optional)" section with `settings.json`
  config snippet.

### Changed
- `src/time_mcp_server/__init__.py` no longer eagerly imports
  `time_mcp_server.server` at package load time. This keeps
  `import time_mcp_server.notify_hook` cheap (avoids pulling in FastMCP /
  pydantic / dateparser per `UserPromptSubmit` hook fire). Tests and the
  `python -m time_mcp_server` entry point continue to import from
  submodules directly.

### Added
- Four alarm (absolute-time fire) tools: `alarm_set(when, label?)`,
  `alarm_list()`, `alarm_check(alarm_id)`, `alarm_cancel(alarm_id)`. State
  persisted under `state["alarms"]`. Status (`pending` / `fired` /
  `cancelled`) is computed at read time. Accepts natural-language times
  via `parse_alarm_time` (e.g. `"in 4 hours"`, `"tomorrow at 9am"`,
  `"2030-12-31 23:59:00"`); times in the past are rejected. `alarm_cancel`
  is idempotent.
- 12 unit tests for alarm lifecycle including absolute/relative input,
  fired status via injected past timestamps, mixed-status list, past-time
  rejection.
- Four stopwatch (count-up) tools: `stopwatch_start(label?)`,
  `stopwatch_stop(stopwatch_id)`, `stopwatch_check(stopwatch_id)`,
  `stopwatch_list()`. State persisted under `state["stopwatches"]`. Status
  (`running` / `stopped`) and elapsed time are computed at read time.
  `stopwatch_stop` is **not** idempotent — stopping an already-stopped
  stopwatch returns an error so double-stop bugs surface clearly.
- 10 unit tests for stopwatch lifecycle including injected-state checks
  for both running and stopped variants.
- Four timer (countdown) tools: `timer_start(duration, label?)`,
  `timer_list()`, `timer_check(timer_id)`, `timer_cancel(timer_id)`. State
  is persisted under `state["timers"]`. Status (`running` / `expired` /
  `cancelled`) is *computed* at read time from `expires_at` and
  `cancelled_at` — no daemon needed. `timer_cancel` is idempotent. All
  durations parsed via `/loop`-compatible syntax (`5m`, `1h30m`, `90s`, …).
- 12 unit tests for timer lifecycle including expired-via-injected-state,
  cancellation flow, missing-ID errors, and idempotent cancel.
- Persistence layer at `src/time_mcp_server/state.py`: JSON state file at
  `~/.time-mcp/state.json` (override via `TIME_MCP_STATE_DIR`), atomic writes
  via tempfile + `os.replace` with 3-attempt retry-on-Windows-sharing-violation,
  forward-compatible schema repair, UTF-8 throughout (labels with emoji or
  accented characters round-trip cleanly).
- `make_id()` helper returning 8-char base64url IDs (~48 bits entropy).
- Parsers module at `src/time_mcp_server/parsers.py`:
  - `parse_duration` accepts `5m`, `1h30m`, `90s`, `1d2h3m4s`, or a bare
    integer (seconds), matching `/loop`'s syntax. Rejects out-of-order
    components, decimals, negatives, and unknown units.
  - `parse_alarm_time` wraps `dateparser` with deterministic UTC-default
    interpretation of naive absolute timestamps; relative phrases like
    "in 4 hours" and "tomorrow at 9am" supported. Optional `tz_name` lets
    callers anchor naive strings in a specific zone.
- 31 new unit tests (8 state, 23 parsers) including UTF-8 round-trip, DST-
  aware conversion test, malformed-input matrix.

### Changed (Initial release retroactively)
- Initial project scaffold: `pyproject.toml`, `.gitignore`, `LICENSE` (MIT),
  `README.md`, `src/time_mcp_server/` package layout, `tests/`.
- Two FastMCP tools:
  - `get_current_time(timezone?)` — current time in any IANA timezone,
    defaulting to the system local zone via `tzlocal` (UTC fallback if
    detection fails).
  - `convert_time(source_timezone, time, target_timezone)` — converts a
    24-hour `HH:MM` wall-clock time between two IANA zones, anchored to the
    source zone's current date.
- DST spring-forward gap detection in `convert_time`: nonexistent wall-clock
  times (e.g., `02:30` on a US spring-forward day) return an error rather
  than silently producing the pre-transition offset.
- 15 unit tests covering valid/invalid timezones, DST gap, DST fall-back
  ambiguity (fold=0 acceptance), summer vs. winter `is_dst` flag, and naive-
  datetime rejection in `_zone_snapshot`.
