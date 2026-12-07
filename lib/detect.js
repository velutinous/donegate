// Work out a project's checks from the files it already has.
//
// `io` is { readFile(name) -> string|null, exists(name) -> boolean }, relative
// to the project root, so this stays a pure function that tests can feed.

function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function packageManager(pkg, io) {
  const declared = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0] : "";
  if (["pnpm", "yarn", "bun", "npm"].includes(declared)) return declared;
  if (io.exists("pnpm-lock.yaml")) return "pnpm";
  if (io.exists("yarn.lock")) return "yarn";
  if (io.exists("bun.lock") || io.exists("bun.lockb")) return "bun";
  return "npm";
}

const TYPE_SCRIPTS = ["typecheck", "type-check", "check-types", "types", "tsc"];

function nodeChecks(io) {
  const text = io.readFile("package.json");
  if (text === null) return [];
  const pkg = json(text);
  if (!pkg || typeof pkg !== "object") return [];
  const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const pm = packageManager(pkg, io);
  // `bun test` is bun's own runner, not the project's script.
  const script = (name) => (pm === "npm" && name === "test" ? "npm test" : pm === "bun" || name !== "test" ? `${pm} run ${name}` : `${pm} test`);
  const out = [];
  if (typeof scripts.test === "string" && !/no test specified/i.test(scripts.test)) {
    out.push({ name: "test", run: script("test"), why: "package.json has a test script" });
  }
  if (typeof scripts.lint === "string") {
    out.push({ name: "lint", run: script("lint"), why: "package.json has a lint script" });
  }
  const typeScript = TYPE_SCRIPTS.find((name) => typeof scripts[name] === "string");
  if (typeScript) {
    out.push({ name: "types", run: script(typeScript), why: `package.json has a ${typeScript} script` });
  } else if (io.exists("tsconfig.json") && (pkg.devDependencies?.typescript || pkg.dependencies?.typescript)) {
    const exec = { npm: "npx --no-install tsc", pnpm: "pnpm exec tsc", yarn: "yarn tsc", bun: "bunx tsc" }[pm];
    out.push({ name: "types", run: `${exec} --noEmit`, why: "tsconfig.json with TypeScript installed" });
  }
  return out;
}

function pythonChecks(io) {
  const pyproject = io.readFile("pyproject.toml") || "";
  const isPython = pyproject || io.exists("setup.py") || io.exists("setup.cfg") || io.exists("pytest.ini") || io.exists("tox.ini");
  if (!isPython) return [];
  const out = [];
  if (io.exists("pytest.ini") || io.exists("conftest.py") || /\[tool\.pytest/.test(pyproject)) {
    out.push({ name: "test", run: "python -m pytest -q", why: "pytest is configured" });
  }
  if (io.exists("ruff.toml") || io.exists(".ruff.toml") || /\[tool\.ruff/.test(pyproject)) {
    out.push({ name: "lint", run: "ruff check .", why: "ruff is configured" });
  }
  if (io.exists("mypy.ini") || io.exists(".mypy.ini") || /\[tool\.mypy/.test(pyproject)) {
    out.push({ name: "types", run: "mypy .", why: "mypy is configured" });
  }
  return out;
}

function goChecks(io) {
  if (!io.exists("go.mod")) return [];
  return [
    { name: "test", run: "go test ./...", why: "go.mod" },
    { name: "vet", run: "go vet ./...", why: "go.mod" },
  ];
}

function rustChecks(io) {
  if (!io.exists("Cargo.toml")) return [];
  return [{ name: "test", run: "cargo test", why: "Cargo.toml" }];
}

function makeChecks(io) {
  const text = io.readFile("Makefile") ?? io.readFile("makefile");
  if (!text) return [];
  const out = [];
  for (const target of ["test", "lint", "check"]) {
    if (new RegExp(`^${target}\\s*:(?!=)`, "m").test(text)) {
      out.push({ name: target, run: `make ${target}`, why: `Makefile has a ${target} target` });
    }
  }
  return out;
}

export function detectChecks(io) {
  const out = [];
  const names = new Set();
  // First ecosystem to claim a name keeps it: a Node project with a Makefile
  // runs `npm test`, not both.
  for (const found of [nodeChecks(io), pythonChecks(io), goChecks(io), rustChecks(io), makeChecks(io)]) {
    for (const check of found) {
      if (names.has(check.name)) continue;
      names.add(check.name);
      out.push(check);
    }
  }
  return out;
}
