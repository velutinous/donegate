// Run the checks: one at a time, each with a time limit, and never past the
// budget for the whole gate.
import { spawn } from "node:child_process";
import path from "node:path";

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 192 * 1024;

// Keep the beginning and the end of the output; drop the middle of a flood.
class Capture {
  constructor() {
    this.head = [];
    this.headSize = 0;
    this.tail = [];
    this.tailSize = 0;
    this.dropped = 0;
  }
  push(chunk) {
    if (this.headSize < HEAD_BYTES) {
      const room = HEAD_BYTES - this.headSize;
      this.head.push(chunk.subarray(0, room));
      this.headSize += Math.min(room, chunk.length);
      chunk = chunk.subarray(room);
      if (chunk.length === 0) return;
    }
    this.tail.push(chunk);
    this.tailSize += chunk.length;
    while (this.tailSize - this.tail[0].length >= TAIL_BYTES) {
      const gone = this.tail.shift();
      this.tailSize -= gone.length;
      this.dropped += gone.length;
    }
  }
  text() {
    const head = Buffer.concat(this.head).toString("utf8");
    let tail = Buffer.concat(this.tail);
    let dropped = this.dropped;
    if (tail.length > TAIL_BYTES) {
      dropped += tail.length - TAIL_BYTES;
      tail = tail.subarray(tail.length - TAIL_BYTES);
    }
    if (dropped === 0) return head + tail.toString("utf8");
    return `${head}\n… ${dropped} bytes of output dropped …\n${tail.toString("utf8")}`;
  }
}

function killTree(child) {
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(-child.pid, "SIGKILL"); // the whole process group
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

// status: "passed" | "failed" | "timeout" | "skipped"
export function runCheck(check, { cwd, env = process.env, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const base = { name: check.name, run: check.run };
    if (timeoutMs <= 0) {
      resolve({ ...base, status: "skipped", code: null, durationMs: 0, output: "" });
      return;
    }
    const capture = new Capture();
    let timedOut = false;
    let child;
    try {
      child = spawn(check.run, {
        cwd: check.cwd ? path.resolve(cwd, check.cwd) : cwd,
        env,
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      resolve({ ...base, status: "failed", code: 127, durationMs: 0, output: `could not start: ${error.message}` });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.stdout.on("data", (chunk) => capture.push(chunk));
    child.stderr.on("data", (chunk) => capture.push(chunk));
    let settled = false;
    const finish = (code, signal, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const status = timedOut ? "timeout" : code === 0 ? "passed" : "failed";
      resolve({ ...base, status, code, signal, durationMs: Date.now() - started, output: capture.text() + extra });
    };
    child.on("error", (error) => finish(127, null, `could not start: ${error.message}`));
    child.on("close", (code, signal) => finish(code, signal));
  });
}

export async function runChecks(checks, { cwd, env, budgetMs, failFast = false, now = Date.now }) {
  const deadline = now() + budgetMs;
  const results = [];
  let stop = false;
  for (const check of checks) {
    if (stop) {
      results.push({ name: check.name, run: check.run, status: "skipped", code: null, durationMs: 0, output: "" });
      continue;
    }
    const timeoutMs = Math.min(check.timeout * 1000, deadline - now());
    const result = await runCheck(check, { cwd, env, timeoutMs });
    results.push(result);
    if (failFast && result.status === "failed") stop = true;
  }
  return results;
}
