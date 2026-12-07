# Changelog

## [0.1.1] - 2026-12-07

### Fixed

- `/donegate check` now shows its report when a check fails. The CLI exits 1 in that case, and Claude Code discards the output of an embedded command that exits non-zero, so the report would have been lost exactly when it mattered. The command now passes `--exit-zero`. The CLI's exit codes are unchanged for scripts and CI.
- The command pre-approves only donegate's own script. 0.1.0 pre-approved every `node` command for the turn in which you ran `/donegate`, which is far more than it needs.

### Changed

- The command is now a skill that only you can invoke (`disable-model-invocation`). Claude cannot run `/donegate on` for you, so approving what runs in a project stays your decision. Its full name is `/donegate:donegate`; the short `/donegate` keeps working.
- The README shows how to run the CLI with `npx -y github:velutinous/donegate`.

### Added

- `--exit-zero` on the CLI: print the same report and always exit 0.
- `test/wiring.test.js`: checks that the command is pre-approved for exactly the script it runs.

### How this was checked

73 automated tests, `claude plugin validate`, and an install through the shared marketplace with Claude Code 2.1.337. The command changes follow the Claude Code documentation for embedded commands; they have not yet been exercised in a live Claude session.

## [0.1.0] - 2026-12-07

First release.
