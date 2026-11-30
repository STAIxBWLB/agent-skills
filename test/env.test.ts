import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkEnv, envHash, syncEnv } from "../src/index.ts";
import { runStep } from "../src/env.ts";
import { repoRoot, sandbox, treeSnapshot, type Sandbox } from "./helpers.ts";

let box: Sandbox;
let envDir: string;
beforeEach(() => {
  box = sandbox();
  envDir = join(box.base, "envs-default");
  mkdirSync(envDir);
  writeFileSync(join(envDir, "pyproject.toml"), "[project]\nname = \"fixture\"\n");
  writeFileSync(join(envDir, "package.json"), "{}\n");
});
afterEach(() => box.cleanup());

/** Hermetic builder: records the lockfiles it saw instead of running uv and pnpm. */
const fake = (seen: string[]) => (target: string) => {
  seen.push(...readdirSync(target).sort());
  writeFileSync(join(target, "built.txt"), "ok");
};

describe("askill env", () => {
  test("hash follows lockfile bytes", () => {
    const before = envHash(envDir);
    expect(before).toMatch(/^[a-f0-9]{16}$/);
    writeFileSync(join(envDir, "package.json"), "{\"x\":1}\n");
    expect(envHash(envDir)).not.toBe(before);
  });

  test("check is missing, sync without --apply writes nothing", () => {
    expect(checkEnv(envDir, box.skills).state).toBe("missing");
    const preview = syncEnv(envDir, box.skills, false, () => { throw new Error("must not build"); });
    expect(preview.applied).toBe(false);
    expect(existsSync(box.hub)).toBe(false);
  });

  test("sync stages env/<hash>/ then flips env/current; drift is detected and re-synced", () => {
    const seen: string[] = [];
    const first = syncEnv(envDir, box.skills, true, fake(seen));
    expect(first.state).toBe("ready");
    expect(first.built).toBe(true);
    expect(seen).toEqual(["package.json", "pyproject.toml"]);
    expect(readlinkSync(join(box.skills, "env", "current"))).toBe(first.hash);
    expect(readFileSync(join(box.skills, "env", first.hash, "built.txt"), "utf8")).toBe("ok");

    expect(syncEnv(envDir, box.skills, true, () => { throw new Error("no rebuild"); }).built).toBe(false);

    writeFileSync(join(envDir, "package.json"), "{\"changed\":true}\n");
    expect(checkEnv(envDir, box.skills).state).toBe("drift");
    const second = syncEnv(envDir, box.skills, true, fake([]));
    expect(second.hash).not.toBe(first.hash);
    expect(readlinkSync(join(box.skills, "env", "current"))).toBe(second.hash);
  });

  test("a failed build leaves env/current pointing at the previous env, never dangling", () => {
    const first = syncEnv(envDir, box.skills, true, fake([]));
    writeFileSync(join(envDir, "package.json"), "{\"v\":2}\n");
    expect(() => syncEnv(envDir, box.skills, true, () => { throw new Error("build broke"); })).toThrow("build broke");
    expect(readlinkSync(join(box.skills, "env", "current"))).toBe(first.hash);
    expect(existsSync(join(box.skills, "env", "current", "built.txt"))).toBe(true);
    expect(readdirSync(join(box.skills, "env")).sort()).toEqual([first.hash, "current"].sort());
  });

  test("an env directory without its completion marker is rebuilt", () => {
    const first = syncEnv(envDir, box.skills, true, fake([]));
    rmSync(join(box.skills, "env", first.hash, ".askill-env-complete"));
    expect(checkEnv(envDir, box.skills).state).toBe("broken");
    expect(syncEnv(envDir, box.skills, true, fake([])).built).toBe(true);
  });

  test("CLI env check reports the bundled envs/default", () => {
    const r = box.run("env", "check", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).state).toBe("missing");
    expect(box.run("env", "bogus", "--json").code).toBe(2);
  });

  test("concurrent syncs of one hash build once and leave env/current complete", async () => {
    const script = join(box.base, "sync.ts");
    writeFileSync(script, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncEnv } from ${JSON.stringify(join(repoRoot, "src", "env.ts"))};
const r = syncEnv(${JSON.stringify(envDir)}, ${JSON.stringify(box.skills)}, true, (target) => {
  Bun.sleepSync(300);
  writeFileSync(join(target, "built-by"), String(process.pid));
});
console.log(JSON.stringify(r));
`);
    const procs = [0, 1, 2].map(() => Bun.spawn(["bun", script], { stdout: "pipe", stderr: "pipe" }));
    expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0, 0]);
    const results = await Promise.all(procs.map(async (p) => JSON.parse(await new Response(p.stdout).text())));
    expect(results.filter((r) => r.built).length).toBe(1);
    expect(results.every((r) => r.state === "ready")).toBe(true);
    expect(checkEnv(envDir, box.skills).state).toBe("ready");
  });

  test("different hashes publish in lock order", async () => {
    const newer = join(box.base, "newer");
    mkdirSync(newer);
    writeFileSync(join(newer, "package.json"), '{"newer":true}');
    const holding = join(box.base, "old-building");
    const started = join(box.base, "new-started");
    const script = join(box.base, "sync-two.ts");
    writeFileSync(script, `
import { existsSync, writeFileSync } from "node:fs";
import { syncEnv } from ${JSON.stringify(join(repoRoot, "src", "env.ts"))};
const [dir, first] = process.argv.slice(2);
if (!first) writeFileSync(${JSON.stringify(started)}, "");
const result = syncEnv(dir, ${JSON.stringify(box.skills)}, true, () => {
  if (!first) return;
  writeFileSync(${JSON.stringify(holding)}, "");
  const deadline = Date.now() + 2000;
  while (!existsSync(${JSON.stringify(started)}) && Date.now() < deadline) Bun.sleepSync(10);
  if (!existsSync(${JSON.stringify(started)})) throw new Error("second sync did not start");
  Bun.sleepSync(400);
});
if (result.state !== "ready" || !result.built) process.exit(1);
`);
    const env = { PATH: process.env.PATH ?? "", ...box.env };
    const first = Bun.spawn(["bun", script, envDir, "first"], { env });
    try {
      const deadline = Date.now() + 2000;
      while (!existsSync(holding) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(holding)).toBe(true);
      const second = Bun.spawn(["bun", script, newer], { env });
      expect(await Promise.all([first.exited, second.exited])).toEqual([0, 0]);
      expect(readlinkSync(join(box.skills, "env", "current"))).toBe(envHash(newer));
      expect(checkEnv(newer, box.skills).state).toBe("ready");
    } finally {
      await first.exited;
    }
  });

  test("build step output goes to stderr, so --json stdout stays one document", () => {
    const tool = join(box.base, "bin");
    mkdirSync(tool);
    writeFileSync(join(tool, "noisy"), "#!/bin/sh\necho stdout-noise\necho stderr-noise >&2\n", { mode: 0o755 });
    const script = join(box.base, "step.ts");
    writeFileSync(script, `
import { runStep } from ${JSON.stringify(join(repoRoot, "src", "env.ts"))};
runStep(["noisy"], ${JSON.stringify(box.base)});
console.log(JSON.stringify({ ok: true }));
`);
    const r = Bun.spawnSync(["bun", script], { env: { ...process.env, PATH: `${tool}:${process.env.PATH}` } });
    expect(JSON.parse(r.stdout.toString())).toEqual({ ok: true });
    expect(r.stderr.toString()).toContain("stdout-noise");
    expect(r.stderr.toString()).toContain("stderr-noise");
  });

  test("a missing build tool is env_tool_missing with a next step", () => {
    expect(() => runStep(["askill-no-such-tool"], box.base)).toThrow("is not on PATH");
  });
});

test.each(["home", "env"])("env sync refuses when %s was relinked into Maru", (state) => {
  const maru = join(box.home, ".maru", "skills");
  mkdirSync(maru, { recursive: true, mode: 0o755 });
  mkdirSync(box.skills, { recursive: true });
  writeFileSync(join(maru, "sentinel"), "legacy");
  const path = state === "home" ? box.skills : join(box.skills, "env");
  if (state === "home") rmSync(path, { recursive: true });
  symlinkSync(maru, path);
  const before = treeSnapshot(maru);
  expect(() => syncEnv(envDir, box.skills, true, fake([]), box.env))
    .toThrow(expect.objectContaining({ code: "maru_root", next: expect.any(String) }));
  expect(treeSnapshot(maru)).toEqual(before);
});

test.each([false, true])("env sync leaves Maru untouched when env is relinked during a build (builder fails: %s)", (fail) => {
  const maru = join(box.home, ".maru", "skills");
  const env = join(box.skills, "env");
  const oldEnv = join(box.base, "abandoned-env");
  const hash = envHash(envDir);
  mkdirSync(join(maru, hash), { recursive: true, mode: 0o755 });
  writeFileSync(join(maru, hash, "sentinel"), "legacy");
  const before = treeSnapshot(maru);
  expect(() => syncEnv(envDir, box.skills, true, (target) => {
    writeFileSync(join(target, "partial"), "partial build");
    renameSync(env, oldEnv);
    symlinkSync(maru, env);
    if (fail) throw new Error("builder failed");
  }, box.env)).toThrow(expect.objectContaining({ code: "maru_root", message: expect.stringContaining("cleanup left the staged build") }));
  expect(treeSnapshot(maru)).toEqual(before);
  expect(readFileSync(join(oldEnv, hash, "partial"), "utf8")).toBe("partial build");
  expect(existsSync(join(oldEnv, hash, ".askill-env-complete"))).toBe(false);
});

test("env check rejects external current and sync rebuilds an invalid completion marker", () => {
  const hash = envHash(envDir);
  const env = join(box.skills, "env");
  const current = join(env, "current");
  const external = join(box.base, "external", hash);
  mkdirSync(external, { recursive: true });
  mkdirSync(env, { recursive: true });
  writeFileSync(join(external, ".askill-env-complete"), hash);
  symlinkSync(external, current);
  expect(checkEnv(envDir, box.skills).state).toBe("broken");
  const first = syncEnv(envDir, box.skills, true, fake([]), box.env);
  expect(first.state).toBe("ready");
  expect(first.built).toBe(true);
  expect(readlinkSync(current)).toBe(hash);
  writeFileSync(join(env, hash, ".askill-env-complete"), "wrong hash");
  expect(checkEnv(envDir, box.skills).state).toBe("broken");
  expect(syncEnv(envDir, box.skills, true, fake([]), box.env)).toMatchObject({ state: "ready", built: true });
  expect(readFileSync(join(external, ".askill-env-complete"), "utf8")).toBe(hash);
});
