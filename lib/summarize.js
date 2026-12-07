// Turn a wall of check output into the part worth reading.
//
// A failing test run can print thousands of lines; a hook's message to Claude
// is capped at 10,000 characters. So we strip terminal control codes, keep the
// lines that look like failures (with a little context) and the tail, where
// most tools print their summary, and say how much was left out.

const ANSI = new RegExp(
  [
    "\\u001b\\[[0-?]*[ -/]*[@-~]", // CSI … (colours, cursor movement, erase)
    "\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)", // OSC … BEL/ST (titles, hyperlinks)
    "\\u001b[@-Z\\\\-_]", // two-character escapes
  ].join("|"),
  "g",
);

export function stripAnsi(text) {
  const clean = String(text).replace(ANSI, "");
  // A progress bar redraws one line with carriage returns: keep its last state.
  return clean
    .split("\n")
    .map((line) => {
      const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
      const at = trimmed.lastIndexOf("\r");
      return at === -1 ? trimmed : trimmed.slice(at + 1);
    })
    .join("\n");
}

export function clip(line, max) {
  if (line.length <= max) return line;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return line.slice(0, head) + "…" + line.slice(line.length - (keep - head));
}

const INTERESTING = new RegExp(
  [
    "error", // also TypeError, AssertionError, "3 errors"
    "\\bfail(ed|ure|ures|ing)?\\b",
    "\\bnot ok\\b",
    "✗|✖|✘|×",
    "\\bassert",
    "\\bexception\\b",
    "\\btraceback\\b",
    "\\bpanic(ked)?\\b",
    "\\bexpected\\b",
    "\\breceived\\b",
    "\\bTS\\d{3,5}\\b",
    "\\bwarning\\b.*\\bunused\\b",
    "^\\s*\\d+ (problems?|errors?)\\b",
    "^E\\s", // pytest assertion lines
    "^---\\s*FAIL",
  ].join("|"),
  "i",
);

const NOT_INTERESTING = /^\s*(#\s*)?(fail(ed|ures)?|errors?)\s*[:=]?\s*0\b|\b0 (errors?|failed|failures|problems)\b/i;

export function summarize(text, { maxLines = 40, maxChars = 2400, tail = 8, lineMax = 240 } = {}) {
  const lines = stripAnsi(text).replace(/\s+$/, "").split("\n");
  if (lines.length <= maxLines && lines.join("\n").length <= maxChars) return lines.join("\n");

  const keep = new Set();
  const tailStart = Math.max(0, lines.length - tail);
  for (let i = tailStart; i < lines.length; i++) keep.add(i);

  const hits = [];
  for (let i = 0; i < tailStart; i++) {
    if (INTERESTING.test(lines[i]) && !NOT_INTERESTING.test(lines[i])) hits.push(i);
  }
  if (hits.length === 0) {
    // Nothing recognisable: show how it started and how it ended.
    const head = Math.max(1, maxLines - tail);
    for (let i = 0; i < Math.min(head, tailStart); i++) keep.add(i);
  } else {
    for (const i of hits) {
      if (keep.size >= maxLines) break;
      if (i > 0) keep.add(i - 1);
      keep.add(i);
      if (i + 1 < lines.length) keep.add(i + 1);
    }
  }

  const order = [...keep].sort((a, b) => a - b);
  const out = [];
  let used = 0;
  let previous = -1;
  let dropped = 0;
  for (const i of order) {
    const gap = i - previous - 1;
    const line = clip(lines[i], lineMax);
    const cost = line.length + 1 + (gap > 0 ? 24 : 0);
    // The tail is kept unconditionally: it is where the verdict usually sits.
    if (used + cost > maxChars && i < tailStart) {
      dropped++;
      continue;
    }
    const omitted = gap + dropped;
    if (omitted > 0) out.push(`… ${omitted} line${omitted === 1 ? "" : "s"} omitted …`);
    dropped = 0;
    out.push(line);
    used += cost;
    previous = i;
  }
  let result = out.join("\n");
  if (result.length > maxChars) {
    // Only possible when the tail alone is over budget: keep its end.
    result = "…" + result.slice(result.length - (maxChars - 1));
  }
  return result;
}
