# Progress

## Current objective

Keep donegate, a Claude Code plugin whose Stop hook keeps Claude working until the project's own checks pass, correct and easy to install. 0.1.0 and 0.1.1 are published; the next step is the first live-session check.

## Completed

- Stop hook and SessionStart hook (`hooks/run.mjs`, `lib/gate.js`).
- Exact change detection (`lib/fingerprint.js`): commit plus blob ids of every changed path, compared by content.
- Check runner with per-check timeouts, a budget for the whole run and process-tree kill (`lib/runner.js`).
- Check detection for Node, Python, Go, Rust and Make (`lib/detect.js`); `.donegate.json` for explicit checks (`lib/config.js`).
- Guards for skipped, focused and deleted tests, conflict markers and debugger statements (`lib/guards.js`, `lib/diff.js`).
- Per-project approval of the exact commands, stored outside the project (`lib/state.js`).
- Failure trimming to fit a hook message (`lib/summarize.js`), messages (`lib/report.js`).
- `/donegate` command and CLI: `status`, `on`, `off`, `init`, `check`.
- 0.1.1: the command is a user-only skill with a narrow pre-approval, and the CLI has `--exit-zero` (see the last three decisions).

## Decisions

| Decision | Reason |
| --- | --- |
| Nothing runs until a person approves the exact commands for a project | A Stop hook that runs `npm test` from any folder would let a freshly cloned repository execute code without a prompt. Approval lives in the plugin data folder so the repository cannot grant it to itself. |
| Approval covers the command text, not timeouts | Changing how long a check may run does not change what runs; asking again would be noise. |
| Compare content, not `git status` | Status reads the same before and after a second edit to a dirty file, and reads differently after a commit of identical content. Blob ids are right in both cases, so a commit of work that already passed does not re-run the suite. |
| `git hash-object` without `-w` | Exact blob ids (filters and line-ending rules applied) with no objects written into the user's repository. An index-based snapshot would have copied large untracked files into `.git`. |
| A timeout is "not judged", never a failure | Telling Claude to fix a timeout makes it change code that is not broken. The person is told instead. |
| Stop again with no changes: report, do not re-run | Identical content gives an identical result; blocking again only burns turns. |
| Default of 3 attempts | Well under Claude Code's own cap of 8 consecutive continuations, and enough for a real fix. |
| Guards only look at what the session added | An old `.skip` in the repository is not this session's doing; flagging it would make the gate impossible to pass. |
| Fail open | If donegate itself breaks, the stop goes ahead and the person is told. A gate that can trap the session would be switched off for good. |
| One approval per repository, shared by its worktrees | Worktree sessions get a new folder every time; asking for approval in each would train people to approve without reading. |
| Stop only in 0.1.0 | `SubagentStop` and `TaskCompleted` fire far more often and need their own tuning; kept out until the core has had real use. |
| Installed through the shared `velutinous/claude-plugins` marketplace | Claude Code allows one marketplace per name, so a marketplace file in every plugin repository made the second plugin replace the first. |
| The command pre-approves one script, `node "${CLAUDE_PLUGIN_ROOT}/scripts/donegate.mjs" *`, not `node *` (0.1.1) | Claude Code will not run a command embedded in a slash command unless a rule allows it, and that rule also lets Claude run matching commands for the rest of the turn. 0.1.0 allowed any `node` command, which is far more than the command needs. |
| The slash command passes `--exit-zero` (0.1.1) | Claude Code discards the output of an embedded command that exits non-zero. `check` exits 1 when a check fails, so in 0.1.0 `/donegate check` would have lost its report in exactly the case that matters. The CLI's exit codes are unchanged for CI. |
| The command is a skill with `disable-model-invocation: true` (0.1.1) | Switching the gate on approves commands to run, which has to stay a person's decision. As a skill it also keeps the short `/donegate` name that the documentation gives to plugin skills. |

## Test results

2026-12-07, version 0.1.1:

- `node --test`: 73 tests, 73 pass (Node 22, Linux). The hook and CLI are driven end to end against real git repositories. `test/wiring.test.js` fails on the 0.1.0 wiring, as it should.
- `claude plugin validate .`: passes on Claude Code 2.1.337.
- `claude plugin install donegate@velutinous` through `velutinous/claude-plugins`: installs and loads. The marketplace's CI repeats this on every push.

## Not verified

- A live interactive Claude Code session (the build environment has no signed-in session). First real use should confirm the block message renders and Claude continues, and that `/donegate on` runs without a permission prompt.
- Windows.

## Backlog (bounded)

1. Watch it in a live session and fix whatever that shows.
2. Opt-in gating of `SubagentStop` and `TaskCompleted`.
3. Windows run of the test suite in CI.

## Next action

Item 1 of the backlog: install it in a real project, run `/donegate on`, let Claude finish a change with a failing test, and record what happened here.
