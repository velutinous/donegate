// The decision: when Claude tries to stop, may it?
import fs from "node:fs";
import path from "node:path";
import { CONFIG_FILE, normalizeConfig, checksHash } from "./config.js";
import { detectChecks } from "./detect.js";
import { captureState, sameContent, sessionChanges, gitTop } from "./fingerprint.js";
import { runGuards } from "./guards.js";
import { runChecks } from "./runner.js";
import * as report from "./report.js";
import { dataDir, readProject, readSession, writeSession, writeLogs, logDir, prune } from "./state.js";

const OFF = new Set(["0", "off", "false", "no"]);

// The project root: the nearest folder with a .donegate.json between `cwd` and
// the top of its repository, else the repository root. Outside a repository
// it is `cwd` itself; donegate never climbs into unrelated parent folders.
export function findRoot(cwd) {
  const start = path.resolve(cwd);
  const top = gitTop(start);
  if (!top) return start;
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (dir === top || parent === dir || !dir.startsWith(top)) break;
    dir = parent;
  }
  return top;
}

export function loadProject(cwd) {
  const root = findRoot(cwd);
  const io = {
    readFile: (name) => {
      try {
        return fs.readFileSync(path.join(root, name), "utf8");
      } catch {
        return null;
      }
    },
    exists: (name) => fs.existsSync(path.join(root, name)),
  };
  const text = io.readFile(CONFIG_FILE);
  let raw = {};
  const problems = [];
  if (text !== null) {
    try {
      raw = JSON.parse(text);
    } catch (error) {
      problems.push(`it is not valid JSON (${error.message})`);
    }
  }
  const normal = normalizeConfig(raw);
  problems.push(...normal.problems);
  const config = normal.config;
  const fromFile = Array.isArray(config.checks);
  const checks = fromFile
    ? config.checks
    : detectChecks(io).map((c) => ({ name: c.name, run: c.run, timeout: config.timeout, why: c.why }));
  return { root, config, checks, source: fromFile ? "config" : "detected", hasFile: text !== null, problems };
}

// A subagent or teammate still working means this stop is a pause, not the end.
function workInFlight(tasks) {
  if (!Array.isArray(tasks)) return false;
  return tasks.some((t) => ["subagent", "workflow", "teammate", "cloud session"].includes(t?.type));
}

export async function evaluate(project, { baseline, env = process.env, before } = {}) {
  const { root, config, checks } = project;
  before = before || captureState(root);
  const findings = runGuards({ ...sessionChanges(before, baseline), guards: config.guards });
  const results = await runChecks(checks, {
    cwd: root,
    env: { ...env, ...config.env },
    budgetMs: config.budget * 1000,
    failFast: config.failFast,
  });
  // Checks can write files (snapshots, coverage, --fix): judge the state they leave behind.
  const after = captureState(root);
  return { results, findings, after };
}

function verdict({ results, findings }) {
  if (results.some((r) => r.status === "failed") || findings.length > 0) return "failed";
  if (results.some((r) => r.status === "timeout" || r.status === "skipped")) return "inconclusive";
  return "passed";
}

const failingNames = ({ results, findings }) => [
  ...results.filter((r) => r.status === "failed").map((r) => r.name),
  ...new Set(findings.map((f) => f.guard)),
];

export async function onStop(input, { env = process.env, data = dataDir(env) } = {}) {
  if (OFF.has(String(env.DONEGATE ?? "").toLowerCase())) return null;
  if (input.permission_mode === "plan") return null;
  if (workInFlight(input.background_tasks)) return null;

  const project = loadProject(input.cwd || env.CLAUDE_PROJECT_DIR || process.cwd());
  const { root, config, checks } = project;
  if (!config.enabled) return null;

  const trust = readProject(data, root);
  if (trust?.status === "off") return null;
  const id = input.session_id;
  const session = readSession(data, id);
  const save = () => writeSession(data, id, session);
  const once = (key, message) => {
    if (session.notified === key) return null;
    session.notified = key;
    save();
    return { systemMessage: message };
  };

  if (project.problems.length > 0 && trust?.status === "on") {
    return once(`problems:${project.problems.join("|")}`, report.problemsMessage(project.problems));
  }
  if (checks.length === 0) return null;
  const hash = checksHash(checks);
  if (trust?.status !== "on") return once(`invite:${hash}`, report.inviteMessage(checks));
  if (trust.approved !== hash) return once(`changed:${hash}`, report.changedMessage(checks));

  // A new prompt from the person starts a fresh run of attempts.
  if (input.prompt_id && input.prompt_id !== session.promptId) {
    session.promptId = input.prompt_id;
    session.blocks = 0;
  }

  const now = captureState(root);
  if (config.when === "changed") {
    if (session.baseline && sameContent(now, session.baseline)) return null; // nothing changed this session
    if (session.passed && sameContent(now, session.passed)) return null; // this exact content already passed
  }
  if (session.failed && sameContent(now, session.failed.state)) {
    // Same content as the last failing run: running again would only repeat it.
    if (session.failed.told) return null;
    session.failed.told = true;
    session.blocks = 0;
    save();
    return { systemMessage: report.noProgressMessage({ failing: session.failed.names, logs: logDir(data, id) }) };
  }

  const outcome = await evaluate(project, { baseline: session.baseline, env, before: now });
  const logs = writeLogs(data, id, outcome.results);
  const result = verdict(outcome);

  if (result === "passed") {
    const recovered = (session.blocks || 0) > 0 || Boolean(session.failed);
    session.passed = outcome.after;
    session.failed = null;
    session.blocks = 0;
    save();
    const announce = config.announce === "always" || (config.announce === "recovery" && recovered);
    return announce ? { systemMessage: report.passMessage(outcome.results) } : null;
  }
  if (result === "inconclusive") {
    save();
    return { systemMessage: report.inconclusiveMessage(outcome.results) };
  }

  const failing = failingNames(outcome);
  const blocks = session.blocks || 0;
  if (blocks >= config.maxBlocks) {
    session.failed = { state: outcome.after, names: failing, told: true };
    session.blocks = 0;
    save();
    const message =
      config.maxBlocks === 0
        ? report.reportOnlyMessage({ failing, logs })
        : report.gaveUpMessage({ failing, tries: blocks, logs });
    return { systemMessage: message };
  }
  session.failed = { state: outcome.after, names: failing, told: false };
  session.blocks = blocks + 1;
  save();
  return {
    decision: "block",
    reason: report.blockReason({ ...outcome, attempt: session.blocks, maxBlocks: config.maxBlocks, logs }),
  };
}

// Remember what the tree looked like when the session began, so a session
// that changes nothing is never made to run the checks.
export function onSessionStart(input, { env = process.env, data = dataDir(env) } = {}) {
  if (OFF.has(String(env.DONEGATE ?? "").toLowerCase())) return null;
  const project = loadProject(input.cwd || env.CLAUDE_PROJECT_DIR || process.cwd());
  const trust = readProject(data, project.root);
  if (trust?.status !== "on" || !project.config.enabled) return null;
  const session = readSession(data, input.session_id);
  if (!session.baseline) {
    session.baseline = captureState(project.root);
    writeSession(data, input.session_id, session);
  }
  prune(data);
  return null;
}

export async function handle(input, options) {
  if (input?.hook_event_name === "SessionStart") return onSessionStart(input, options);
  if (input?.hook_event_name === "Stop") return onStop(input, options);
  return null;
}
