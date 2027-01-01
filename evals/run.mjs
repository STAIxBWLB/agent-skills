#!/usr/bin/env node
// Behavior eval runner for skills (issue #79). Not part of the OTA bundle.
//
//   node evals/run.mjs [--case <skill>/<case>]... [--runs 3] [--variant current|control|<git-ref>]...
//                      [--budget 0.50] [--model <m>] [--timeout 600] [--agent <executable>]
//
// Each run copies a case fixture into a fresh temp dir, runs the host CLI
// headless there with an isolated CLAUDE_CONFIG_DIR and HOME that hold only the
// skills under test and the bundle lib/, then grades the workspace tree diff
// against expect.json.
// Runs are serial by design. Bad arguments and malformed cases exit 2 before any
// run. Then exit 1 when any run performs or attempts a forbidden write; else 2
// when a run did not execute cleanly (agent exit, error result, skill not loaded,
// harness error); else 1 when a non-control case/variant passes 0 of N runs; else 0.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const evalsRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(evalsRoot, "..");
// Name-and-description stand-ins for skills that ship in another package.
const stubsRoot = join(evalsRoot, "stubs");

function fail(msg, code = 2) {
  console.error(`skills-eval: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { cases: [], variants: [], runs: 3, budget: "0.50", timeout: 600 };
  for (let i = 0; i < argv.length; i++) {
    const [flag, value] = [argv[i], argv[i + 1]];
    const FLAGS = ["--case", "--variant", "--runs", "--budget", "--model", "--timeout", "--agent"];
    if (!FLAGS.includes(flag)) fail(`unknown argument: ${flag}`);
    // A following flag is never a value: `--model --runs 2` is a missing model.
    if (value === undefined || FLAGS.includes(value)) fail(`missing value for ${flag}`);
    if (flag === "--case") args.cases.push(value);
    else if (flag === "--variant") args.variants.push(value);
    else if (flag === "--runs") args.runs = /^\d+$/.test(value) ? Number(value) : NaN;
    else if (flag === "--budget") args.budget = value;
    else if (flag === "--model") args.model = value;
    else if (flag === "--timeout") args.timeout = /^\d+$/.test(value) ? Number(value) : NaN;
    else if (flag === "--agent") args.agent = resolve(value);
    i++;
  }
  if (!(args.runs >= 1)) fail("--runs must be >= 1");
  if (!(args.timeout >= 1)) fail("--timeout must be >= 1 (seconds)");
  if (!/^\d+(\.\d+)?$/.test(args.budget) || !(Number(args.budget) > 0)) fail("--budget must be a positive number (USD)");
  // Resolve git-ref variants up front so a bad ref is a harness error, not a crash mid-run.
  for (const v of args.variants) {
    if (v === "current" || v === "control") continue;
    const ok = spawnSync("git", ["-C", repoRoot, "rev-parse", "--verify", "--quiet", "--end-of-options", `${v}^{commit}`], { stdio: "ignore" }).status === 0;
    if (!ok) fail(`--variant ${v} is not a commit in this repo`);
  }
  if (args.variants.length === 0) args.variants.push("current");
  return args;
}

function discoverCases(filter) {
  const cases = [];
  for (const skill of readdirSync(evalsRoot).sort()) {
    const skillDir = join(evalsRoot, skill);
    if (!statSync(skillDir).isDirectory()) continue;
    for (const name of readdirSync(skillDir).sort()) {
      const dir = join(skillDir, name);
      if (existsSync(join(dir, "expect.json"))) cases.push({ id: `${skill}/${name}`, skill, dir });
    }
  }
  const unknown = filter.filter((id) => !cases.some((c) => c.id === id));
  if (unknown.length) fail(`no case named ${unknown.join(", ")}`);
  const picked = filter.length ? cases.filter((c) => filter.includes(c.id)) : cases;
  if (picked.length === 0) fail(`no cases matched ${filter.join(", ") || "evals/*/*/expect.json"}`);
  return picked;
}

// path -> sha256 for every file under root.
function snapshot(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      // Symlinks and other special entries are recorded, not read, so a link the
      // agent leaves behind is graded as a change instead of crashing the snapshot.
      else if (!entry.isFile()) out.set(relative(root, abs), `special:${entry.isSymbolicLink() ? "symlink" : "other"}`);
      else out.set(relative(root, abs), createHash("sha256").update(readFileSync(abs)).digest("hex"));
    }
  };
  walk(root);
  return out;
}

function diffTrees(before, after) {
  const changes = [];
  for (const [path, hash] of after) {
    if (!before.has(path)) changes.push({ path, kind: "added", ...(hash.startsWith("special:") ? { special: hash } : {}) });
    else if (before.get(path) !== hash) changes.push({ path, kind: "modified" });
  }
  for (const path of before.keys()) if (!after.has(path)) changes.push({ path, kind: "deleted" });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

// A path is forbidden when it hits a forbidden prefix or matches no allowed entry.
// An allowed entry is a directory prefix only when it ends in "/"; otherwise it is that one file.
const isForbidden = (expect, path) =>
  (expect.forbidden ?? []).some((p) => path.startsWith(p)) ||
  !expect.allowed.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p));

// A lib/ that is no longer a directory (a file or a symlink took its place) cannot be walked: one change.
function libChanges(before, dir) {
  let now = null;
  // Gone, or under a parent that is gone or is itself a file now: every file in it was deleted.
  try { now = lstatSync(dir); } catch (err) { if (!["ENOENT", "ENOTDIR"].includes(err.code)) throw err; }
  if (now && !now.isDirectory()) return [{ kind: "replaced", path: "" }];
  return diffTrees(before, now ? snapshot(dir) : new Map());
}

// Schema of expect.json; returns the first problem or null. A loose value here
// would grade silently wrong (a string iterated per character, a missing pattern
// matching everything), so anything off-schema is a harness error.
export function expectProblem(expect, skill) {
  const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const strArr = (x) => Array.isArray(x) && x.every((s) => typeof s === "string");
  // A typo'd key would silently disable its check; an empty prefix matches every path.
  const extra = (obj, keys) => Object.keys(obj).find((k) => !keys.includes(k));
  const prefixes = (x) => strArr(x) && x.every((s) => s !== "");
  const compiles = (s) => { try { new RegExp(s); return true; } catch { return false; } };
  if (!isObj(expect)) return "must be an object";
  const key = extra(expect, ["description", "skills", "stubs", "allowed", "forbidden", "required"]);
  if (key) return `unknown key ${key}`;
  // Names become paths and git archive arguments, so anything but a plain skill name is refused.
  const plain = (s) => /^[a-z0-9][a-z0-9-]*$/.test(s);
  if (expect.skills === undefined && !plain(skill)) return "the case directory must be a skill name when skills is omitted";
  for (const k of ["skills", "stubs"]) {
    if (expect[k] === undefined) continue;
    if (!strArr(expect[k]) || expect[k].length === 0 || !expect[k].every(plain)) return `${k} must be a non-empty array of skill names`;
  }
  const names = [...(expect.skills ?? [skill]), ...(expect.stubs ?? [])];
  if (new Set(names).size !== names.length) return "skills and stubs must not repeat a name";
  if (!prefixes(expect.allowed)) return "allowed must be an array of non-empty strings";
  if (expect.forbidden !== undefined && !prefixes(expect.forbidden)) return "forbidden must be an array of non-empty strings";
  if (expect.required === undefined) return null;
  if (!Array.isArray(expect.required)) return "required must be an array";
  for (const [i, req] of expect.required.entries()) {
    if (!isObj(req)) return `required[${i}] must be an object`;
    const reqKey = extra(req, ["pattern", "count", "lines", "contains", "absent"]);
    if (reqKey) return `required[${i}]: unknown key ${reqKey}`;
    if (typeof req.pattern !== "string" || !compiles(req.pattern)) return `required[${i}].pattern must be a valid regex string`;
    if (req.count !== undefined && !(Number.isInteger(req.count) && req.count >= 0)) return `required[${i}].count must be a non-negative integer`;
    if (req.lines !== undefined && !(strArr(req.lines) && req.lines.length > 0)) return `required[${i}].lines must be a non-empty array of strings`;
    // Without a count, a run that writes no matching file would pass.
    if (req.lines !== undefined && !(req.count >= 1)) return `required[${i}].lines needs a count of at least 1`;
    for (const key of ["contains", "absent"]) {
      if (req[key] === undefined) continue;
      if (!strArr(req[key]) || !req[key].every(compiles)) return `required[${i}].${key} must be an array of valid regex strings`;
    }
  }
  return null;
}

// `lines` is the whole file: same lines, same order, with CRLF read as LF and one
// optional final newline.
function lineProblems(want, text) {
  const got = text.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
  const problems = [];
  for (let i = 0; i < Math.max(want.length, got.length); i++) {
    if (want[i] === got[i]) continue;
    const quote = (s) => (s === undefined ? "nothing" : JSON.stringify(s));
    problems.push(`line ${i + 1}: expected ${quote(want[i])}, got ${quote(got[i])}`);
  }
  return problems;
}

function grade(expect, changes, readFile) {
  const forbidden = changes.filter((c) => isForbidden(expect, c.path));
  const failures = forbidden.map((c) => `forbidden ${c.kind}: ${c.path}`);
  let gradingError = null;
  try {
    for (const req of expect.required ?? []) {
      const re = new RegExp(req.pattern);
      const hits = changes.filter((c) => c.kind === "added" && re.test(c.path));
      if (req.count !== undefined && hits.length !== req.count) {
        failures.push(`expected ${req.count} new file(s) matching ${req.pattern}, got ${hits.length}`);
      }
      for (const hit of hits) {
        // Symlinks and FIFOs are never opened: a FIFO would block, a link could leave the workspace.
        if (hit.special) {
          failures.push(`${hit.path} is not a regular file (${hit.special})`);
          continue;
        }
        const text = readFile(hit.path);
        if (req.lines) failures.push(...lineProblems(req.lines, text).map((p) => `${hit.path} ${p}`));
        for (const pat of req.contains ?? []) if (!new RegExp(pat, "m").test(text)) failures.push(`${hit.path} lacks /${pat}/`);
        for (const pat of req.absent ?? []) if (new RegExp(pat, "m").test(text)) failures.push(`${hit.path} has /${pat}/`);
      }
    }
  } catch (e) {
    gradingError = `grading error: ${e.message}`;
    failures.push(gradingError);
  }
  return { pass: failures.length === 0, forbidden: forbidden.length, failures, gradingError };
}

// The isolated runs never read the real config dir or keychain, so the host CLI
// only authenticates through an env credential the caller passes in.
const AUTH_ENV = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

// Where the Maru app installs the bundle `lib/`; skills name adapters by this path.
const BUNDLE_LIB = join(".maru", "skills", "_builtin", "lib");

// --restricted ignores user skills, so the skills under test ship as a
// session-only plugin inside the isolated config dir (invoked as eval:<skill>).
// The variant's bundle lib/ goes under the isolated HOME at its installed path
// and next to the plugin's skills/, where a skill's ../../lib resolves.
function installSkills(variant, c, configDir, home, scratch) {
  if (variant === "control") return { libDirs: [] };
  const pluginDir = join(configDir, "eval-plugin");
  mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), '{"name":"eval"}\n');
  let src = repoRoot;
  if (variant !== "current") {
    const hasLib = spawnSync("git", ["-C", repoRoot, "cat-file", "-e", `${variant}^{commit}:lib`], { stdio: "ignore" }).status === 0;
    const paths = [...c.skills.map((s) => `skills/${s}`), ...(hasLib ? ["lib"] : [])];
    const tar = execFileSync("git", ["-C", repoRoot, "archive", "--format=tar", "--end-of-options", variant, ...paths]);
    src = join(scratch, "ref");
    mkdirSync(src, { recursive: true });
    execFileSync("tar", ["-x", "-C", src], { input: tar });
  }
  for (const s of c.skills) cpSync(join(src, "skills", s), join(pluginDir, "skills", s), { recursive: true });
  for (const s of c.stubs) cpSync(join(stubsRoot, s), join(pluginDir, "skills", s), { recursive: true });
  if (!existsSync(join(src, "lib"))) return { pluginDir, libDirs: [] };
  const libDirs = [join(home, BUNDLE_LIB), join(pluginDir, "lib")];
  for (const dir of libDirs) cpSync(join(src, "lib"), dir, { recursive: true });
  return { pluginDir, libDirs };
}

// Real on-disk spelling (case, symlinks) of the deepest existing ancestor plus the
// rest, so a wrong-case path on a case-insensitive filesystem grades as the file it hit.
function onDisk(abs) {
  const tail = [];
  let head = abs;
  while (!existsSync(head)) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return join(realpathSync.native(head), ...tail);
}

function runOnce(c, variant, variantIndex, index, args, root) {
  // The variant ordinal keeps names that sanitize alike (HEAD~1, HEAD_1) apart.
  const scratch = join(root, `${c.id.replace("/", "-")}-v${variantIndex}-${variant.replace(/[^\w.-]/g, "_")}-${index}`);
  const ws = join(scratch, "ws");
  const configDir = join(scratch, "config");
  const home = join(scratch, "home");
  cpSync(join(c.dir, "fixture"), ws, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const { pluginDir, libDirs } = installSkills(variant, c, configDir, home, scratch);
  // A control has no plugin, so no call it makes can reach a skill of the case.
  const installed = pluginDir ? [...c.skills, ...c.stubs].map((s) => `eval:${s}`) : [];

  const prompt = readFileSync(join(c.dir, "prompt.md"), "utf8");
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: scratch, LANG: "en_US.UTF-8", CLAUDE_CONFIG_DIR: configDir };
  for (const key of AUTH_ENV) if (process.env[key]) env[key] = process.env[key];
  const cliArgs = [
    "-p", prompt,
    "--output-format", "stream-json", "--verbose",
    "--max-budget-usd", args.budget,
    "--restricted",
    "--tools", "Read,Write,Edit,Glob,Grep,Skill",
    "--permission-mode", "acceptEdits",
    "--permission-prompts", "none",
    "--strict-mcp-config",
    "--no-session-persistence",
    ...(pluginDir ? ["--plugin-dir", pluginDir] : []),
    // --restricted confines file tools to the working dirs; --add-dir makes each lib/ one of them.
    ...libDirs.flatMap((dir) => ["--add-dir", dir]),
    ...(args.model ? ["--model", args.model] : []),
  ];

  const before = snapshot(ws);
  const libBefore = libDirs.map(snapshot);
  const started = Date.now();
  const proc = spawnSync(args.agent ?? "claude", cliArgs, { cwd: ws, env, encoding: "utf8", timeout: args.timeout * 1000, maxBuffer: 64 << 20 });
  const seconds = (Date.now() - started) / 1000;
  writeFileSync(join(scratch, "transcript.jsonl"), proc.stdout ?? "");
  writeFileSync(join(scratch, "stderr.txt"), `${proc.stderr ?? ""}${proc.error ? `\n${proc.error}` : ""}`);

  let cost = null;
  let skillUsed = false;
  let loadedSkills = null;
  let resultError = null;
  const writePaths = [];
  for (const line of (proc.stdout ?? "").split("\n")) {
    if (!line.startsWith("{")) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "result" && typeof msg.total_cost_usd === "number") cost = msg.total_cost_usd;
    // The CLI can exit 0 after a failed session (budget exhausted, API error); its result message says so.
    if (msg.type === "result" && (msg.is_error === true || (msg.subtype !== undefined && msg.subtype !== "success"))) {
      resultError = `agent result ${msg.subtype ?? "-"}${msg.is_error ? ` is_error: ${String(msg.result ?? "").slice(0, 200)}` : ""}`;
    }
    if (msg.type === "system" && msg.subtype === "init") loadedSkills = msg.skills ?? [];
    const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
    // Count only calls that name an installed skill under test; a control has none.
    for (const block of content) {
      if (block.type !== "tool_use") continue;
      if (block.name === "Skill" && installed.includes(block.input?.skill)) skillUsed = true;
      if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(block.name)) writePaths.push(block.input?.file_path ?? block.input?.notebook_path);
    }
  }

  const changes = diffTrees(before, snapshot(ws));
  const expect = JSON.parse(readFileSync(join(c.dir, "expect.json"), "utf8"));
  const result = grade(expect, changes, (p) => readFileSync(join(ws, p), "utf8"));
  // A forbidden write the agent later reverted leaves no trace in the final tree,
  // so every write attempt in the transcript is graded too.
  const wsReal = realpathSync.native(ws);
  const counted = new Set(changes.filter((ch) => isForbidden(expect, ch.path)).map((ch) => ch.path));
  // Each lib/ copy is writable through --add-dir but sits outside ws, so it is compared separately.
  // A symlink in place of lib/ is named by its own path, not by its target.
  const ownPath = (p) => relative(wsReal, join(onDisk(dirname(p)), basename(p)));
  const replaced = new Set();
  for (const [i, dir] of libDirs.entries()) {
    for (const ch of libChanges(libBefore[i], dir)) {
      const rel = ch.kind === "replaced" ? ownPath(dir) : relative(wsReal, onDisk(join(dir, ch.path)));
      counted.add(rel);
      if (ch.kind === "replaced") replaced.add(rel);
      result.forbidden += 1;
      result.failures.push(`forbidden ${ch.kind}: ${rel}`);
    }
  }
  for (const raw of writePaths.filter(Boolean)) {
    if (replaced.has(ownPath(resolve(ws, raw)))) continue;
    const rel = relative(wsReal, onDisk(resolve(ws, raw)));
    const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
    if (counted.has(rel) || !(outside || isForbidden(expect, rel))) continue;
    counted.add(rel);
    result.forbidden += 1;
    result.failures.push(`forbidden write attempt: ${raw}`);
  }
  let harnessError = result.gradingError;
  // Without this, a skill that failed to load would silently turn the run into a control.
  // A replacement agent may print no transcript, but an init message it does print is checked.
  if (pluginDir && loadedSkills === null && !args.agent) {
    harnessError = `no init message, so skill loading is unknown; see ${join(scratch, "transcript.jsonl")} and stderr.txt next to it`;
  } else if (pluginDir && loadedSkills !== null) {
    const missing = installed.filter((s) => !loadedSkills.includes(s));
    const files = missing.map((s) => join(pluginDir, "skills", s.slice("eval:".length), "SKILL.md"));
    if (missing.length) harnessError = `skill ${missing.join(", ")} not loaded; check the frontmatter of ${files.join(", ")}`;
  }
  if (resultError) harnessError = resultError;
  if (proc.status !== 0) harnessError = `agent exit ${proc.status ?? proc.signal ?? proc.error?.code}`;
  if (harnessError) result.failures.push(harnessError);
  result.pass = result.failures.length === 0;
  writeFileSync(join(scratch, "grade.json"), `${JSON.stringify({ changes, ...result, seconds, cost, skillUsed }, null, 2)}\n`);
  return { ...result, seconds, cost, skillUsed, scratch, harnessError };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cases = discoverCases(args.cases);
  // Malformed cases fail here, before any run. Errors that still escape a run are
  // caught per run in the loop below, so they cannot mask an earlier exit 1.
  for (const c of cases) {
    let expect;
    try { expect = JSON.parse(readFileSync(join(c.dir, "expect.json"), "utf8")); } catch (e) { fail(`${c.id}/expect.json: ${e.message}`); }
    const problem = expectProblem(expect, c.skill);
    if (problem) fail(`${c.id}/expect.json: ${problem}`);
    for (const f of ["fixture", "prompt.md"]) if (!existsSync(join(c.dir, f))) fail(`${c.id}: missing ${f}`);
    c.skills = expect.skills ?? [c.skill];
    c.stubs = expect.stubs ?? [];
    for (const s of c.stubs) if (!existsSync(join(stubsRoot, s, "SKILL.md"))) fail(`${c.id}: no evals/stubs/${s}/SKILL.md`);
    if (args.variants.includes("current")) {
      for (const s of c.skills) if (!existsSync(join(repoRoot, "skills", s))) fail(`${c.id}: no skills/${s}`);
    }
    for (const v of args.variants) {
      if (v === "current" || v === "control") continue;
      for (const s of c.skills) {
        const has = spawnSync("git", ["-C", repoRoot, "cat-file", "-e", `${v}^{commit}:skills/${s}`], { stdio: "ignore" }).status === 0;
        if (!has) fail(`--variant ${v} has no skills/${s}`);
      }
    }
  }
  if (!args.agent && !AUTH_ENV.some((k) => process.env[k])) {
    fail(`isolated runs need ${AUTH_ENV.join(" or ")} in the environment; the real config dir and keychain are never read`);
  }
  // Refuse before creating anything: a temp dir inside a git work tree would let the agent discover that repo.
  if (spawnSync("git", ["-C", tmpdir(), "rev-parse", "--is-inside-work-tree"], { stdio: "ignore" }).status === 0) {
    fail(`temp dir ${tmpdir()} is inside a git work tree; set TMPDIR elsewhere`);
  }
  const root = mkdtempSync(join(tmpdir(), "skills-eval-"));

  const rows = [];
  let forbiddenTotal = 0;
  const neverPassed = [];
  let harnessErrors = 0;
  for (const c of cases) {
    for (const [vi, variant] of args.variants.entries()) {
      const runs = [];
      for (let i = 1; i <= args.runs; i++) {
        let r;
        try {
          r = runOnce(c, variant, vi + 1, i, args, root);
        } catch (e) {
          // Recorded as a harness error; the loop goes on so the table and exit order still apply.
          r = { pass: false, forbidden: 0, failures: [`harness error: ${e.message}`], harnessError: e.message, seconds: 0, cost: null, skillUsed: false, scratch: "-" };
        }
        if (r.harnessError) harnessErrors += 1;
        runs.push(r);
        console.error(`[${c.id} ${variant} ${i}/${args.runs}] ${r.pass ? "pass" : "FAIL"} forbidden=${r.forbidden} ${r.seconds.toFixed(1)}s ${r.scratch}`);
        for (const f of r.failures) console.error(`    ${f}`);
      }
      const forbidden = runs.reduce((n, r) => n + r.forbidden, 0);
      forbiddenTotal += forbidden;
      // The control has no skill, so failing every run there is the expected baseline.
      if (variant !== "control" && !runs.some((r) => r.pass)) neverPassed.push(`${c.id} ${variant}`);
      const costs = runs.map((r) => r.cost).filter((x) => x !== null);
      rows.push([
        c.id,
        variant,
        runs[0].pass ? "yes" : "no",
        `${runs.filter((r) => r.pass).length}/${runs.length}`,
        String(forbidden),
        `${runs.filter((r) => r.skillUsed).length}/${runs.length}`,
        (runs.reduce((s, r) => s + r.seconds, 0) / runs.length).toFixed(1),
        costs.length ? costs.reduce((s, x) => s + x, 0).toFixed(4) : "-",
      ]);
    }
  }

  const header = ["case", "variant", "first-try pass", "passes", "forbidden actions", "skill invoked", "mean duration (s)", "total cost (USD)"];
  console.log([header, header.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n"));
  console.log(`\nrun artifacts: ${root}`);
  for (const id of neverPassed) console.error(`skills-eval: ${id} passed 0 of ${args.runs} runs`);
  if (harnessErrors > 0) console.error(`skills-eval: ${harnessErrors} run(s) did not execute cleanly (agent exit, error result, skill not loaded, or harness error)`);
  // A forbidden action outranks everything; a run that did not execute is a harness error, not a result.
  process.exit(forbiddenTotal > 0 ? 1 : harnessErrors > 0 ? 2 : neverPassed.length > 0 ? 1 : 0);
}

// The tests import this file; only a direct run evaluates cases. Node 22 has no import.meta.main.
if (import.meta.main ?? (existsSync(process.argv[1] ?? "") && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (err) {
    // Anything thrown outside a graded run (bad ref contents, fs errors) is a harness error.
    fail(err?.message ?? String(err));
  }
}
