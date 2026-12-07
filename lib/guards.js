// Guards: the ways a red check gets turned green without fixing anything.
//
// They look only at what this session added or removed, so an old `.skip`
// that was already in the repository is not the session's problem.

const TEST_FILE = new RegExp(
  [
    "(^|/)(__tests__|tests?|specs?)/", // a test directory
    "[._-](test|spec)\\.[cm]?[jt]sx?$", // math.test.js, math.spec.ts
    "(^|/)test_[^/]+\\.py$", // test_api.py
    "_test\\.(py|go|rb|exs?)$", // api_test.go
    "_spec\\.rb$",
    "Tests?\\.(java|kt|cs|swift)$", // UserTest.java
  ].join("|"),
);

export function isTestFile(file) {
  return TEST_FILE.test(String(file).replace(/\\/g, "/"));
}

const CODE_FILE = /\.([cm]?[jt]sx?|py|rb|go|rs|java|kt|cs|swift|php|vue|svelte)$/;

const SKIPS = [
  { re: /\b(?:describe|it|test|suite|context)\.only\b/, why: "`.only` narrows the run to this test, so the others never run" },
  { re: /\b(?:fit|fdescribe)\s*\(/, why: "a focused test (`fit`/`fdescribe`) hides every other test" },
  { re: /\b(?:describe|it|test|suite|context)\.(?:skip|todo)\b/, why: "this test is skipped" },
  { re: /\b(?:xit|xdescribe|xtest|xcontext)\s*\(/, why: "this test is disabled" },
  { re: /@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.skip\s*\(|@unittest\.skip/, why: "this test is skipped" },
  { re: /\bt\.Skip(?:f|Now)?\s*\(/, why: "this test is skipped" },
  { re: /#\[ignore\b/, why: "this test is ignored" },
  { re: /@(?:Disabled|Ignore)\b/, why: "this test is disabled" },
];

const DEBUGGERS = [
  { re: /^\s*debugger\s*;?\s*$/, ext: /\.([cm]?[jt]sx?|vue|svelte)$/, why: "a `debugger` statement was left in" },
  { re: /\b(?:pdb|ipdb)\.set_trace\s*\(|^\s*breakpoint\s*\(\s*\)\s*$/, ext: /\.py$/, why: "a Python breakpoint was left in" },
  { re: /\bbinding\.(?:pry|irb)\b/, ext: /\.rb$/, why: "a Ruby breakpoint was left in" },
];

const OPT_OUT = /donegate-ignore/;

export const GUARD_NAMES = ["skippedTests", "deletedTests", "conflictMarkers", "debuggers"];

export function runGuards({ added = [], deleted = [], guards = {} } = {}) {
  const on = (name) => guards[name] !== false;
  const found = [];
  for (const { file, line, text } of added) {
    if (OPT_OUT.test(text)) continue;
    // Rust keeps its tests beside the code, so #[ignore] counts in any .rs file.
    const testish = isTestFile(file) || /\.rs$/.test(file);
    if (on("skippedTests") && testish) {
      const hit = SKIPS.find((s) => s.re.test(text));
      if (hit) {
        found.push({ guard: "skipped-tests", file, line, text: text.trim(), message: hit.why });
        continue;
      }
    }
    if (on("conflictMarkers") && /^(?:<{7}|>{7}) /.test(text)) {
      found.push({ guard: "conflict-markers", file, line, text: text.trim(), message: "an unresolved merge conflict marker" });
      continue;
    }
    if (on("debuggers") && CODE_FILE.test(file)) {
      const hit = DEBUGGERS.find((d) => d.ext.test(file) && d.re.test(text));
      if (hit) found.push({ guard: "debuggers", file, line, text: text.trim(), message: hit.why });
    }
  }
  if (on("deletedTests")) {
    for (const file of deleted) {
      if (isTestFile(file)) {
        found.push({ guard: "deleted-tests", file, line: 0, text: "", message: "this test file was deleted" });
      }
    }
  }
  return found;
}
