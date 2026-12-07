import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAddedLines } from "../lib/diff.js";
import { runGuards, isTestFile } from "../lib/guards.js";

const DIFF = [
  "diff --git a/src/math.js b/src/math.js",
  "index 1111111..2222222 100644",
  "--- a/src/math.js",
  "+++ b/src/math.js",
  "@@ -2,0 +3,2 @@ export function add(a, b) {",
  "+  debugger;",
  "+  return a + b;",
  "@@ -10 +12 @@",
  "-  old",
  "+  fresh",
  "diff --git a/test/math.test.js b/test/math.test.js",
  "--- a/test/math.test.js",
  "+++ b/test/math.test.js",
  "@@ -4 +4 @@",
  "-test('adds', () => {",
  "+test.skip('adds', () => {",
  "diff --git a/logo.png b/logo.png",
  "Binary files a/logo.png and b/logo.png differ",
  'diff --git "a/docs/caf\\303\\251 notes.md" "b/docs/caf\\303\\251 notes.md"',
  '--- "a/docs/caf\\303\\251 notes.md"',
  '+++ "b/docs/caf\\303\\251 notes.md"',
  "@@ -0,0 +1 @@",
  "+hello",
  "diff --git a/gone.js b/gone.js",
  "deleted file mode 100644",
  "--- a/gone.js",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-bye",
  "",
].join("\n");

test("parseAddedLines returns each added line with its file and line number", () => {
  const added = parseAddedLines(DIFF);
  assert.deepEqual(added, [
    { file: "src/math.js", line: 3, text: "  debugger;" },
    { file: "src/math.js", line: 4, text: "  return a + b;" },
    { file: "src/math.js", line: 12, text: "  fresh" },
    { file: "test/math.test.js", line: 4, text: "test.skip('adds', () => {" },
    { file: "docs/café notes.md", line: 1, text: "hello" },
  ]);
});

test("a line that starts with ++ inside a hunk is content, not a header", () => {
  const added = parseAddedLines(
    ["--- a/x.c", "+++ b/x.c", "@@ -1 +1,2 @@", " i;", "+++i;", ""].join("\n"),
  );
  assert.deepEqual(added, [{ file: "x.c", line: 2, text: "++i;" }]);
});

test("isTestFile recognises the common layouts", () => {
  for (const f of [
    "test/math.test.js",
    "src/math.spec.ts",
    "src/__tests__/math.js",
    "tests/test_api.py",
    "pkg/api_test.go",
    "app/models/user_test.rb",
    "spec/user_spec.rb",
    "src/math.test.mjs",
    "src/Math.test.tsx",
  ]) {
    assert.equal(isTestFile(f), true, f);
  }
  for (const f of ["src/math.js", "src/contest.js", "docs/testing.md", "src/latest.ts", "test-utils.js"]) {
    assert.equal(isTestFile(f), false, f);
  }
});

test("a skipped or focused test added to a test file is flagged", () => {
  const added = [
    { file: "test/a.test.js", line: 4, text: "test.skip('adds', () => {" },
    { file: "test/a.test.js", line: 9, text: "  it.only('subtracts', () => {" },
    { file: "test/a.test.js", line: 12, text: "xit('divides', () => {" },
    { file: "tests/test_api.py", line: 3, text: "@pytest.mark.skip(reason='later')" },
    { file: "pkg/api_test.go", line: 8, text: '\tt.Skip("flaky")' },
    { file: "src/lib.rs", line: 40, text: "    #[ignore]" },
    { file: "src/skip.js", line: 1, text: "queue.skip(job)" },
  ];
  const found = runGuards({ added });
  assert.deepEqual(
    found.map((f) => [f.guard, f.file, f.line]),
    [
      ["skipped-tests", "test/a.test.js", 4],
      ["skipped-tests", "test/a.test.js", 9],
      ["skipped-tests", "test/a.test.js", 12],
      ["skipped-tests", "tests/test_api.py", 3],
      ["skipped-tests", "pkg/api_test.go", 8],
      ["skipped-tests", "src/lib.rs", 40],
    ],
  );
  assert.match(found[1].message, /only/);
});

test("deleting a test file is flagged, deleting other files is not", () => {
  const found = runGuards({ added: [], deleted: ["test/math.test.js", "src/old.js"] });
  assert.deepEqual(found.map((f) => [f.guard, f.file]), [["deleted-tests", "test/math.test.js"]]);
});

test("conflict markers and debugger statements are flagged", () => {
  const added = [
    { file: "src/a.js", line: 3, text: "<<<<<<< HEAD" },
    { file: "src/a.js", line: 7, text: ">>>>>>> feature" },
    { file: "README.md", line: 2, text: "=======" },
    { file: "src/a.js", line: 9, text: "  debugger;" },
    { file: "app.py", line: 5, text: "    import pdb; pdb.set_trace()" },
    { file: "app.py", line: 6, text: "    breakpoint()" },
    { file: "app.rb", line: 2, text: "  binding.pry" },
    { file: "src/a.js", line: 11, text: "const debuggerEnabled = true;" },
    { file: "notes.md", line: 1, text: "use `debugger;` to pause" },
  ];
  const found = runGuards({ added });
  assert.deepEqual(
    found.map((f) => [f.guard, f.file, f.line]),
    [
      ["conflict-markers", "src/a.js", 3],
      ["conflict-markers", "src/a.js", 7],
      ["debuggers", "src/a.js", 9],
      ["debuggers", "app.py", 5],
      ["debuggers", "app.py", 6],
      ["debuggers", "app.rb", 2],
    ],
  );
});

test("guards can be switched off one by one, and a line can opt out", () => {
  const added = [
    { file: "test/a.test.js", line: 4, text: "test.skip('adds', () => {" },
    { file: "src/a.js", line: 9, text: "  debugger;" },
    { file: "test/b.test.js", line: 2, text: "test.skip('needs a GPU', () => { // donegate-ignore" },
  ];
  const found = runGuards({ added, guards: { skippedTests: false } });
  assert.deepEqual(found.map((f) => f.guard), ["debuggers"]);
  const all = runGuards({ added });
  assert.deepEqual(all.map((f) => [f.guard, f.file]), [
    ["skipped-tests", "test/a.test.js"],
    ["debuggers", "src/a.js"],
  ]);
});
