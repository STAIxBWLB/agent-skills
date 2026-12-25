// Compares a `bun compile` (AOT) askill executable with the JIT entry: equivalence, refusal without its package, timings.
// Usage: bun scripts/aot-measure.ts --check                                   (exits 1 on any difference; no timings)
//        bun scripts/aot-measure.ts [--runs N] [--warmup N] [--out FILE.json]
// Everything is built and run in a temporary stage outside the package; the package is only read.
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import catalog from "../manifest.json";
import pkg from "../package.json";
import { parsePackJson } from "./npm-pack-json.mjs";

const { values: flags } = parseArgs({ options: {
  runs: { type: "string", default: "15" }, warmup: { type: "string", default: "2" }, out: { type: "string" },
  check: { type: "boolean", default: false },
} });
const count = (name: "runs" | "warmup", least: number): number => {
  const value = Number(flags[name]);
  if (!Number.isInteger(value) || value < least) throw new Error(`--${name} must be an integer of at least ${least}, got "${flags[name]}"`);
  return value;
};
const RUNS = count("runs", 1), WARMUP = count("warmup", 0);

const ROOT = realpathSync(resolve(import.meta.dir, ".."));
const BUN = process.execPath;
const SKILL = catalog.skills[0]!.name;
const TOOLS = "/usr/bin:/bin";

const tempRoot = realpathSync(tmpdir());
if (`${tempRoot}/`.startsWith(`${ROOT}/`)) throw new Error(`TMPDIR (${tempRoot}) is inside the package; point it outside ${ROOT} and run again`);
const stage = mkdtempSync(join(tempRoot, "askill-aot-stage-"));
process.on("exit", () => rmSync(stage, { recursive: true, force: true }));

function must(command: string[], cwd: string, env: Record<string, string | undefined> = process.env): string {
  const result = Bun.spawnSync(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} exited ${result.exitCode}: ${result.stderr.toString()}${result.stdout.toString()}`);
  return result.stdout.toString() + result.stderr.toString();
}

// The npm package, installed as a user gets it. JIT runs its entry; the executable sits beside its node_modules.
const app = join(stage, "app");
const installed = join(app, "node_modules", pkg.name);
mkdirSync(app);
// The executable bundles the checkout's dependencies, and a user's install takes what package.json allows. The two must
// agree, which exact versions in package.json ensure.
const versionIn = (dir: string, dep: string): string => JSON.parse(readFileSync(join(dir, "node_modules", dep, "package.json"), "utf8")).version;
const dependencies = Object.fromEntries(Object.keys(pkg.dependencies).map((dep) => [dep, versionIn(ROOT, dep)]));
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "askill-aot-measure", private: true }));
const packed = Bun.spawnSync(["npm", "pack", "--json", "--ignore-scripts", "--pack-destination", stage], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
if (packed.exitCode !== 0) throw new Error(`npm pack exited ${packed.exitCode}: ${packed.stderr.toString()}`);
must(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--package-lock=false",
  join(stage, parsePackJson(packed.stdout.toString(), pkg.name).filename)], app);
for (const [dep, wanted] of Object.entries(dependencies)) {
  const actual = versionIn(app, dep);
  if (actual !== wanted) throw new Error(`the JIT install has ${dep} ${actual}, but the checkout builds with ${wanted}; pin ${dep} to one exact version in package.json, run pnpm install and try again`);
}

// Built from the real source and moved into the asuite layout, away from the build tree so nothing can resolve against it.
const compiledDir = join(app, "compiled");
mkdirSync(compiledDir);
const buildStart = performance.now();
must([BUN, "run", "build:compiled", "--outfile", join(stage, "askill-build")], ROOT);
const aot = { exe: join(compiledDir, "askill"), ms: performance.now() - buildStart, bytes: statSync(join(stage, "askill-build")).size };
renameSync(join(stage, "askill-build"), aot.exe);

type Variant = "jit" | "aot";
const command: Record<Variant, string[]> = { jit: [BUN, join(installed, "bin", "askill.ts")], aot: [aot.exe] };

interface Fixture { root: string; cwd: string; env: Record<string, string> }
interface Observation { status: number | null; stdout: string; stderr: string; written: string[] }
interface Sample { wallMs: number; cpuMs: number; rssMb: number }

// An empty home per variant, one skill checkout to register, and a fake vmem so doctor's floor check has an answer.
function fixture(name: string): Fixture {
  const root = join(stage, `fx-${name}`), bin = join(root, "bin"), home = join(root, "home"), cwd = join(root, "cwd");
  const skill = join(root, "checkout", "fixture-skill");
  for (const dir of [bin, home, cwd, skill]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: fixture-skill\ndescription: Fixture skill.\n---\n\nBody.\n");
  writeFileSync(join(bin, "vmem"), "#!/bin/sh\necho 'vmem 99.0.0'\n", { mode: 0o755 });
  const env: Record<string, string> = {
    HOME: home, AGENTHUB_HOME: join(root, "hub"), TMPDIR: join(root, "tmp"), PATH: `${bin}:${TOOLS}`, LANG: "C", NO_COLOR: "1",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  mkdirSync(env.TMPDIR!);
  const checkout = join(root, "checkout");
  must(["git", "init", "-q", "-b", "main"], checkout, env);
  must(["git", "add", "."], checkout, env);
  must(["git", "commit", "-qm", "fixture"], checkout, env);
  return { root, cwd, env };
}

const mask = (text: string, fx: Fixture): string => text
  .split(fx.root).join("<FX>")
  .split(stage).join("<STAGE>")
  .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "<TIME>")
  // Link receipts record the link's own filesystem identity, which differs between any two installs.
  .replace(/"(device|inode|birth)":"[\d.]+"/g, '"$1":"<ID>"');

/** Every file and link in the fixture home, by masked path and content. Bun's own transpiler cache is not askill output. */
function snapshot(fx: Fixture): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (/\/(?:Library\/Caches\/bun|\.cache\/bun|\.bun\/install\/cache)$/.test(path) || path === join(fx.root, "checkout", ".git")) continue;
      const info = lstatSync(path);
      const mode = (info.mode & 0o777).toString(8);
      if (info.isSymbolicLink()) files.set(mask(path, fx), `link ${mask(readlinkSync(path), fx)}`);
      else if (info.isDirectory()) walk(path);
      else files.set(mask(path, fx), `${mode} ${createHash("sha256").update(mask(readFileSync(path, "utf8"), fx)).digest("hex").slice(0, 16)}`);
    }
  };
  walk(fx.root);
  return files;
}

// Each call runs under a fresh probe process: on Linux a long-lived parent's per-child peak RSS is the largest child so far.
const probe = join(stage, "probe.ts");
writeFileSync(probe, `
const { cmd, cwd, env } = JSON.parse(await Bun.stdin.text());
const start = performance.now();
const result = Bun.spawnSync(cmd, { cwd, env, stdout: "pipe", stderr: "pipe" });
const wallMs = performance.now() - start;
const { cpuTime, maxRSS } = result.resourceUsage;
console.log(JSON.stringify({ wallMs, cpuMs: Number(cpuTime.user + cpuTime.system) / 1000, rssMb: Number(maxRSS) / 1048576,
  status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }));
`);

function call(fx: Fixture, cmd: string[]): { sample: Sample; obs: Observation } {
  const before = snapshot(fx);
  const result = Bun.spawnSync([BUN, probe], { cwd: stage, env: process.env, stdout: "pipe", stderr: "pipe",
    stdin: Buffer.from(JSON.stringify({ cmd, cwd: fx.cwd, env: fx.env })) });
  if (result.exitCode !== 0) throw new Error(`probe failed: ${result.stderr.toString()}`);
  const { wallMs, cpuMs, rssMb, status, stdout, stderr } = JSON.parse(result.stdout.toString());
  const after = snapshot(fx);
  const written = [...after].filter(([path, value]) => before.get(path) !== value).map(([path, value]) => `${path} ${value}`);
  for (const path of before.keys()) if (!after.has(path)) written.push(`${path} removed`);
  return { sample: { wallMs, cpuMs, rssMb }, obs: { status, stdout: mask(stdout, fx), stderr: mask(stderr, fx), written: written.sort() } };
}

const differences = (a: Observation, b: Observation): string[] => [
  ...(a.status === b.status ? [] : [`exit ${a.status} vs ${b.status}`]),
  ...(a.stdout === b.stdout ? [] : ["stdout differs"]),
  ...(a.stderr === b.stderr ? [] : ["stderr differs"]),
  ...(JSON.stringify(a.written) === JSON.stringify(b.written) ? [] : ["files written differ"]),
];

// Equivalence, in order on one fixture each, with the exit status each call must have: two equal failures prove nothing.
const fixtures: Record<Variant, Fixture> = { jit: fixture("jit"), aot: fixture("aot") };
const problems: string[] = [];
const CHECKOUT = "../checkout";
const CALLS: [number, ...string[]][] = [
  [0, "--version"], [0, "--version", "--json"], [0, "--help"], [0, "help", "setup"], [0, "manifest", "--json"], [0, "capabilities", "--json"],
  [0, "list"], [0, "list", "--json"], [0, "resolve", SKILL], [0, "resolve", SKILL, "--json"], [0, "resolve", SKILL, "--identity", "--json"],
  [1, "resolve", "no-such-skill"], [2, "nonsense"],
  [0, "env", "check"], [0, "env", "sync"], [0, "doctor", "--json"],
  [0, "source", "add", "fixture", CHECKOUT, "--apply"], [0, "source", "list", "--json"], [0, "source", "dirty", "--json"],
  [0, "resolve", "fixture-skill", "--json"],
  [0, "setup", "claude"], [0, "setup", "claude", "--apply", "--json"], [0, "setup", "claude", "--json"], [0, "doctor"],
  [0, "setup", "console"], [0, "setup", "console", "--apply"], [0, "setup", "console", "--undo"],
  [0, "setup", "claude", "--undo", "--json"], [0, "source", "remove", "fixture", "--apply"], [0, "list", "--json"],
];
const equivalence = CALLS.map(([expected, ...raw]) => {
  const run = (variant: Variant) => {
    const fx = fixtures[variant];
    return call(fx, [...command[variant], ...raw.map((arg) => arg === CHECKOUT ? join(fx.root, "checkout") : arg)]).obs;
  };
  const jit = run("jit"), compiled = run("aot"), name = raw.join(" ");
  const differs = differences(jit, compiled);
  if (differs.length) problems.push(`askill ${name}: ${differs.join(", ")}: ${(compiled.stderr || compiled.stdout).trim().slice(0, 240)}`);
  if (compiled.status !== expected) problems.push(`askill ${name}: exit ${compiled.status}, expected ${expected}: ${compiled.stderr.trim().slice(0, 240)}`);
  if (name === "--version" && compiled.stdout !== `${pkg.version}\n`) problems.push(`askill --version printed ${JSON.stringify(compiled.stdout)}, expected ${pkg.version}`);
  if (name === "setup claude --apply --json") checkLinks();
  if (name === "setup claude --undo --json" && links().length) problems.push(`setup claude --undo left ${links().length} links`);
  return { call: name, differs, jit, aot: compiled };
});

// Bun loads `.env` from the working directory for the JIT entry, so a project can set AGENTHUB_HOME there. The executable
// must use the same store, or `source add` registers a checkout where the other entry does not look.
const dotenvFixtures: Record<Variant, Fixture> = { jit: fixture("dotenv-jit"), aot: fixture("dotenv-aot") };
const dotenv = [["source", "add", "fixture", CHECKOUT, "--apply"], ["source", "list", "--json"]].map((raw) => {
  const run = (variant: Variant) => {
    const fx = dotenvFixtures[variant], { AGENTHUB_HOME: _, ...env } = fx.env;
    writeFileSync(join(fx.cwd, ".env"), `AGENTHUB_HOME=${join(fx.root, "project-hub")}\n`);
    return call({ ...fx, env }, [...command[variant], ...raw.map((arg) => arg === CHECKOUT ? join(fx.root, "checkout") : arg)]).obs;
  };
  const jit = run("jit"), compiled = run("aot"), name = `${raw.join(" ")} (AGENTHUB_HOME from .env)`;
  const differs = differences(jit, compiled);
  if (differs.length) problems.push(`askill ${name}: ${differs.join(", ")}`);
  if (compiled.status !== 0) problems.push(`askill ${name}: exit ${compiled.status}, expected 0: ${compiled.stderr.trim().slice(0, 240)}`);
  if (raw[1] === "add" && !compiled.written.some((line) => line.startsWith("<FX>/project-hub/skills/sources.json "))) {
    problems.push(`askill ${name}: wrote ${compiled.written.join(", ") || "nothing"}, not the store that .env names`);
  }
  return { call: name, differs, jit, aot: compiled };
});
equivalence.push(...dotenv);

/** Skill links the compiled variant made in the fixture's Claude skill root. */
function links(): string[] {
  const root = join(fixtures.aot.env.HOME!, ".claude", "skills");
  return existsSync(root) ? readdirSync(root).map((name) => join(root, name)) : [];
}

/** Every link must lead to a directory on disk, in the npm package or the registered checkout, with a readable SKILL.md. */
function checkLinks(): void {
  const homes = [`${realpathSync(installed)}/`, `${join(fixtures.aot.root, "checkout")}/`];
  const made = links();
  if (made.length !== catalog.skills.length + 1) problems.push(`setup claude --apply made ${made.length} links for ${catalog.skills.length + 1} skills`);
  for (const link of made) {
    try {
      const target = realpathSync(link);
      if (!homes.some((home) => target.startsWith(home))) throw new Error(`leads outside the package: ${target}`);
      if (!readFileSync(join(link, "SKILL.md"), "utf8").trim()) throw new Error("has an empty SKILL.md");
    } catch (error) {
      problems.push(`link ${mask(link, fixtures.aot)}: ${(error as Error).message}`);
    }
  }
}

// The executable without its package: package-free commands work, the others refuse and write nothing.
const loneDir = join(stage, "alone"), lone = join(loneDir, "askill"), loneFx = fixture("alone");
mkdirSync(loneDir);
copyFileSync(aot.exe, lone);
const FREE = [["--version"], ["--help"], ["manifest", "--json"], ["capabilities", "--json"], ["source", "list", "--json"], ["setup", "claude", "--undo", "--json"]];
const REFUSED = [
  ["list"], ["resolve", SKILL], ["resolve", SKILL, "--identity"], ["doctor"], ["env", "check"], ["env", "sync"], ["env", "sync", "--apply"],
  ["setup", "claude"], ["setup", "claude", "--apply"], ["setup", "console"], ["setup", "console", "--apply"],
  ["setup", "console", "--undo"],
];
// The missing package is reported first, also when AGENTHUB_HOME is unusable.
const badHome: Fixture = { ...loneFx, env: { ...loneFx.env, AGENTHUB_HOME: "relative" } };
const alone = [
  ...FREE.map((args) => ({ fx: loneFx, args, code: undefined as string | undefined })),
  ...[loneFx, badHome].flatMap((fx) => REFUSED.map((args) => ({ fx, args: [...args, "--json"], code: "package_root" as string | undefined }))),
].map(({ fx, args, code }) => {
  const { obs } = call(fx, [lone, ...args]);
  let actual: string | undefined;
  try { actual = JSON.parse(obs.stderr).code; } catch { /* no JSON error on stderr */ }
  const ok = code === undefined ? obs.status === 0 : obs.status === 1 && actual === code && obs.stdout === "" && obs.written.length === 0;
  if (!ok) problems.push(`askill ${args.join(" ")} without its package${fx === badHome ? " and with a relative AGENTHUB_HOME" : ""}: exit ${obs.status} ${actual ?? "without a code"}, expected ${code === undefined ? "exit 0" : `exit 1 ${code}`}, wrote ${obs.written.length} files: ${(obs.stderr || obs.stdout).trim().slice(0, 240)}`);
  return { call: `${args.join(" ")}${fx === badHome ? " (relative AGENTHUB_HOME)" : ""}`, expected: code, actual, obs };
});

if (flags.check) {
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`aot-measure --check failed: ${problems.length} problems. Run it again without --check and with --out FILE.json for the full output of each call`);
    process.exit(1);
  }
  console.log(`aot-measure --check ok: ${equivalence.length} calls match the JIT entry, ${alone.length} calls without the package (${platform()} ${arch()}, Bun ${Bun.version})`);
  process.exit(0);
}

// What the checker says about the entry point.
const check = Bun.spawnSync([BUN, "check", "--aot", "--no-pretty", "bin/askill.ts"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
const checkText = `exit ${check.exitCode}\n${check.stdout.toString()}${check.stderr.toString()}`.split(ROOT).join("<ROOT>").trim();

// Timed calls on a skill home with one registered source and linked skills, variants interleaved after warm-up.
for (const variant of ["jit", "aot"] as const) {
  const fx = fixtures[variant];
  for (const args of [["source", "add", "fixture", join(fx.root, "checkout"), "--apply"], ["setup", "claude", "--apply"]]) {
    const { obs } = call(fx, [...command[variant], ...args]);
    if (obs.status !== 0) throw new Error(`fixture setup (${variant}) exited ${obs.status}: ${obs.stderr}`);
  }
}
const OPS: Record<string, string[]> = { "--help": ["--help"], list: ["list"], [`resolve ${SKILL}`]: ["resolve", SKILL], doctor: ["doctor"] };
const GATED = ["list", `resolve ${SKILL}`];
const samples: Record<string, Record<Variant, Sample[]>> = {};
const timedMismatch: string[] = [];
for (const [op, args] of Object.entries(OPS)) {
  samples[op] = { jit: [], aot: [] };
  let reference: Observation | undefined;
  for (let index = 0; index < WARMUP + RUNS; index++) {
    for (const variant of index % 2 ? ["aot", "jit"] as const : ["jit", "aot"] as const) {
      const { sample, obs } = call(fixtures[variant], [...command[variant], ...args]);
      if (obs.status !== 0) throw new Error(`timed ${op} (${variant}) exited ${obs.status}: ${obs.stderr}`);
      reference ??= obs;
      const differs = differences(reference, obs);
      if (differs.length) timedMismatch.push(`${op} ${variant} run ${index}: ${differs.join(", ")}`);
      if (index >= WARMUP) samples[op]![variant].push(sample);
    }
  }
}

const pct = (values: number[], p: number): number => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(p / 100 * values.length) - 1)]!;
const cell = (rows: Sample[], key: keyof Sample) => `${pct(rows.map((row) => row[key]), 50).toFixed(1)} / ${pct(rows.map((row) => row[key]), 95).toFixed(1)}`;
// A remote mirror carries no .git, so the caller names the commit there.
const commit = process.env.ASKILL_MEASURE_COMMIT ?? must(["git", "rev-parse", "HEAD"], ROOT).trim();
// A faster executable that behaves differently does not pass.
const equivalent = timedMismatch.length === 0 && problems.length === 0;
const gate: Record<string, { change: number; met: boolean }> = {};
const lines = [
  `### ${platform()} ${arch()}`, "",
  `- commit \`${commit}\` (${pkg.name} ${pkg.version}), Bun ${Bun.version} for both variants, ${cpus().length} CPUs, kernel ${release()}`,
  `- dependencies of both variants: ${Object.entries(dependencies).map(([dep, version]) => `${dep} ${version}`).join(", ")}`,
  `- executable ${(aot.bytes / 1e6).toFixed(1)} MB (built in ${(aot.ms / 1000).toFixed(1)} s)`,
  `- ${RUNS} timed runs per op and variant after ${WARMUP} warm-ups, variants interleaved`, "",
  "| op | JIT wall ms p50 / p95 | AOT wall ms p50 / p95 | JIT CPU ms p50 / p95 | AOT CPU ms p50 / p95 | JIT peak RSS MiB p50 / p95 | AOT peak RSS MiB p50 / p95 | p50 wall change | at least 25% lower, equivalent |",
  "|---|---|---|---|---|---|---|---|---|",
];
for (const [op, { jit, aot: compiled }] of Object.entries(samples)) {
  const base = pct(jit.map((row) => row.wallMs), 50);
  const change = (pct(compiled.map((row) => row.wallMs), 50) / base - 1) * 100;
  const met = change <= -25 && equivalent;
  if (GATED.includes(op)) gate[op] = { change, met };
  lines.push(`| \`${op}\` | ${(["wallMs", "cpuMs", "rssMb"] as const).flatMap((key) => [cell(jit, key), cell(compiled, key)]).join(" | ")} | ${change.toFixed(0)}% | ${GATED.includes(op) ? (met ? "met" : "not met") : "not gated"} |`);
}
lines.push("", "bun check --aot:", "", "```", checkText, "```", "", "Equivalence, JIT against the executable:", "");
for (const { call: name, differs, jit } of equivalence) lines.push(`- \`askill ${name}\`: ${differs.join(", ") || "same"} (exit ${jit.status})`);
lines.push(`- timed calls: ${timedMismatch.join("; ") || "all same"}`, "", "Without the package beside it:", "");
for (const { call: name, actual, obs } of alone) lines.push(`- \`askill ${name}\`: exit ${obs.status}${actual ? ` ${actual}` : ""}, ${obs.written.length} files written`);
if (problems.length) lines.push("", "Problems:", "", ...problems.map((problem) => `- ${problem}`));
console.log(lines.join("\n"));

if (flags.out) {
  writeFileSync(flags.out, JSON.stringify({ platform: platform(), arch: arch(), cpus: cpus().length, commit, bun: Bun.version,
    runs: RUNS, warmup: WARMUP, dependencies, check: checkText, problems, equivalence, alone, samples, timedMismatch, gate }, null, 2));
}
if (problems.length || timedMismatch.length) process.exitCode = 1;
if (existsSync(join(ROOT, "askill"))) throw new Error("a compiled executable appeared in the package root");
