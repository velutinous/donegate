// Test support: a throwaway git repository in the temp folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const made = [];
process.on("exit", () => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

export function tempDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

export function makeRepo(files = { "src/a.js": "export const a = 1;\n", "test/a.test.js": "test('a', () => {});\n" }) {
  const dir = tempDir("donegate-");
  const run = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.test");
  run("config", "user.name", "T");
  run("config", "commit.gpgsign", "false");
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  run("add", "-A");
  run("commit", "-q", "-m", "first");
  return { dir, run, write, rm: (rel) => fs.rmSync(path.join(dir, rel)) };
}

