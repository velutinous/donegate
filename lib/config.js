// .donegate.json: what "done" means in this project.
import { createHash } from "node:crypto";
import { GUARD_NAMES } from "./guards.js";

export const CONFIG_FILE = ".donegate.json";

export const DEFAULTS = Object.freeze({
  enabled: true,
  when: "changed", // "changed": only when the working tree differs from the last state that passed. "always": every stop.
  maxBlocks: 3, // consecutive blocks before donegate lets Claude stop anyway
  budget: 600, // seconds for one whole gate run
  timeout: 300, // seconds for one check
  failFast: false, // stop at the first failing check
  announce: "recovery", // "recovery": say so when checks pass after a block. "always" | "never"
  checks: null, // null: detect from the project
  guards: Object.freeze({ skippedTests: true, deletedTests: true, conflictMarkers: true, debuggers: true }),
  env: Object.freeze({ CI: "true" }),
});

const KNOWN = new Set(Object.keys(DEFAULTS));

function positive(value, { allowZero = false } = {}) {
  return typeof value === "number" && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
}

function normalizeChecks(raw, defaultTimeout, problems) {
  let list;
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === "object") list = Object.entries(raw).map(([name, run]) => ({ name, run }));
  else {
    problems.push("checks must be a list or a name-to-command map");
    return null;
  }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const check = typeof item === "string" ? { name: item, run: item } : item;
    if (!check || typeof check.run !== "string" || !check.run.trim()) {
      problems.push(`check ${JSON.stringify(item)} has no "run" command`);
      continue;
    }
    const name = typeof check.name === "string" && check.name.trim() ? check.name.trim() : check.run.trim();
    if (seen.has(name)) {
      problems.push(`duplicate check name "${name}"`);
      continue;
    }
    seen.add(name);
    const normal = { name, run: check.run.trim(), timeout: positive(check.timeout) ? check.timeout : defaultTimeout };
    if (typeof check.cwd === "string" && check.cwd) normal.cwd = check.cwd;
    out.push(normal);
  }
  return out;
}

export function normalizeConfig(raw) {
  const problems = [];
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  if (src !== raw) problems.push("the config must be a JSON object");
  for (const key of Object.keys(src)) {
    if (!KNOWN.has(key) && key !== "$schema") problems.push(`unknown setting "${key}"`);
  }
  const config = { ...DEFAULTS, guards: { ...DEFAULTS.guards }, env: { ...DEFAULTS.env } };

  if ("enabled" in src) {
    if (typeof src.enabled === "boolean") config.enabled = src.enabled;
    else problems.push("enabled must be true or false");
  }
  if ("when" in src) {
    if (src.when === "changed" || src.when === "always") config.when = src.when;
    else problems.push('when must be "changed" or "always"');
  }
  if ("announce" in src) {
    if (["recovery", "always", "never"].includes(src.announce)) config.announce = src.announce;
    else problems.push('announce must be "recovery", "always" or "never"');
  }
  if ("maxBlocks" in src) {
    if (positive(src.maxBlocks, { allowZero: true }) && Number.isInteger(src.maxBlocks)) config.maxBlocks = src.maxBlocks;
    else problems.push("maxBlocks must be a whole number, 0 or more");
  }
  for (const key of ["budget", "timeout"]) {
    if (key in src) {
      if (positive(src[key])) config[key] = src[key];
      else problems.push(`${key} must be a number of seconds above 0`);
    }
  }
  if ("failFast" in src) {
    if (typeof src.failFast === "boolean") config.failFast = src.failFast;
    else problems.push("failFast must be true or false");
  }
  if ("guards" in src) {
    if (src.guards === false) {
      for (const name of GUARD_NAMES) config.guards[name] = false;
    } else if (src.guards && typeof src.guards === "object") {
      for (const [name, value] of Object.entries(src.guards)) {
        if (!GUARD_NAMES.includes(name)) problems.push(`unknown guard "${name}"`);
        else if (typeof value !== "boolean") problems.push(`guard ${name} must be true or false`);
        else config.guards[name] = value;
      }
    } else if (src.guards !== true) {
      problems.push("guards must be an object or false");
    }
  }
  if ("env" in src) {
    if (src.env && typeof src.env === "object" && !Array.isArray(src.env)) {
      for (const [key, value] of Object.entries(src.env)) config.env[key] = String(value);
    } else problems.push("env must be an object");
  }
  if ("checks" in src && src.checks !== null) {
    config.checks = normalizeChecks(src.checks, config.timeout, problems);
  }
  return { config, problems };
}

// The commands a person approved. Timeouts are not part of it: changing how
// long a check may run does not change what runs.
export function checksHash(checks) {
  const material = JSON.stringify((checks || []).map((c) => [c.name, c.run, c.cwd || ""]));
  return createHash("sha256").update(material).digest("hex").slice(0, 32);
}
