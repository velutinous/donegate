// What donegate remembers: which projects a person switched it on for (and the
// exact commands they approved), and where each session stands.
//
// Everything lives in the plugin's data folder, outside the project, so a
// repository cannot approve its own commands.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git } from "./fingerprint.js";

export function dataDir(env = process.env, explicit) {
  if (explicit) return path.resolve(explicit);
  if (env.DONEGATE_HOME) return path.resolve(env.DONEGATE_HOME);
  if (env.CLAUDE_PLUGIN_DATA) return path.resolve(env.CLAUDE_PLUGIN_DATA);
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return path.join(claudeHome, "plugins", "data", "donegate-velutinous");
}

const safe = (id) => String(id || "unknown").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);

function realRoot(root) {
  try {
    return fs.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

// A project is identified by its repository, not by its folder: every worktree
// of one repository shares one approval. (The approval still names the exact
// commands, so a worktree with different commands is not covered.)
export function projectKey(root) {
  const real = realRoot(root);
  let identity = real;
  const top = git(real, ["rev-parse", "--show-toplevel"]);
  const common = git(real, ["rev-parse", "--git-common-dir"]);
  if (top.ok && common.ok) {
    const commonDir = realRoot(path.resolve(real, common.out.trim()));
    identity = `${commonDir}\0${path.relative(realRoot(top.out.trim()), real)}`;
  }
  return createHash("sha256").update(identity).digest("hex").slice(0, 20);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Write to a temporary file and rename, so a crash never leaves half a file.
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

export const readProject = (data, root) => readJson(path.join(data, "projects", `${projectKey(root)}.json`));

export function writeProject(data, root, record) {
  writeJson(path.join(data, "projects", `${projectKey(root)}.json`), { ...record, root: realRoot(root) });
}

export const readSession = (data, id) => readJson(path.join(data, "sessions", `${safe(id)}.json`)) || {};

export function writeSession(data, id, session) {
  writeJson(path.join(data, "sessions", `${safe(id)}.json`), { ...session, updatedAt: Date.now() });
}

export function logDir(data, id) {
  return path.join(data, "logs", safe(id));
}

export function writeLogs(data, id, results) {
  const dir = logDir(data, id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const r of results) {
      if (r.status === "skipped") continue;
      const name = r.name.replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 60) || "check";
      fs.writeFileSync(path.join(dir, `${name}.log`), `$ ${r.run}\n${r.output}\n[${r.status}, exit ${r.code}, ${r.durationMs}ms]\n`);
    }
    return dir;
  } catch {
    return null;
  }
}

// Forget sessions that have not been touched for two weeks.
export function prune(data, now = Date.now(), maxAgeMs = 14 * 24 * 3600 * 1000) {
  for (const sub of ["sessions", "logs"]) {
    const dir = path.join(data, sub);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.rmSync(full, { recursive: true, force: true });
      } catch {
        /* someone else removed it */
      }
    }
  }
}
