// Checks the wiring between each slash command or skill and the script it runs.
//
// Claude Code refuses to run a command embedded in a slash command (the
// !`...` form) unless an allowed-tools rule matches it, and it throws away the
// output of one that exits non-zero. Neither failure shows up in unit tests of
// the script itself, so these tests read the Markdown files and check them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function markdownFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return markdownFiles(full);
    return name.endsWith(".md") ? [full] : [];
  });
}

function parse(file) {
  const text = readFileSync(file, "utf8");
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, `${file} has no frontmatter`);
  const [, front, body] = match;
  const rules = [...front.matchAll(/Bash\(([^)]*)\)/g)].map((m) => m[1]);
  // Claude Code only treats !`cmd` as an embedded command when the "!" starts
  // a line or follows whitespace, so prose such as "add `!` before the colon"
  // is not one. A fenced block opened with ```! holds one command per line.
  const inline = [...body.matchAll(/(?:^|\s)!`([^`]+)`/gm)].map((m) => m[1]);
  const fenced = [...body.matchAll(/^```!\n([\s\S]*?)\n```/gm)].flatMap((m) => m[1].split("\n").filter((line) => line.trim()));
  const injected = [...inline, ...fenced];
  return { front, body, rules, injected };
}

// The documented matching for a rule with one trailing wildcard: "cmd *"
// matches "cmd" and "cmd <anything>". A rule without a wildcard is exact.
function matches(rule, command) {
  if (!rule.endsWith(" *")) return rule === command;
  const prefix = rule.slice(0, -2);
  return command === prefix || command.startsWith(prefix + " ");
}

const files = [...markdownFiles(path.join(root, "commands")), ...markdownFiles(path.join(root, "skills"))];
const rel = (file) => path.relative(root, file);

test("the plugin has at least one command or skill file", () => {
  assert.ok(files.length > 0);
});

for (const file of files) {
  const { body, rules, injected } = parse(file);

  test(`${rel(file)}: every embedded command is pre-approved by an allowed-tools rule`, () => {
    for (const command of injected) {
      assert.ok(
        rules.some((rule) => matches(rule, command)),
        `no allowed-tools rule matches: ${command}\nrules: ${rules.join(" | ") || "(none)"}`,
      );
    }
  });

  test(`${rel(file)}: every embedded command passes --exit-zero`, () => {
    for (const command of injected) {
      assert.match(command, / --exit-zero( |$)/, `a non-zero exit would discard the report: ${command}`);
    }
  });

  test(`${rel(file)}: pre-approval covers only this plugin's own scripts`, () => {
    for (const rule of rules) {
      assert.match(rule, /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/[a-z0-9-]+\.mjs" /, `rule is broader than one bundled script: ${rule}`);
    }
  });

  test(`${rel(file)}: every script it points at exists in the plugin`, () => {
    const paths = [...(body + "\n" + rules.join("\n")).matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9_./-]+)/g)].map((m) => m[1]);
    for (const p of paths) assert.ok(existsSync(path.join(root, p)), `${p} is not in the plugin`);
    assert.doesNotMatch(body, /(^|\s)node scripts\//m, "a path relative to the user's project will not find the plugin's script");
  });
}
