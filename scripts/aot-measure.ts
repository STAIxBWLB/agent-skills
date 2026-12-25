// Compares a `bun compile` (AOT) askill executable with the JIT entry: source assumptions, equivalence and timings.
// Usage: bun scripts/aot-measure.ts [--runs N] [--warmup N] [--out FILE.json]
// Everything is built and run in a temporary stage outside the package; the package is only read.
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import catalog from "../manifest.json";
import pkg from "../package.json";
import { parsePackJson } from "./npm-pack-json.mjs";

const { values: flags } = parseArgs({ options: {
  runs: { type: "string", default: "15" }, warmup: { type: "string", default: "2" }, out: { type: "string" },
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
// The executable bundles the checkout's dependencies. The JIT entry gets the same versions, or a newer release inside a
// range would put different code on each side.
const versionIn = (dir: string, dep: string): string => JSON.parse(readFileSync(join(dir, "node_modules", dep, "package.json"), "utf8")).version;
const dependencies = Object.fromEntries(Object.keys(pkg.dependencies).map((dep) => [dep, versionIn(ROOT, dep)]));
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "askill-aot-measure", private: true, overrides: dependencies }));
const packed = Bun.spawnSync(["npm", "pack", "--json", "--ignore-scripts", "--pack-destination", stage], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
if (packed.exitCode !== 0) throw new Error(`npm pack exited ${packed.exitCode}: ${packed.stderr.toString()}`);
must(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--package-lock=false",
  join(stage, parsePackJson(packed.stdout.toString(), pkg.name).filename)], app);
for (const [dep, wanted] of Object.entries(dependencies)) {
  const actual = versionIn(app, dep);
  if (actual !== wanted) throw new Error(`the JIT install has ${dep} ${actual}, but the checkout builds with ${wanted}; run pnpm install --frozen-lockfile and try again`);
}

// T1: what the checker says about the entry point.
const check = Bun.spawnSync([BUN, "check", "--aot", "--no-pretty", "bin/askill.ts"], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
const checkText = `exit ${check.exitCode}\n${check.stdout.toString()}${check.stderr.toString()}`.split(ROOT).join("<ROOT>").trim();

function build(cwd: string, name: string, assets: string[] = []): { exe: string; bytes: number; ms: number } {
  const out = join(stage, `build-${name}`), run = join(stage, name === "aot" ? "app/compiled" : `run-${name}`);
  mkdirSync(out);
  mkdirSync(run, { recursive: true });
  const start = performance.now();
  must([BUN, "compile", "bin/askill.ts", ...assets.flatMap((asset) => ["--asset", asset]), "--outfile", join(out, "askill")], cwd);
  const ms = performance.now() - start;
  // Moved away from the build tree, so nothing can resolve against it.
  renameSync(join(out, "askill"), join(run, "askill"));
  rmSync(out, { recursive: true });
  return { exe: join(run, "askill"), bytes: statSync(join(run, "askill")).size, ms };
}

// The unchanged source, without and with embedded files.
const ASSETS = ["manifest.json", "package.json", "skills", "envs", "src/ui"];
const plain = build(ROOT, "plain");
const embedded = build(ROOT, "assets", ASSETS);

// A stage-only copy whose package root is the installed package next to the executable. Without it no catalog command
// runs, so there would be nothing to time. The change is made here and never in src/.
const patched = join(stage, "patched");
mkdirSync(patched);
for (const entry of ["bin", "src", "package.json", "tsconfig.json"]) cpSync(join(ROOT, entry), join(patched, entry), { recursive: true });
symlinkSync(join(ROOT, "node_modules"), join(patched, "node_modules"));
const FROM = 'fileURLToPath(new URL("../", import.meta.url))';
const TO = `join(dirname(realpathSync(process.execPath)), "../node_modules/${pkg.name}/")`;
for (const file of ["src/cli.ts", "src/console.ts"]) {
  const path = join(patched, file), text = readFileSync(path, "utf8");
  if (text.split(FROM).length !== 2) throw new Error(`${file} no longer holds exactly one package-root expression; update the stage patch`);
  const imports = file === "src/cli.ts" ? 'import { dirname } from "node:path";\nimport { realpathSync } from "node:fs";\n' : 'import { realpathSync } from "node:fs";\n';
  writeFileSync(path, imports + text.replace(FROM, TO));
}
const aot = build(patched, "aot");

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

// T2: each source assumption in the unchanged source, without and with embedded files, against JIT.
const ITEMS: [string, string[]][] = [
  ["src/cli.ts package root, src/catalog.ts: list", ["list"]],
  ["src/cli.ts package root, src/catalog.ts: resolve", ["resolve", SKILL, "--json"]],
  ["src/cli.ts envDir: env check", ["env", "check", "--json"]],
  ["src/console.ts PACKAGE_ROOT, src/ui/plugin.ts: setup console", ["setup", "console", "--json"]],
  ["src/doctor.ts requires: doctor", ["doctor", "--json"]],
  ["skill links: setup claude", ["setup", "claude", "--skills", SKILL, "--apply", "--json"]],
];
const assumptions = ITEMS.map(([item, args]) => {
  const jit = call(fixture(`item-jit-${ITEMS.findIndex(([name]) => name === item)}`), [...command.jit, ...args]).obs;
  const variants = ([["plain", plain.exe], ["assets", embedded.exe], ["stage patch", aot.exe]] as const).map(([name, exe]) => {
    const obs = call(fixture(`item-${name.replace(" ", "-")}-${ITEMS.findIndex(([other]) => other === item)}`), [exe, ...args]).obs;
    return { name, differs: differences(jit, obs), obs };
  });
  return { item, args, jit, variants };
});

// Equivalence, JIT against the stage-patched executable, in order on one fixture each.
const fixtures: Record<Variant, Fixture> = { jit: fixture("jit"), aot: fixture("aot") };
const CHECKOUT = "../checkout";
const CALLS: string[][] = [
  ["--version"], ["--help"], ["help", "setup"], ["manifest", "--json"], ["capabilities", "--json"],
  ["list"], ["list", "--json"], ["resolve", SKILL], ["resolve", SKILL, "--json"], ["resolve", "no-such-skill"], ["nonsense"],
  ["env", "check"], ["env", "sync"], ["doctor", "--json"],
  ["source", "add", "fixture", CHECKOUT, "--apply"], ["source", "list", "--json"], ["source", "dirty", "--json"],
  ["resolve", "fixture-skill", "--json"],
  ["setup", "claude"], ["setup", "claude", "--apply", "--json"], ["setup", "claude", "--json"], ["doctor"],
  ["setup", "console"], ["setup", "console", "--apply"], ["setup", "console", "--undo"],
  ["setup", "claude", "--undo", "--json"], ["source", "remove", "fixture", "--apply"], ["list", "--json"],
];
const equivalence = CALLS.map((raw) => {
  const run = (variant: Variant) => {
    const fx = fixtures[variant];
    return call(fx, [...command[variant], ...raw.map((arg) => arg === CHECKOUT ? join(fx.root, "checkout") : arg)]).obs;
  };
  const jit = run("jit"), compiled = run("aot");
  return { call: raw.join(" "), differs: differences(jit, compiled), jit, aot: compiled };
});

// T3: timed calls on a skill home with one registered source and linked skills, variants interleaved after warm-up.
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
const equivalent = timedMismatch.length === 0 && equivalence.every(({ differs }) => differs.length === 0);
const gate: Record<string, { change: number; met: boolean }> = {};
const lines = [
  `### ${platform()} ${arch()}`, "",
  `- commit \`${commit}\` (${pkg.name} ${pkg.version}), Bun ${Bun.version} for both variants, ${cpus().length} CPUs, kernel ${release()}`,
  `- dependencies of both variants: ${Object.entries(dependencies).map(([dep, version]) => `${dep} ${version}`).join(", ")}`,
  `- executable ${(aot.bytes / 1e6).toFixed(1)} MB (built in ${(aot.ms / 1000).toFixed(1)} s); with embedded files ${(embedded.bytes / 1e6).toFixed(1)} MB`,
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
lines.push("", "bun check --aot:", "", "```", checkText, "```", "", "Source assumptions, compared with JIT:", "");
for (const { item, variants } of assumptions) {
  lines.push(`- ${item}`);
  for (const { name, differs, obs } of variants) {
    lines.push(`  - ${name}: ${differs.join(", ") || "same"} (exit ${obs.status})${differs.length ? `: ${(obs.stderr || obs.stdout).trim().slice(0, 240)}` : ""}`);
  }
}
lines.push("", "Equivalence, JIT against the stage-patched executable:", "");
for (const { call: name, differs, jit } of equivalence) lines.push(`- \`askill ${name}\`: ${differs.join(", ") || "same"} (exit ${jit.status})`);
lines.push(`- timed calls: ${timedMismatch.join("; ") || "all same"}`);
console.log(lines.join("\n"));

if (flags.out) {
  writeFileSync(flags.out, JSON.stringify({ platform: platform(), arch: arch(), cpus: cpus().length, commit, bun: Bun.version,
    runs: RUNS, warmup: WARMUP, dependencies, check: checkText, assumptions, equivalence, samples, timedMismatch, gate }, null, 2));
}
if (existsSync(join(ROOT, "askill"))) throw new Error("a compiled executable appeared in the package root");
