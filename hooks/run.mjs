#!/usr/bin/env node
// Entry point for the SessionStart and Stop hooks. Reads the event from stdin
// and prints the decision. It fails open: if donegate itself breaks, Claude is
// never trapped; the person is told the gate did not run.
import { handle } from "../lib/gate.js";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

let output = null;
try {
  output = await handle(JSON.parse(raw), { env: process.env });
} catch (error) {
  output = { systemMessage: `donegate hit an internal error and skipped this stop: ${error?.message || error}` };
}
if (output) process.stdout.write(JSON.stringify(output), () => process.exit(0));
else process.exit(0);
