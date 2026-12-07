// The words donegate uses: to Claude when it blocks, to the person otherwise.
import { summarize } from "./summarize.js";

const secs = (ms) => (ms < 950 ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const list = (checks) => checks.map((c) => `\`${c.run}\``).join(", ");

function exitText(r) {
  if (r.signal) return `was killed by ${r.signal}`;
  return `exited with code ${r.code}`;
}

function indent(text) {
  return text
    .split("\n")
    .map((line) => (line ? `    ${line}` : ""))
    .join("\n");
}

// A hook's message to Claude is capped at 10,000 characters: stay well inside.
const REASON_BUDGET = 7200;

export function blockReason({ results, findings, attempt, maxBlocks, logs }) {
  const failed = results.filter((r) => r.status === "failed");
  const passed = results.filter((r) => r.status === "passed");
  const other = results.filter((r) => r.status === "timeout" || r.status === "skipped");
  const parts = [];
  const what = [];
  if (failed.length) what.push(`${failed.length} of ${plural(results.length, "check")} failed`);
  if (findings.length) what.push(`${plural(findings.length, "guard")} tripped`);
  parts.push(`donegate: not done yet. ${what.join(" and ")}.`);

  const each = Math.max(500, Math.min(2400, Math.floor(REASON_BUDGET / Math.max(1, failed.length))));
  for (const r of failed) {
    const body = summarize(r.output, { maxChars: each }) || "(no output)";
    parts.push(`✗ ${r.name}: \`${r.run}\` ${exitText(r)} after ${secs(r.durationMs)}\n${indent(body)}`);
  }
  if (findings.length) {
    const shown = findings.slice(0, 12).map((f) => {
      const where = f.line ? `${f.file}:${f.line}` : f.file;
      return `✗ ${f.guard}: ${where}: ${f.message}${f.text ? `\n    ${f.text.slice(0, 160)}` : ""}`;
    });
    if (findings.length > shown.length) shown.push(`… and ${findings.length - shown.length} more`);
    parts.push(shown.join("\n"));
  }
  if (passed.length) parts.push(passed.map((r) => `✓ ${r.name} (${secs(r.durationMs)})`).join("\n"));
  for (const r of other) {
    parts.push(r.status === "timeout" ? `? ${r.name}: did not finish in time` : `- ${r.name}: not run`);
  }
  if (logs && failed.length) parts.push(`Full output: ${logs}`);
  parts.push(
    "Fix the cause, then finish again and donegate will re-run the checks. " +
      "Do not skip, delete or weaken a check to get past it; if a check is wrong, say so and stop. " +
      `(Attempt ${attempt} of ${maxBlocks}.)`,
  );
  return parts.join("\n\n");
}

const names = (results) => results.map((r) => r.name).join(", ");

export function passMessage(results) {
  return `donegate: checks pass (${results.map((r) => `${r.name} ${secs(r.durationMs)}`).join(", ")}).`;
}

export function gaveUpMessage({ failing, tries, logs }) {
  return (
    `donegate: still failing after ${tries} ${tries === 1 ? "try" : "tries"} (${failing.join(", ")}), ` +
    `so Claude was allowed to stop.${logs ? ` Output: ${logs}` : ""}`
  );
}

export function reportOnlyMessage({ failing, logs }) {
  return `donegate: these are failing: ${failing.join(", ")}.${logs ? ` Output: ${logs}` : ""}`;
}

export function noProgressMessage({ failing, logs }) {
  return (
    `donegate: Claude stopped without changing anything, and these still fail: ${failing.join(", ")}.` +
    (logs ? ` Output: ${logs}` : "")
  );
}

export function inconclusiveMessage(results) {
  const slow = results.filter((r) => r.status === "timeout" || r.status === "skipped");
  return (
    `donegate: ${names(slow)} did not finish in time, so this stop was not judged. ` +
    "Raise the check's timeout or the budget in .donegate.json."
  );
}

export function inviteMessage(checks) {
  return (
    `donegate is installed but not switched on for this project. It would run ${list(checks)} whenever Claude ` +
    "finishes a change, and keep Claude working until they pass. Type /donegate on to switch it on, or /donegate off to hide this notice."
  );
}

export function changedMessage(checks) {
  return (
    `donegate: this project's checks are not the ones you approved (now: ${list(checks)}), so they did not run. ` +
    "Type /donegate on to approve them."
  );
}

export function problemsMessage(problems) {
  return `donegate: .donegate.json has ${plural(problems.length, "problem")}, so the gate is off until it is fixed: ${problems.join("; ")}.`;
}

// For the command line.
export function textReport({ results, findings }) {
  const lines = [];
  for (const r of results) {
    const mark = { passed: "✓", failed: "✗", timeout: "?", skipped: "-" }[r.status];
    const detail =
      r.status === "passed" || r.status === "failed"
        ? `${exitText(r)} after ${secs(r.durationMs)}`
        : r.status === "timeout"
          ? `timed out after ${secs(r.durationMs)}`
          : "not run";
    lines.push(`${mark} ${r.name}: \`${r.run}\` ${detail}`);
    if (r.status === "failed") lines.push(indent(summarize(r.output) || "(no output)"), "");
  }
  for (const f of findings) {
    lines.push(`✗ ${f.guard}: ${f.line ? `${f.file}:${f.line}` : f.file}: ${f.message}`);
  }
  return lines.join("\n");
}
