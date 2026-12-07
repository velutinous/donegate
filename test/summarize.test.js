import { test } from "node:test";
import assert from "node:assert/strict";
import { stripAnsi, summarize, clip } from "../lib/summarize.js";

test("stripAnsi removes colour codes and cursor movement", () => {
  assert.equal(stripAnsi("\u001b[31mFAIL\u001b[0m test/a.js"), "FAIL test/a.js");
  assert.equal(stripAnsi("\u001b[2K\u001b[1Gdone"), "done");
  assert.equal(stripAnsi("\u001b]8;;https://x.test\u0007link\u001b]8;;\u0007"), "link");
});

test("stripAnsi keeps only the final state of a carriage-return progress line", () => {
  assert.equal(stripAnsi("10%\r50%\r100%\nnext"), "100%\nnext");
});

test("short output is returned whole", () => {
  const out = summarize("one\ntwo\nthree\n");
  assert.equal(out, "one\ntwo\nthree");
});

test("long output keeps the failure lines and the tail, and says what it dropped", () => {
  const lines = [];
  for (let i = 1; i <= 300; i++) lines.push(`ok ${i} - passes`);
  lines[119] = "not ok 120 - adds numbers";
  lines[120] = "  AssertionError: expected 3, got -1";
  lines.push("# tests 300", "# pass 299", "# fail 1");
  const out = summarize(lines.join("\n"), { maxLines: 20 });
  const kept = out.split("\n");
  assert.ok(kept.length <= 24, `kept ${kept.length} lines`);
  assert.match(out, /not ok 120 - adds numbers/);
  assert.match(out, /AssertionError: expected 3, got -1/);
  assert.match(out, /# fail 1/);
  assert.match(out, /… \d+ lines omitted/);
  assert.doesNotMatch(out, /ok 5 - passes/);
});

test("the lines around a failure come with it", () => {
  const lines = [];
  for (let i = 1; i <= 200; i++) lines.push(`line ${i}`);
  lines[99] = "TypeError: x is not a function";
  lines[100] = "    at run (src/x.js:3:1)";
  const out = summarize(lines.join("\n"), { maxLines: 12 });
  assert.match(out, /line 99\nTypeError: x is not a function\n {4}at run/);
});

test("output with no recognisable failure falls back to head and tail", () => {
  const lines = [];
  for (let i = 1; i <= 100; i++) lines.push(`row ${i}`);
  const out = summarize(lines.join("\n"), { maxLines: 10 });
  assert.match(out, /^row 1\n/);
  assert.match(out, /row 100$/);
  assert.match(out, /… \d+ lines omitted/);
});

test("summarize respects a character budget even for very long lines", () => {
  const out = summarize("x".repeat(50_000) + "\nError: boom", { maxChars: 500 });
  assert.ok(out.length <= 520, `length ${out.length}`);
  assert.match(out, /Error: boom/);
});

test("clip shortens a single line in the middle", () => {
  assert.equal(clip("abcdef", 10), "abcdef");
  const c = clip("a".repeat(100), 21);
  assert.equal(c.length, 21);
  assert.match(c, /^a+…a+$/);
});
