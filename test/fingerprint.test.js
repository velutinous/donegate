import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { captureState, sameContent, sessionChanges } from "../lib/fingerprint.js";
import { runGuards } from "../lib/guards.js";
import { makeRepo, tempDir } from "../support/repo.js";

test("a clean tree equals itself, and an edit makes it different", () => {
  const repo = makeRepo();
  const clean = captureState(repo.dir);
  assert.equal(clean.kind, "git");
  assert.deepEqual(clean.overlay, {});
  assert.equal(sameContent(clean, captureState(repo.dir)), true);

  repo.write("src/a.js", "export const a = 2;\n");
  const edited = captureState(repo.dir);
  assert.deepEqual(Object.keys(edited.overlay), ["src/a.js"]);
  assert.equal(sameContent(clean, edited), false);

  // Editing the same file again is a different state, even though git status reads the same.
  repo.write("src/a.js", "export const a = 3;\n");
  assert.equal(sameContent(edited, captureState(repo.dir)), false);

  // Putting the content back is the original state again.
  repo.write("src/a.js", "export const a = 1;\n");
  assert.equal(sameContent(clean, captureState(repo.dir)), true);
});

test("untracked files and deletions are part of the state", () => {
  const repo = makeRepo();
  const clean = captureState(repo.dir);
  repo.write("src/new.js", "export const n = 1;\n");
  const withNew = captureState(repo.dir);
  assert.deepEqual(withNew.untracked, ["src/new.js"]);
  assert.equal(sameContent(clean, withNew), false);
  repo.write("src/new.js", "export const n = 2;\n");
  assert.equal(sameContent(withNew, captureState(repo.dir)), false);

  repo.rm("src/new.js");
  repo.rm("test/a.test.js");
  const withGone = captureState(repo.dir);
  assert.equal(withGone.overlay["test/a.test.js"], null);
  assert.equal(sameContent(clean, withGone), false);
});

test("committing work that was already seen is not a change", () => {
  const repo = makeRepo();
  repo.write("src/a.js", "export const a = 2;\n");
  repo.write("src/new.js", "export const n = 1;\n");
  repo.rm("test/a.test.js");
  const dirty = captureState(repo.dir);

  repo.run("add", "-A");
  const staged = captureState(repo.dir);
  assert.equal(sameContent(dirty, staged), true, "staging changes nothing");

  repo.run("commit", "-q", "-m", "second");
  const committed = captureState(repo.dir);
  assert.notEqual(committed.head, dirty.head);
  assert.deepEqual(committed.overlay, {});
  assert.equal(sameContent(dirty, committed), true, "same content, now committed");
  assert.equal(sameContent(committed, dirty), true, "and the comparison is symmetric");

  repo.write("src/a.js", "export const a = 99;\n");
  assert.equal(sameContent(dirty, captureState(repo.dir)), false, "a real edit after the commit");
});

test("a commit that adds something the earlier state did not have is a change", () => {
  const repo = makeRepo();
  repo.write("src/a.js", "export const a = 2;\n");
  const dirty = captureState(repo.dir);
  repo.write("src/extra.js", "export const e = 1;\n");
  repo.run("add", "-A");
  repo.run("commit", "-q", "-m", "second");
  assert.equal(sameContent(dirty, captureState(repo.dir)), false);
});

test("switching to another branch and back is the same state", () => {
  const repo = makeRepo();
  const before = captureState(repo.dir);
  repo.run("checkout", "-q", "-b", "other");
  repo.write("src/a.js", "export const a = 5;\n");
  repo.run("commit", "-q", "-am", "other work");
  assert.equal(sameContent(before, captureState(repo.dir)), false);
  repo.run("checkout", "-q", "main");
  assert.equal(sameContent(before, captureState(repo.dir)), true);
});

test("making a file executable is a change", { skip: process.platform === "win32" }, () => {
  const repo = makeRepo();
  const before = captureState(repo.dir);
  fs.chmodSync(path.join(repo.dir, "src/a.js"), 0o755);
  const after = captureState(repo.dir);
  assert.equal(sameContent(before, after), false);
  repo.run("commit", "-q", "-am", "chmod");
  assert.equal(sameContent(after, captureState(repo.dir)), true);
});

test("a folder that is not a git repository is compared by size and time", () => {
  const dir = tempDir("donegate-plain-");
  fs.writeFileSync(path.join(dir, "a.txt"), "one");
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "node_modules", "x.js"), "ignored");
  const before = captureState(dir);
  assert.equal(before.kind, "tree");
  assert.deepEqual(Object.keys(before.files), ["a.txt"]);
  assert.equal(sameContent(before, captureState(dir)), true);
  fs.writeFileSync(path.join(dir, "a.txt"), "longer");
  assert.equal(sameContent(before, captureState(dir)), false);
});

test("sessionChanges reports what was added and deleted since the session began", () => {
  const repo = makeRepo();
  const baseline = captureState(repo.dir);
  repo.write("test/a.test.js", "test.skip('a', () => {});\n");
  repo.write("test/b.test.js", "test.only('b', () => {});\n"); // untracked
  repo.write("src/a.js", "export const a = 1;\ndebugger;\n");
  repo.run("add", "src/a.js");
  repo.run("commit", "-q", "-m", "mid-session commit");
  repo.write("test/c.test.js", "x");
  repo.run("add", "-A");
  repo.run("commit", "-q", "-m", "add c");
  repo.rm("test/c.test.js");

  const current = captureState(repo.dir);
  const { added, deleted } = sessionChanges(current, baseline);
  const found = runGuards({ added, deleted });
  assert.deepEqual(
    found.map((f) => [f.guard, f.file, f.line]).sort(),
    [
      ["debuggers", "src/a.js", 2],
      ["skipped-tests", "test/a.test.js", 1],
      ["skipped-tests", "test/b.test.js", 1],
    ],
  );
  // c.test.js was created and removed within the session: nothing was lost.
  assert.deepEqual(deleted, []);

  repo.rm("test/a.test.js");
  const later = sessionChanges(captureState(repo.dir), baseline);
  assert.deepEqual(later.deleted, ["test/a.test.js"]);
});

test("changes that were already there when the session began are not the session's", () => {
  const repo = makeRepo();
  repo.write("test/a.test.js", "test.skip('a', () => {});\n"); // dirty before the session
  const baseline = captureState(repo.dir);
  repo.write("src/a.js", "export const a = 2;\n");
  const { added } = sessionChanges(captureState(repo.dir), baseline);
  assert.deepEqual(runGuards({ added }), []);
  assert.deepEqual(added.map((a) => a.file), ["src/a.js"]);
});
