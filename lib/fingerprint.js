// What does the working tree contain right now, and is that the same content
// as a state we have already judged?
//
// A state is the commit that is checked out plus an "overlay": every path that
// differs from that commit (modified, deleted, untracked), with the blob id of
// its current content. Two states hold the same content when every path
// resolves to the same blob in both, whatever is committed and whatever is
// not. So committing work that already passed is not a change, and neither is
// stashing and popping, or switching branches and coming back.
//
// Nothing is written to the repository: blob ids come from
// `git hash-object` without -w.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseAddedLines } from "./diff.js";
import { isTestFile } from "./guards.js";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const BIG_FILE = 8 * 1024 * 1024;
const MAX_PATHS = 5000;
const MAX_COMPARE = 2000;
const MAX_TREE_FILES = 20000;
const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", "target", ".venv", "venv", "__pycache__",
  ".next", ".cache", "coverage", ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache",
]);

export function git(cwd, args, { input } = {}) {
  const r = spawnSync("git", args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    windowsHide: true,
  });
  return { ok: r.status === 0, out: r.stdout || "", err: r.stderr || "" };
}

export function gitTop(dir) {
  const r = git(dir, ["rev-parse", "--show-toplevel"]);
  return r.ok ? r.out.trim() : null;
}

function blobId(buffer) {
  return createHash("sha1").update(`blob ${buffer.length}\0`).update(buffer).digest("hex");
}

const execBit = (mode) => (process.platform !== "win32" && (mode & 0o111) !== 0 ? "+x" : "");

function parseStatus(out) {
  const entries = [];
  for (const row of out.split("\0")) {
    if (row.length < 4) continue;
    entries.push({ code: row.slice(0, 2), path: row.slice(3) });
  }
  return entries;
}

function captureGit(top) {
  const headResult = git(top, ["rev-parse", "--verify", "-q", "HEAD"]);
  const head = headResult.ok ? headResult.out.trim() : "";
  const status = git(top, ["status", "--porcelain=v1", "-z", "--no-renames", "-uall"]);
  if (!status.ok) return { kind: "git", top, head, opaque: randomUUID() };
  const entries = parseStatus(status.out);
  // Too much to track cheaply: call the state unknown, which never equals anything.
  if (entries.length > MAX_PATHS) return { kind: "git", top, head, opaque: randomUUID() };

  const overlay = {};
  const untracked = [];
  const toHash = [];
  for (const { code, path: rel } of entries) {
    if (code === "??") untracked.push(rel);
    let st;
    try {
      st = fs.lstatSync(path.join(top, rel));
    } catch {
      overlay[rel] = null; // deleted
      continue;
    }
    if (st.isSymbolicLink()) {
      overlay[rel] = blobId(Buffer.from(fs.readlinkSync(path.join(top, rel))));
    } else if (st.isDirectory()) {
      // A nested repository or submodule: identify it by its own commit and status.
      const inner = path.join(top, rel);
      const innerHead = git(inner, ["rev-parse", "--verify", "-q", "HEAD"]).out.trim();
      const innerStatus = git(inner, ["status", "--porcelain=v1", "-z"]).out;
      overlay[rel] = "dir:" + createHash("sha1").update(innerHead + "\0" + innerStatus).digest("hex");
    } else if (st.size > BIG_FILE || rel.includes("\n")) {
      overlay[rel] = `big:${st.size}:${Math.floor(st.mtimeMs)}`;
    } else {
      toHash.push({ rel, suffix: execBit(st.mode) });
    }
  }
  if (toHash.length > 0) {
    // One process for every path; applies the same filters a commit would.
    const hashed = git(top, ["hash-object", "--stdin-paths"], { input: toHash.map((t) => t.rel).join("\n") + "\n" });
    const ids = hashed.ok ? hashed.out.trim().split("\n") : [];
    toHash.forEach((t, i) => {
      let id = ids.length === toHash.length ? ids[i] : null;
      if (!id) {
        try {
          id = blobId(fs.readFileSync(path.join(top, t.rel)));
        } catch {
          id = null;
        }
      }
      overlay[t.rel] = id === null ? null : id + t.suffix;
    });
  }
  return { kind: "git", top, head, overlay, untracked };
}

function captureTree(root) {
  const files = {};
  let count = 0;
  const walk = (dir, prefix) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (!walk(path.join(dir, entry.name), rel)) return false;
      } else if (entry.isFile()) {
        if (++count > MAX_TREE_FILES) return false;
        try {
          const st = fs.statSync(path.join(dir, entry.name));
          files[rel] = `${st.size}:${Math.floor(st.mtimeMs)}`;
        } catch {
          /* vanished mid-walk */
        }
      }
    }
    return true;
  };
  if (!walk(root, "")) return { kind: "tree", top: root, opaque: randomUUID() };
  return { kind: "tree", top: root, files };
}

export function captureState(dir) {
  const top = gitTop(dir);
  return top ? captureGit(top) : captureTree(dir);
}

function sameMap(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => k in b && a[k] === b[k]);
}

// path -> blob id (+x) for the given paths as they are in `commit`.
function blobsAt(top, commit, paths) {
  const map = new Map();
  if (!commit || paths.length === 0) return map;
  for (let i = 0; i < paths.length; i += 200) {
    const r = git(top, ["ls-tree", "-z", "-r", commit, "--", ...paths.slice(i, i + 200)]);
    if (!r.ok) return null;
    for (const row of r.out.split("\0")) {
      const tab = row.indexOf("\t");
      if (tab === -1) continue;
      const [mode, type, id] = row.slice(0, tab).split(" ");
      if (type !== "blob") continue;
      map.set(row.slice(tab + 1), id + (mode === "100755" && process.platform !== "win32" ? "+x" : ""));
    }
  }
  return map;
}

export function sameContent(a, b) {
  if (!a || !b || a.kind !== b.kind || a.opaque || b.opaque) return false;
  if (a.kind === "tree") return sameMap(a.files, b.files);
  if (a.top !== b.top) return false;
  if (a.head === b.head) return sameMap(a.overlay, b.overlay);

  // Different commits: every path that could differ must resolve to the same blob.
  const top = b.top;
  const between = git(top, ["diff", "--name-only", "-z", "--no-renames", a.head || EMPTY_TREE, b.head || EMPTY_TREE]);
  if (!between.ok) return false;
  const paths = new Set([...Object.keys(a.overlay), ...Object.keys(b.overlay)]);
  for (const p of between.out.split("\0")) if (p) paths.add(p);
  if (paths.size > MAX_COMPARE) return false;
  const all = [...paths];
  const inA = blobsAt(top, a.head, all.filter((p) => !(p in a.overlay)));
  const inB = blobsAt(top, b.head, all.filter((p) => !(p in b.overlay)));
  if (!inA || !inB) return false;
  for (const p of all) {
    const ca = p in a.overlay ? a.overlay[p] : inA.get(p) ?? null;
    const cb = p in b.overlay ? b.overlay[p] : inB.get(p) ?? null;
    if (ca !== cb) return false;
  }
  return true;
}

const GUARDED_SOURCE = /\.([cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|swift|php|vue|svelte)$/;

// What this session added and deleted, for the guards. `baseline` is the state
// recorded when the session started, when there is one.
export function sessionChanges(current, baseline) {
  if (!current || current.kind !== "git" || current.opaque) return { added: [], deleted: [] };
  const top = current.top;
  const sameBase = baseline && baseline.kind === "git" && !baseline.opaque;
  let base = sameBase ? baseline.head : current.head;
  if (base && !git(top, ["cat-file", "-e", `${base}^{commit}`]).ok) base = current.head;
  base = base || EMPTY_TREE;

  // Only files this session touched: a path whose content is as it was at the start is not ours.
  const untouched = (file) =>
    sameBase && baseline.head === current.head && file in baseline.overlay && baseline.overlay[file] === current.overlay[file];

  const diff = git(top, ["diff", "-U0", "--no-color", "--no-renames", "--no-ext-diff", base, "--"]);
  let added = diff.ok ? parseAddedLines(diff.out) : [];
  for (const rel of current.untracked || []) {
    if (!(isTestFile(rel) || GUARDED_SOURCE.test(rel))) continue;
    try {
      const st = fs.statSync(path.join(top, rel));
      if (st.size > 512 * 1024) continue;
      fs.readFileSync(path.join(top, rel), "utf8")
        .split("\n")
        .forEach((text, i) => added.push({ file: rel, line: i + 1, text }));
    } catch {
      /* unreadable: nothing to guard */
    }
  }
  added = added.filter((a) => !untouched(a.file));

  const gone = git(top, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=D", base, "--"]);
  const deleted = (gone.ok ? gone.out.split("\0").filter(Boolean) : []).filter((f) => !untouched(f));
  return { added, deleted };
}
