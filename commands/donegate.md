---
description: Switch donegate on or off for this project, see its checks, or run them now
argument-hint: "[status|on|off|init|check]"
allowed-tools: Bash(node *)
---

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/donegate.mjs" --data "${CLAUDE_PLUGIN_DATA}" $ARGUMENTS`

The output above is donegate's answer for this project. Tell the user what it
says in a sentence or two, quoting the check commands exactly. Do not run the
checks yourself and do not edit `.donegate.json` unless the user asks.

- After `on`: name the commands that were approved, and say they now run
  whenever Claude finishes a change in this project.
- After `check`: if anything failed, list what failed with the key lines of
  output, and offer to fix it.
- With no argument (`status`): say whether the gate is on, and how to switch it
  on if it is not.
