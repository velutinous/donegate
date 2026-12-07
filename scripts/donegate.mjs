#!/usr/bin/env node
// donegate on the command line: see the checks, switch the gate on or off for
// this project, write a starter config, or run the checks now.
import fs from "node:fs";
import path from "node:path";
import { CONFIG_FILE, checksHash } from "../lib/config.js";
import { loadProject, evaluate } from "../lib/gate.js";
import { textReport } from "../lib/report.js";
import { dataDir, readProject, writeProject } from "../lib/state.js";

const HELP = `donegate: Claude can't call a task done until your checks pass.

Usage: donegate [command] [options]

  status   show this project's checks and whether the gate is on (default)
  on       switch the gate on for this project and approve its checks
  off      switch the gate off for this project
  init     write a starter ${CONFIG_FILE} from the checks donegate detects
  check    run the checks and guards now; exits 1 if any fail

Options:
  --cwd <dir>    the project to act on (default: the current folder)
  --data <dir>   where donegate keeps its state (default: the plugin's data folder)
  --json         machine-readable output (status and check)
  --exit-zero    print the same report but always exit 0
`;

// The slash command passes --exit-zero: Claude Code throws away the output of
// an embedded command that exits non-zero, and "a check failed" is exactly the
// report Claude should see.
const EXIT_ZERO = process.argv.includes("--exit-zero");

function parseArgs(argv) {
  const args = { command: "status", json: false, cwd: process.cwd(), data: undefined };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--exit-zero") continue;
    else if (a === "--cwd") args.cwd = argv[++i];
    else if (a === "--data") args.data = argv[++i];
    else if (a === "-h" || a === "--help") args.command = "help";
    else rest.push(a);
  }
  if (rest.length > 0 && args.command !== "help") args.command = rest[0];
  return args;
}

const out = (text) => process.stdout.write(text + "\n");

function describeChecks(project) {
  if (project.checks.length === 0) {
    return ["No checks found. Add them to " + CONFIG_FILE + ' as {"checks": {"test": "npm test"}}, or run `donegate init`.'];
  }
  const from = project.source === "config" ? `from ${CONFIG_FILE}` : "detected from the project";
  return [
    `Checks (${from}):`,
    ...project.checks.map((c) => `  ${c.name}: ${c.run}${c.why ? `   (${c.why})` : ""}`),
  ];
}

function stateOf(project, trust) {
  if (!project.config.enabled) return "off (enabled: false in " + CONFIG_FILE + ")";
  if (trust?.status === "off") return "off for this project";
  if (trust?.status !== "on") return "not switched on yet";
  if (project.checks.length && trust.approved !== checksHash(project.checks)) {
    return "paused: the checks changed since you approved them (run `donegate on` to approve)";
  }
  return "on";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "help") return out(HELP);
  const data = dataDir(process.env, args.data);
  const project = loadProject(args.cwd);
  const trust = readProject(data, project.root);

  switch (args.command) {
    case "status": {
      if (args.json) {
        return out(
          JSON.stringify(
            { root: project.root, state: stateOf(project, trust), source: project.source, checks: project.checks, problems: project.problems },
            null,
            2,
          ),
        );
      }
      out(`donegate: ${stateOf(project, trust)}`);
      out(`Project: ${project.root}`);
      for (const line of describeChecks(project)) out(line);
      const guards = Object.entries(project.config.guards).filter(([, on]) => on).map(([name]) => name);
      out(`Guards: ${guards.length ? guards.join(", ") : "none"}`);
      for (const p of project.problems) out(`Problem in ${CONFIG_FILE}: ${p}`);
      if (trust?.status !== "on" && project.checks.length) out("Switch it on with: /donegate on");
      return;
    }
    case "on": {
      if (project.problems.length) {
        for (const p of project.problems) out(`Problem in ${CONFIG_FILE}: ${p}`);
        process.exitCode = 1;
        return out("Fix the config first; nothing was switched on.");
      }
      if (project.checks.length === 0) {
        process.exitCode = 1;
        return describeChecks(project).forEach(out);
      }
      writeProject(data, project.root, { status: "on", approved: checksHash(project.checks), at: new Date().toISOString() });
      out(`donegate is on for ${project.root}`);
      for (const line of describeChecks(project)) out(line);
      out("From now on Claude has to pass these before it can finish a change. If the commands change, donegate pauses until you run this again.");
      return;
    }
    case "off": {
      writeProject(data, project.root, { status: "off", at: new Date().toISOString() });
      return out(`donegate is off for ${project.root}`);
    }
    case "init": {
      const file = path.join(project.root, CONFIG_FILE);
      if (project.hasFile) {
        process.exitCode = 1;
        return out(`${file} already exists; left as it is.`);
      }
      const checks = Object.fromEntries(project.checks.map((c) => [c.name, c.run]));
      const starter = { checks: Object.keys(checks).length ? checks : { test: "npm test" }, maxBlocks: 3 };
      fs.writeFileSync(file, JSON.stringify(starter, null, 2) + "\n");
      out(`Wrote ${file}:`);
      out(JSON.stringify(starter, null, 2));
      return out("Review it, then switch the gate on with: /donegate on");
    }
    case "check":
    case "run": {
      if (project.checks.length === 0) {
        process.exitCode = 1;
        return describeChecks(project).forEach(out);
      }
      const outcome = await evaluate(project, {});
      const failed = outcome.results.some((r) => r.status !== "passed") || outcome.findings.length > 0;
      if (args.json) {
        out(JSON.stringify({ ok: !failed, results: outcome.results.map(({ output, ...r }) => r), findings: outcome.findings }, null, 2));
      } else {
        out(textReport(outcome));
        out(failed ? "\ndonegate: not done." : "\ndonegate: all checks pass.");
      }
      process.exitCode = failed ? 1 : 0;
      return;
    }
    default:
      process.exitCode = 2;
      out(`Unknown command "${args.command}".\n`);
      return out(HELP);
  }
}

main()
  .catch((error) => {
    (EXIT_ZERO ? process.stdout : process.stderr).write(`donegate: ${error?.message || error}\n`);
    process.exitCode = 2;
  })
  .finally(() => {
    if (EXIT_ZERO) process.exitCode = 0;
  });
