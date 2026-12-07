# donegate

**Claude can't call a task done until your checks pass.**

A Claude Code plugin. When Claude finishes a change and tries to stop, donegate runs the project's own checks (tests, lint, typecheck). If one fails, Claude is not allowed to stop: it gets the failing output and keeps working. When everything passes, Claude stops as usual.

```
You:     make add() handle negative numbers
Claude:  …edits src/math.js…  "Done!"
donegate: not done yet. 1 of 1 check failed.

         ✗ test: `npm test` exited with code 1 after 213ms
             not ok 1 - adds two numbers
               Expected values to be strictly equal:
               -1 !== 3
               TestContext.<anonymous> (test/math.test.js:6:10)

         Fix the cause, then finish again and donegate will re-run the checks.
         Do not skip, delete or weaken a check to get past it. (Attempt 1 of 3.)
Claude:  …fixes it…  "Done, and the tests pass."
```

Zero dependencies. Node 20 or newer.

## Why not a five-line Stop hook?

The hooks documentation shows that a Stop hook can run `npm test` and block. In daily use that simple version has problems, and they are what donegate exists to solve:

| Problem with the simple hook | What donegate does |
| --- | --- |
| It runs the whole suite after every answer, even "what does this function do?" | Runs only when the working tree holds content it has not already judged. A session that changes nothing never runs a check. |
| It runs again after you commit work that already passed | Compares content, not git status. Committing, staging, stash and pop, or switching branch and back are not changes. |
| Claude can go round in circles | Counts attempts (3 by default), then lets Claude stop and tells you what still fails. If Claude stops again without changing anything, it reports instead of re-running. |
| The fastest way to green is to skip the test | Guards catch a `.skip`, `.only`, deleted test file, conflict marker or `debugger` that this session added. |
| A repository you just cloned could make your machine run its commands | Nothing runs until you approve the exact commands for that project. If they change, the gate pauses until you approve again. |
| A slow or hung check ends in a hook timeout and no verdict | Each check has a time limit and the whole run has a budget. A timeout is reported as "not judged", never as a failure for Claude to "fix". |

## Install

```
/plugin marketplace add velutinous/claude-plugins
/plugin install donegate@velutinous
```

The first line adds [one marketplace](https://github.com/velutinous/claude-plugins) that holds all of my Claude Code plugins; you only need it once.

Then, in each project where you want it:

```
/donegate on
```

That shows the checks donegate found and approves them. Until you do this, donegate runs nothing in that project; it only mentions once per session that it is available.

## What it runs

With no configuration, donegate reads the project and picks:

| Project | Checks |
| --- | --- |
| Node (`package.json`) | the `test`, `lint` and `typecheck` scripts, run with npm, pnpm, yarn or bun to match your lockfile; `tsc --noEmit` when TypeScript is a dependency and there is no script for it |
| Python | `python -m pytest -q`, `ruff check .`, `mypy .`, each only if it is configured |
| Go | `go test ./...`, `go vet ./...` |
| Rust | `cargo test` |
| Makefile | `make test`, `make lint`, `make check` for targets that exist |

To choose them yourself, add `.donegate.json` to the project root (`/donegate init` writes a starter):

```json
{
  "checks": {
    "test": "npm test",
    "lint": "npm run lint",
    "types": "npx tsc --noEmit"
  }
}
```

All settings, with their defaults:

| Setting | Default | Meaning |
| --- | --- | --- |
| `checks` | detected | A name-to-command map, or a list of `{ "name", "run", "timeout", "cwd" }` |
| `when` | `"changed"` | `"always"` runs the checks on every stop, changed or not |
| `maxBlocks` | `3` | Failed attempts in a row before Claude is allowed to stop. `0` never holds Claude and only reports |
| `timeout` | `300` | Seconds one check may take |
| `budget` | `600` | Seconds all checks together may take |
| `failFast` | `false` | Stop at the first failing check |
| `announce` | `"recovery"` | Say "checks pass" only after a failure was fixed. Or `"always"`, `"never"` |
| `guards` | all on | `false`, or an object switching off `skippedTests`, `deletedTests`, `conflictMarkers`, `debuggers` |
| `env` | `{ "CI": "true" }` | Extra environment for the checks. `CI=true` keeps test runners out of watch mode |
| `enabled` | `true` | `false` switches donegate off for everyone using this project |

In a monorepo, the nearest `.donegate.json` between the folder Claude is working in and the repository root wins.

## Guards

A check can be made to pass without fixing anything. Guards look at the lines this session added, and the files it deleted, and block the stop when they find:

| Guard | Catches |
| --- | --- |
| `skippedTests` | `test.skip`, `it.only`, `xit`, `fdescribe`, `test.todo`, `@pytest.mark.skip` / `xfail`, `t.Skip()`, `#[ignore]`, `@Disabled` |
| `deletedTests` | a test file that existed when the session began and is gone now |
| `conflictMarkers` | `<<<<<<<` and `>>>>>>>` left in a file |
| `debuggers` | `debugger;`, `pdb.set_trace()`, `breakpoint()`, `binding.pry` |

Only what the session itself added counts: a `.skip` that was already in the repository is left alone. When a skip is deliberate, put `donegate-ignore` in a comment on that line.

## The `/donegate` command

```
/donegate            is the gate on, and what would it run?
/donegate on         approve this project's checks and switch the gate on
/donegate off        switch it off for this project
/donegate init       write a starter .donegate.json
/donegate check      run the checks and guards right now
```

The command's full name is `/donegate:donegate`; the short `/donegate` works unless something else already uses that name. Only you can run it. Claude cannot invoke it, so approving what runs in a project stays your decision.

The same commands work from a shell, which is handy in CI: `npx -y github:velutinous/donegate check` exits 1 when anything fails.

Set `DONEGATE=off` in the environment to skip the gate for one session.

## How it decides

When Claude stops, donegate goes down this list and takes the first line that applies:

1. Plan mode, `DONEGATE=off`, or a subagent still working: stay out of the way.
2. Not switched on for this project: run nothing.
3. The commands are not the ones you approved: run nothing, and say so.
4. The working tree holds the same content as when the session began, or as the last time the checks passed: Claude may stop.
5. Same content as the last failing run: Claude changed nothing, so report once and let it stop.
6. Otherwise run the guards and the checks. All pass: remember this content as passed. Something failed: block and hand Claude the output, up to `maxBlocks` times in a row, then let Claude stop and tell you.

"The same content" is exact: donegate records the checked-out commit plus the blob id of every modified, deleted and untracked file, and resolves each path to a blob on both sides. It uses `git hash-object`, which writes nothing to your repository. Ignored files are not watched, so installing a dependency is not a change. Outside git it falls back to file sizes and modification times.

The failing output Claude receives is trimmed to the lines that matter (failures with a line of context, plus the tail) so it fits in a hook message; the full output of every check is saved and its path is included.

## Safety

- **You approve what runs.** Approval is stored outside the project, in the plugin's data folder, and names the exact commands. A repository cannot approve itself, and changing a command (even adding `&& something`) pauses the gate. Changing a timeout does not.
- **It fails open.** If donegate crashes or is misconfigured, Claude is not trapped: the stop goes ahead and you are told the gate did not run.
- **It writes nothing to your repository** apart from `.donegate.json` when you ask for it with `init`.

## What it is not

- Not a sandbox or a policy engine. Claude with shell access could switch the gate off; donegate keeps an honest agent honest and makes a shortcut visible. For rules about what Claude may run, see [claude-guard](https://github.com/velutinous/claude-guard).
- Not a test runner. It runs your commands and reads their exit codes.
- Not proof that the work is right. It proves your checks pass; it is as good as they are.

## Status

Version 0.1.1. See [CHANGELOG.md](CHANGELOG.md).

| | |
| --- | --- |
| Tested | 73 automated tests: the hook and CLI run end to end against real git repositories (block, recover, give up, guards, approval, worktrees, timeouts), plus unit tests for change detection, check detection, output trimming and the runner, and a check that the `/donegate` command is wired to its script the way Claude Code requires. CI runs them on Node 20 and 22. |
| Verified | `claude plugin validate` passes, and `claude plugin install donegate@velutinous` installs and loads it from the [shared marketplace](https://github.com/velutinous/claude-plugins), on Claude Code 2.1.337. That marketplace's CI repeats the install on every push. |
| Not yet verified | A full interactive session. The hook follows the documented Stop and SessionStart contract and the tests drive it with that exact input, but it has not yet been watched holding a live Claude Code session. The same goes for the `/donegate` command. Windows is untested. |
| Planned | The same gate on `SubagentStop` and `TaskCompleted`. |

Requirements: Node 20+, Claude Code with plugin support. `git` is needed for exact change detection.

## Development

```
node --test
```

See [PROGRESS.md](PROGRESS.md) for decisions and what is next.

## License

MIT
