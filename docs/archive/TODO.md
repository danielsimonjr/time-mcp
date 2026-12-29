> Archived 2026-12-28: completed (evidence: PRs #46, #47, #48, #50 shipped in v0.6.0 and v0.6.1).

# TODO

- [x] Fix the confirmed defects S1, S2 and D1 to D15 and the real unconfirmed items (branch fix/defects-before-freeze) - done: fixed on the branch, version 0.6.0
- [x] Review before the freeze (branch fix/pre-freeze-review): retention, state file size, hook output, time phrases, read-only folder, tool contracts, test switches, bundled fixes - done: fixes pushed on the branch
- [x] Fix the host defects D1 to D8 (branch fix/host-defects): labels cleaned in every read result, retention view on reads, unknown record keys kept, newer format refused, one rule for settings, one deadline per change, bundle check before rebuild, README text
- [x] Fix the cut of printable at 200 code points: it ends at a grapheme boundary and leaves no dangling joiner or selector (branch fix/printable-cut)
