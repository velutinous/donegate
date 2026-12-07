import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { runCheck, runChecks } from "../lib/runner.js";

const cwd = os.tmpdir();
const node = (code) => `node -e ${JSON.stringify(code)}`;

test("a passing command passes and its output is captured", async () => {
  const r = await runCheck({ name: "ok", run: node("console.log('hello'); console.error('warn')") }, { cwd, timeoutMs: 10_000 });
  assert.equal(r.status, "passed");
  assert.equal(r.code, 0);
  assert.match(r.output, /hello/);
  assert.match(r.output, /warn/);
});

test("a failing command fails with its exit code", async () => {
  const r = await runCheck({ name: "bad", run: node("console.log('boom'); process.exit(3)") }, { cwd, timeoutMs: 10_000 });
  assert.equal(r.status, "failed");
  assert.equal(r.code, 3);
  assert.match(r.output, /boom/);
});

test("a command that does not exist fails instead of throwing", async () => {
  const r = await runCheck({ name: "missing", run: "definitely-not-a-real-command-xyz" }, { cwd, timeoutMs: 10_000 });
  assert.equal(r.status, "failed");
  assert.notEqual(r.code, 0);
});

test("a command that runs too long is killed, children included", async () => {
  const started = Date.now();
  // The shell starts node, which starts another node: both must die.
  const inner = "setInterval(() => {}, 1000)";
  const outer = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(inner)}], {stdio: 'inherit'}); setInterval(() => {}, 1000)`;
  const r = await runCheck({ name: "slow", run: node(outer) }, { cwd, timeoutMs: 400 });
  assert.equal(r.status, "timeout");
  assert.ok(Date.now() - started < 5000, "returned promptly after the timeout");
});

test("the commands get the environment they are given, and no stdin to wait on", async () => {
  const r = await runCheck(
    { name: "env", run: node("process.stdin.on('data', () => {}); process.stdin.on('end', () => console.log(process.env.CI))") },
    { cwd, env: { ...process.env, CI: "true" }, timeoutMs: 10_000 },
  );
  assert.equal(r.status, "passed");
  assert.match(r.output, /true/);
});

test("a flood of output keeps its start and its end", async () => {
  const code = "for (let i = 0; i < 40000; i++) console.log('line ' + i + ' ' + 'x'.repeat(20)); console.log('THE END')";
  const r = await runCheck({ name: "flood", run: node(code) }, { cwd, timeoutMs: 20_000 });
  assert.equal(r.status, "passed");
  assert.match(r.output, /^line 0 /);
  assert.match(r.output, /THE END\s*$/);
  assert.match(r.output, /bytes of output dropped/);
  assert.ok(r.output.length < 300_000);
});

test("runChecks runs every check in order and reports each", async () => {
  const results = await runChecks(
    [
      { name: "a", run: node("process.exit(1)"), timeout: 10 },
      { name: "b", run: node("process.exit(0)"), timeout: 10 },
    ],
    { cwd, budgetMs: 20_000 },
  );
  assert.deepEqual(results.map((r) => [r.name, r.status]), [["a", "failed"], ["b", "passed"]]);
});

test("failFast skips what comes after the first failure", async () => {
  const results = await runChecks(
    [
      { name: "a", run: node("process.exit(1)"), timeout: 10 },
      { name: "b", run: node("process.exit(0)"), timeout: 10 },
    ],
    { cwd, budgetMs: 20_000, failFast: true },
  );
  assert.deepEqual(results.map((r) => [r.name, r.status]), [["a", "failed"], ["b", "skipped"]]);
});

test("the budget covers the whole run: later checks get what is left", async () => {
  const results = await runChecks(
    [
      { name: "slow", run: node("setTimeout(() => {}, 5000)"), timeout: 10 },
      { name: "never", run: node("process.exit(0)"), timeout: 10 },
    ],
    { cwd, budgetMs: 500 },
  );
  assert.deepEqual(results.map((r) => [r.name, r.status]), [["slow", "timeout"], ["never", "skipped"]]);
});
