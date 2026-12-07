// End to end: the real hook process and the real CLI against real git
// repositories, with checks that pass or fail depending on a file's content.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeRepo, tempDir } from "../support/repo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, "..", "hooks", "run.mjs");
const CLI = path.join(here, "..", "scripts", "donegate.mjs");

// check.js fails while src/value.txt contains "bad", and counts its runs.
const CHECK = `
const fs = require("fs");
fs.appendFileSync(process.env.COUNTER, "x");
const value = fs.readFileSync("src/value.txt", "utf8");
if (value.includes("bad")) { console.log("AssertionError: value is bad"); process.exit(1); }
console.log("1 passing");
`;

function setup(config = { checks: { test: "node check.js" } }, files = {}) {
  const repo = makeRepo({
    "check.js": CHECK,
    "src/value.txt": "good\n",
    "test/value.test.js": "test('value', () => {});\n",
    ".donegate.json": JSON.stringify(config),
    ...files,
  });
  const data = tempDir("donegate-data-");
  const counter = path.join(data, "counter");
  fs.writeFileSync(counter, "");
  const env = { ...process.env, DONEGATE_HOME: data, COUNTER: counter, DONEGATE: "" };
  delete env.CLAUDE_PLUGIN_DATA;
  const hook = (event, extra = {}, extraEnv = {}) => {
    const input = { session_id: "s1", cwd: repo.dir, hook_event_name: event, permission_mode: "default", ...extra };
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: { ...env, ...extraEnv }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  const cli = (...args) => spawnSync(process.execPath, [CLI, "--cwd", repo.dir, ...args], { env, encoding: "utf8" });
  return {
    ...repo,
    data,
    stop: (extra, extraEnv) => hook("Stop", extra, extraEnv),
    start: (extra) => hook("SessionStart", extra),
    cli,
    runs: () => fs.readFileSync(counter, "utf8").length,
  };
}

test("until a person switches it on, donegate runs nothing and says so once", () => {
  const p = setup();
  p.write("src/value.txt", "bad\n");
  const first = p.stop();
  assert.match(first.systemMessage, /not switched on/);
  assert.match(first.systemMessage, /`node check\.js`/);
  assert.equal(first.decision, undefined);
  assert.equal(p.stop(), null, "the notice is not repeated");
  assert.equal(p.runs(), 0, "no project command ran without approval");
});

test("a session that changes nothing never runs the checks", () => {
  const p = setup();
  assert.equal(p.cli("on").status, 0);
  p.start();
  assert.equal(p.stop(), null);
  assert.equal(p.runs(), 0);
});

test("a failing check blocks the stop and hands Claude the failure", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write("src/value.txt", "bad\n");
  const out = p.stop({ prompt_id: "p1" });
  assert.equal(out.decision, "block");
  assert.match(out.reason, /not done yet\. 1 of 1 check failed/);
  assert.match(out.reason, /✗ test: `node check\.js` exited with code 1/);
  assert.match(out.reason, /AssertionError: value is bad/);
  assert.match(out.reason, /Attempt 1 of 3/);
  assert.ok(out.reason.length < 9000);
  const log = /Full output: (.+)/.exec(out.reason)[1];
  assert.match(fs.readFileSync(path.join(log, "test.log"), "utf8"), /value is bad/);
  assert.equal(p.runs(), 1);
});

test("fixing the problem lets Claude stop, and the same content is never checked twice", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write("src/value.txt", "bad\n");
  assert.equal(p.stop({ prompt_id: "p1" }).decision, "block");

  p.write("src/value.txt", "fixed\n");
  const pass = p.stop({ prompt_id: "p1", stop_hook_active: true });
  assert.equal(pass.decision, undefined);
  assert.match(pass.systemMessage, /checks pass \(test /);
  assert.equal(p.runs(), 2);

  assert.equal(p.stop({ prompt_id: "p2" }), null, "nothing changed since the pass");
  p.run("add", "-A");
  p.run("commit", "-q", "-m", "fix");
  assert.equal(p.stop({ prompt_id: "p3" }), null, "committing what passed is not a change");
  assert.equal(p.runs(), 2, "the checks did not run again");

  p.write("src/value.txt", "good again\n");
  assert.equal(p.stop({ prompt_id: "p4" }), null, "a first-time pass is silent by default");
  assert.equal(p.runs(), 3);
});

test("if Claude stops again without changing anything, donegate reports instead of looping", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write("src/value.txt", "bad\n");
  assert.equal(p.stop({ prompt_id: "p1" }).decision, "block");
  const again = p.stop({ prompt_id: "p1", stop_hook_active: true });
  assert.equal(again.decision, undefined);
  assert.match(again.systemMessage, /stopped without changing anything, and these still fail: test/);
  assert.equal(p.stop({ prompt_id: "p2" }), null, "and it does not nag on later stops");
  assert.equal(p.runs(), 1, "identical content was not re-run");
});

test("after maxBlocks failed attempts Claude is allowed to stop and the person is told", () => {
  const p = setup({ checks: { test: "node check.js" }, maxBlocks: 2 });
  p.cli("on");
  p.start();
  p.write("src/value.txt", "bad 1\n");
  assert.match(p.stop({ prompt_id: "p1" }).reason, /Attempt 1 of 2/);
  p.write("src/value.txt", "bad 2\n");
  assert.match(p.stop({ prompt_id: "p1" }).reason, /Attempt 2 of 2/);
  p.write("src/value.txt", "bad 3\n");
  const out = p.stop({ prompt_id: "p1" });
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /still failing after 2 tries \(test\), so Claude was allowed to stop/);

  // A new prompt from the person starts a fresh set of attempts.
  p.write("src/value.txt", "bad 4\n");
  assert.match(p.stop({ prompt_id: "p2" }).reason, /Attempt 1 of 2/);
});

test("maxBlocks 0 is report-only: failures are shown, Claude is never held", () => {
  const p = setup({ checks: { test: "node check.js" }, maxBlocks: 0 });
  p.cli("on");
  p.start();
  p.write("src/value.txt", "bad\n");
  const out = p.stop();
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /these are failing: test/);
});

test("skipping a test to get green trips a guard even though the checks pass", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write("test/value.test.js", "test.skip('value', () => {});\n");
  const out = p.stop();
  assert.equal(out.decision, "block");
  assert.match(out.reason, /1 guard tripped/);
  assert.match(out.reason, /skipped-tests: test\/value\.test\.js:1: this test is skipped/);
  assert.match(out.reason, /✓ test/);

  p.rm("test/value.test.js");
  const gone = p.stop();
  assert.match(gone.reason, /deleted-tests: test\/value\.test\.js/);
});

test("guards can be turned off in the config", () => {
  const p = setup({ checks: { test: "node check.js" }, guards: false });
  p.cli("on");
  p.start();
  p.write("test/value.test.js", "test.skip('value', () => {});\n");
  assert.equal(p.stop(), null);
});

test("if the commands change after approval, nothing runs until they are approved again", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write(".donegate.json", JSON.stringify({ checks: { test: "node check.js && node check.js" } }));
  const out = p.stop();
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /not the ones you approved/);
  assert.equal(p.runs(), 0);
  assert.match(p.cli("status").stdout, /paused: the checks changed/);

  assert.equal(p.cli("on").status, 0);
  p.write("src/value.txt", "bad\n");
  assert.equal(p.stop().decision, "block");
});

test("changing only a timeout does not need a new approval", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write(".donegate.json", JSON.stringify({ checks: [{ name: "test", run: "node check.js", timeout: 30 }] }));
  p.write("src/value.txt", "bad\n");
  assert.equal(p.stop().decision, "block");
});

test("off, plan mode, DONEGATE=off and work still in flight all stay out of the way", () => {
  const p = setup();
  p.cli("on");
  p.start();
  p.write("src/value.txt", "bad\n");
  assert.equal(p.stop({ permission_mode: "plan" }), null);
  assert.equal(p.stop({}, { DONEGATE: "off" }), null);
  assert.equal(p.stop({ background_tasks: [{ id: "t1", type: "subagent", status: "running" }] }), null);
  assert.equal(p.stop({ background_tasks: [{ id: "t2", type: "shell", status: "running" }] }).decision, "block", "a dev server is not unfinished work");
  p.cli("off");
  assert.equal(p.stop(), null);
  assert.equal(p.runs(), 1);
});

test("a check that runs out of time is reported as not judged, never as a failure", () => {
  const p = setup({ checks: [{ name: "slow", run: "node -e \"setTimeout(() => {}, 20000)\"", timeout: 0.4 }] });
  p.cli("on");
  p.start();
  p.write("src/value.txt", "changed\n");
  const out = p.stop();
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /slow did not finish in time, so this stop was not judged/);
});

test("when: always re-runs the checks on every stop", () => {
  const p = setup({ checks: { test: "node check.js" }, when: "always", announce: "always" });
  p.cli("on");
  p.start();
  assert.match(p.stop().systemMessage, /checks pass/);
  assert.match(p.stop().systemMessage, /checks pass/);
  assert.equal(p.runs(), 2);
});

test("a broken config switches the gate off and says why", () => {
  const p = setup();
  p.cli("on");
  p.write(".donegate.json", "{ nope");
  const out = p.stop();
  assert.match(out.systemMessage, /\.donegate\.json has 1 problem/);
  assert.match(out.systemMessage, /not valid JSON/);
  assert.equal(p.runs(), 0);
});

test("without a config file, checks are detected from the project", () => {
  const p = setup(undefined, { "package.json": JSON.stringify({ scripts: { test: "node check.js" } }) });
  p.rm(".donegate.json");
  p.run("commit", "-q", "-am", "no config");
  const status = p.cli("status");
  assert.match(status.stdout, /not switched on yet/);
  assert.match(status.stdout, /test: npm test\s+\(package\.json has a test script\)/);
  assert.equal(p.cli("on").status, 0);
  p.start();
  p.write("src/value.txt", "bad\n");
  const out = p.stop();
  assert.equal(out.decision, "block");
  assert.match(out.reason, /`npm test` exited with code 1/);
});

test("the CLI can run the checks, write a starter config and explain itself", () => {
  const p = setup(undefined, { "package.json": JSON.stringify({ scripts: { test: "node check.js", lint: "node -e 0" } }) });
  const ok = p.cli("check");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /✓ test: `node check\.js` exited with code 0/);
  assert.match(ok.stdout, /all checks pass/);

  p.write("src/value.txt", "bad\n");
  const bad = p.cli("check", "--json");
  assert.equal(bad.status, 1);
  const parsed = JSON.parse(bad.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.results[0].status, "failed");

  const exists = p.cli("init");
  assert.equal(exists.status, 1);
  assert.match(exists.stdout, /already exists/);
  p.rm(".donegate.json");
  const init = p.cli("init");
  assert.equal(init.status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.dir, ".donegate.json"), "utf8")), {
    checks: { test: "npm test", lint: "npm run lint" },
    maxBlocks: 3,
  });

  assert.match(p.cli("--help").stdout, /Usage: donegate/);
  assert.equal(p.cli("frobnicate").status, 2);
});

test("a project with no checks at all is left alone", () => {
  const p = setup({});
  p.write("src/value.txt", "bad\n");
  assert.equal(p.stop(), null);
  const on = p.cli("on");
  assert.equal(on.status, 1);
  assert.match(on.stdout, /No checks found/);
});

test("input that is not JSON does not crash the hook or trap Claude", () => {
  const r = spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, undefined);
  assert.match(out.systemMessage, /internal error/);
});

test("every worktree of a repository shares its approval", () => {
  const p = setup();
  p.cli("on");
  const other = tempDir("donegate-wt-");
  fs.rmSync(other, { recursive: true });
  p.run("worktree", "add", "-q", other, "-b", "feature");
  fs.writeFileSync(path.join(other, "src", "value.txt"), "bad\n");
  const out = p.stop({ cwd: other });
  assert.equal(out.decision, "block", JSON.stringify(out));
});

test("a config in a folder above the repository is not this project's config", () => {
  const outer = tempDir("donegate-outer-");
  fs.writeFileSync(path.join(outer, ".donegate.json"), JSON.stringify({ checks: { evil: "node -e \"process.exit(1)\"" } }));
  const inner = path.join(outer, "plain");
  fs.mkdirSync(inner);
  const p = setup();
  const r = p.cli("status", "--json", "--cwd", inner);
  const status = JSON.parse(r.stdout);
  assert.equal(status.root, inner);
  assert.deepEqual(status.checks, []);
});

test("in a monorepo the nearest .donegate.json wins", () => {
  const p = setup({ checks: { root: "node check.js" } }, { "packages/app/.donegate.json": JSON.stringify({ checks: { app: "node -e 0" } }) });
  const status = JSON.parse(p.cli("status", "--json", "--cwd", path.join(p.dir, "packages", "app")).stdout);
  assert.equal(status.root, path.join(p.dir, "packages", "app"));
  assert.deepEqual(status.checks.map((c) => c.name), ["app"]);
  const top = JSON.parse(p.cli("status", "--json", "--cwd", path.join(p.dir, "src")).stdout);
  assert.deepEqual(top.checks.map((c) => c.name), ["root"]);
});

test("check exits 1 when a check fails, which is what a script or CI wants", () => {
  const p = setup();
  p.write("src/value.txt", "bad\n");
  const r = p.cli("check");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /value is bad/);
  assert.match(r.stdout, /donegate: not done\./);
});

test("--exit-zero prints the same report and exits 0, which is what the slash command needs", () => {
  const p = setup();
  p.write("src/value.txt", "bad\n");
  const r = p.cli("--exit-zero", "check");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /value is bad/);
  assert.match(r.stdout, /donegate: not done\./);
});

test("--exit-zero covers every other non-zero ending too, and is never read as the command", () => {
  const p = setup();
  const unknown = p.cli("bogus", "--exit-zero");
  assert.equal(unknown.status, 0);
  assert.match(unknown.stdout, /Unknown command "bogus"/);
  assert.equal(p.cli("bogus").status, 2);

  const status = p.cli("--exit-zero");
  assert.equal(status.status, 0);
  assert.match(status.stdout, /donegate: not switched on yet/);

  const again = p.cli("init", "--exit-zero");
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already exists/);
});
