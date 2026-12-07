// Read a unified diff (`git diff -U0`) and return the lines it adds.

// Git quotes a path that has unusual bytes: "docs/caf\303\251.md".
function unquote(path) {
  if (!(path.startsWith('"') && path.endsWith('"'))) return path;
  const body = path.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
      continue;
    }
    const next = body[++i];
    if (next >= "0" && next <= "7") {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else {
      const map = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, "\\": 92 };
      bytes.push(map[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function targetPath(raw) {
  const path = unquote(raw.trim());
  if (path === "/dev/null") return null;
  return path.startsWith("b/") ? path.slice(2) : path;
}

export function parseAddedLines(diff) {
  const added = [];
  let file = null;
  let line = 0;
  let inHunk = false;
  for (const row of String(diff).split("\n")) {
    if (row.startsWith("diff --git ")) {
      file = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && row.startsWith("+++ ")) {
      file = targetPath(row.slice(4));
      continue;
    }
    if (row.startsWith("@@ ")) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (m) {
        line = Number(m[1]);
        inHunk = true;
      }
      continue;
    }
    if (!inHunk || file === null) continue;
    if (row.startsWith("+")) {
      added.push({ file, line, text: row.slice(1) });
      line++;
    } else if (row.startsWith(" ")) {
      line++;
    }
    // "-" lines and "\ No newline at end of file" do not advance the new file.
  }
  return added;
}
