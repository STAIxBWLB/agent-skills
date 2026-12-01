import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { activeCatalog, addSource, applySetup, meetsFloor, planSetup, runDoctor } from "../src/index.ts";
import { bin, repoRoot, sandbox, writeSkill, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

const doctor = (vmem: string | null = "0.16.0") =>
  runDoctor({ root: repoRoot, home: box.skills, env: box.env, vmemVersion: () => vmem });
const ids = (report: ReturnType<typeof doctor>, level: string) =>
  report.checks.filter((check) => check.level === level).map((check) => check.id);

const runHint = (next: string) => Bun.spawnSync(["sh", "-c", 'askill() { bun "$ASKILL_BIN" "$@"; }; ' + next], {
  env: { PATH: process.env.PATH ?? "", ...box.env, ASKILL_BIN: bin },
});

describe("askill doctor", () => {
  test("a fresh home has no failures and writes nothing", () => {
    const report = doctor();
    expect(report.counts.fail).toBe(0);
    expect(ids(report, "warn")).toEqual(["env"]);
    expect(existsSync(box.hub)).toBe(false);
  });

  test("doctor lists Kimi, Jcode and Antigravity user roots", () => {
    const result = box.run("doctor", "--json");
    expect(result.code).toBe(0);
    const checks = JSON.parse(result.out).checks;
    for (const [host, suffix] of [
      ["kimi", ".kimi-code/skills"], ["jcode", ".jcode/skills"], ["agy", ".gemini/antigravity-cli/skills"],
    ] as const) {
      expect(checks).toContainEqual({ id: `root:${host}`, level: "ok", message: `user skill root ${join(box.home, suffix)}` });
    }
  });

  test.each(["absent", "empty"])("doctor warns about a %s Maru-backed user root", (state) => {
    box.env.KIMI_CODE_HOME = join(box.home, ".maru");
    const root = join(box.env.KIMI_CODE_HOME, "skills");
    if (state === "empty") mkdirSync(root, { recursive: true });
    const checks = doctor().checks.filter((check) => check.id === "root:kimi");
    expect(checks).toEqual([expect.objectContaining({
      level: "warn",
      message: expect.stringContaining(`maru_root: kimi's skill root is ${root}`),
      next: expect.stringContaining("outside ~/.maru"),
    })]);
    expect(existsSync(root)).toBe(state === "empty");
  });

  test("vmem floor from manifest.json requires", () => {
    expect(meetsFloor("0.8.0", ">=0.8.0")).toBe(true);
    expect(meetsFloor("0.10.1", ">=0.8.0")).toBe(true);
    expect(meetsFloor("0.7.9", ">=0.8.0")).toBe(false);
    expect(ids(doctor("0.7.0"), "fail")).toEqual(["vmem"]);
    expect(ids(doctor(null), "warn")).toContain("vmem");
  });

  test("duplicates, broken active links, dangling host links and dirty sources are reported", () => {
    const dup = join(box.base, "dup"); writeSkill(dup, "yunmun");
    Bun.spawnSync(["git", "init", "-q", dup]);
    addSource(box.skills, "dup", dup, "local", true);
    const extra = join(box.base, "extra"); writeSkill(extra, "solo");
    addSource(box.skills, "extra", extra, "private", true);
    applySetup(planSetup({ target: "claude", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills: ["solo"] }), box.skills);
    rmSync(join(extra, "solo"), { recursive: true });

    const report = doctor();
    const fails = ids(report, "fail");
    expect(fails).toContain("duplicate:yunmun");
    expect(fails).toContain("active:solo");
    expect(fails).toContain("receipt:claude:solo");
    expect(ids(report, "warn")).toContain("dirty:dup");

    const r = box.run("doctor", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).counts.fail).toBeGreaterThan(0);
  });

  test("tool markers are listed as left untouched; legacy ~/.maru/skills gets a read-only hint", () => {
    const root = join(box.home, ".claude", "skills", "vault-x");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, ".vmem-skill.json"), "{}");
    mkdirSync(join(box.home, ".claude", "skills", "hwp"));
    mkdirSync(join(box.home, ".maru", "skills"), { recursive: true });
    const report = doctor();
    expect(report.checks.find((check) => check.id === "markers")?.message).toContain("claude/vault-x (.vmem-skill.json)");
    expect(report.checks.find((check) => check.id === "markers")?.message).toContain("claude/hwp (hwp)");
    const legacy = report.checks.find((check) => check.id === "legacy")!;
    expect(legacy.level).toBe("warn");
    expect(legacy.message).toContain("never changes them");
  });

  test("a symlinked host root is reported per root, and the other checks still run", () => {
    const real = join(box.base, "dotfiles-claude");
    mkdirSync(join(real, "skills", "x"), { recursive: true });
    symlinkSync(real, join(box.home, ".claude"));
    const report = doctor();
    const root = report.checks.find((check) => check.id === "root:claude");
    expect(root?.level).toBe("warn");
    expect(root?.message).toContain("unsafe-path");
    expect(report.checks.some((check) => check.id === "vmem")).toBe(true);
    expect(report.checks.some((check) => check.id === "env")).toBe(true);
  });

  test("an invalid receipt becomes a receipt check with a next step, not a catalog_error", () => {
    applySetup(planSetup({ target: "claude", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills: ["yunmun"] }), box.skills);
    const dir = join(box.skills, "receipts");
    const file = readdirSync(dir).find((name) => name.endsWith(".json"))!;
    const value = JSON.parse(readFileSync(join(dir, file), "utf8"));
    value.installed.link = "/absolute/not/allowed";
    writeFileSync(join(dir, file), JSON.stringify(value));
    const report = doctor();
    const check = report.checks.find((c) => c.id === "receipt:claude:yunmun")!;
    expect(check.level).toBe("fail");
    expect(check.message).toContain("invalid-receipt");
    expect(check.next).toContain(`Restore ${join(dir, file)}`);
    expect(check.next).toContain("check the host link by hand");
    expect(check.next).not.toContain("*");
    expect(report.checks.find((c) => c.id === "catalog")?.level).toBe("ok");
    const r = box.run("doctor", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).checks.some((c: { id: string }) => c.id === "env")).toBe(true);
  });

  test("unreadable receipts and foreign active entries fail doctor with recovery steps", () => {
    const dir = join(box.skills, "receipts");
    const receipt = join(dir, `skill-${"a".repeat(64)}.json`);
    const active = join(box.skills, "active", "yunmun");
    mkdirSync(dir, { recursive: true });
    writeFileSync(receipt, "{bad");
    mkdirSync(active, { recursive: true });
    const result = box.run("doctor", "--json");
    expect(result.code).toBe(1);
    const checks = JSON.parse(result.out).checks;
    expect(checks.find((check: { id: string }) => check.id === `receipt:${receipt}`)).toMatchObject({
      level: "fail", message: expect.stringContaining(receipt),
      next: expect.stringContaining("check the host link by hand"),
    });
    expect(checks.find((check: { id: string }) => check.id === "active:yunmun")).toMatchObject({
      level: "fail", message: expect.stringContaining(`active-foreign: ${active}`),
      next: expect.stringContaining("move it aside"),
    });
  });

  test("a broken active link for a skill gone from the catalog suggests --undo", () => {
    const extra = join(box.base, "extra"); writeSkill(extra, "solo");
    addSource(box.skills, "extra", extra, "private", true);
    applySetup(planSetup({ target: "claude", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills: ["solo"] }), box.skills);
    rmSync(join(extra, "solo"), { recursive: true });
    const next = doctor().checks.find((c) => c.id === "active:solo")?.next;
    expect(next).toBe("askill setup all --skills solo --undo");
    const foreign = join(box.home, ".codex", "skills", "solo");
    mkdirSync(join(foreign, ".."), { recursive: true });
    writeFileSync(foreign, "unmanaged");
    expect(runHint(next!).exitCode).toBe(0);
    expect(readFileSync(foreign, "utf8")).toBe("unmanaged");
    expect(existsSync(join(box.claudeRoot, "solo"))).toBe(false);
  });
});

test("doctor detects missing active links and orphaned active links with working recovery", () => {
  expect(box.run("setup", "claude", "--skills", "yunmun", "--apply").code).toBe(0);
  const active = join(box.skills, "active", "yunmun");
  rmSync(active);
  expect(ids(doctor(), "fail")).toContain("active-missing:claude:yunmun");
  expect(box.run("setup", "claude", "--skills", "yunmun", "--root", box.claudeRoot, "--apply").code).toBe(0);
  expect(ids(doctor(), "fail")).not.toContain("active-missing:claude:yunmun");
  const dir = join(box.skills, "receipts");
  rmSync(join(dir, readdirSync(dir)[0]!));
  const orphan = doctor().checks.find((check) => check.id === "active-orphan:yunmun");
  expect(orphan).toMatchObject({ level: "fail", next: "askill setup all --skills yunmun --undo" });
  expect(box.run("setup", "all", "--skills", "yunmun", "--undo").code).toBe(0);
  expect(existsSync(active)).toBe(false);
  expect(ids(doctor(), "fail")).not.toContain("active-orphan:yunmun");
});

test("doctor accepts different host sources and does not infer orphans from unreadable receipts", () => {
  expect(box.run("setup", "claude", "--skills", "yunmun", "--apply").code).toBe(0);
  const source = join(box.base, "override");
  writeSkill(join(source, "skills"), "yunmun");
  writeFileSync(join(source, "manifest.json"), JSON.stringify({ skills: [{ name: "yunmun", path: "skills/yunmun", tags: [] }] }));
  addSource(box.skills, "override", source, "core-override", true, box.env);
  expect(box.run("setup", "codex", "--skills", "yunmun", "--apply").code).toBe(0);
  expect(ids(doctor(), "fail")).toEqual([]);
  const dir = join(box.skills, "receipts");
  for (const file of readdirSync(dir)) writeFileSync(join(dir, file), "{broken");
  const failed = ids(doctor(), "fail");
  expect(failed.filter((id) => id.startsWith("receipt:"))).toHaveLength(2);
  expect(failed).not.toContain("active-orphan:yunmun");
});

test.each(["dangling receipt", "broken active"] as const)("doctor's %s hints repair only the recorded host roots", (kind) => {
  const source = join(box.base, "original-source");
  writeSkill(source, "solo");
  addSource(box.skills, "solo-source", source, "local", true, box.env);
  const roots = kind === "broken active"
    ? [{ host: "claude", root: join(box.base, "custom claude") }, { host: "codex", root: join(box.base, "custom codex") }]
    : [{ host: "claude", root: join(box.base, "custom claude") }];
  for (const { host, root } of roots) {
    expect(box.run("setup", host, "--root", root, "--skills", "solo", "--apply").code).toBe(0);
  }
  const updated = join(box.base, "moved-source");
  renameSync(source, updated);
  expect(box.run("source", "remove", "solo-source", "--apply").code).toBe(0);
  addSource(box.skills, "solo-source", updated, "local", true, box.env);
  expect(existsSync(join(source, "solo"))).toBe(false);

  const result = box.run("doctor", "--json");
  const checks = (JSON.parse(result.out) as ReturnType<typeof doctor>).checks;
  const hints = checks.filter((check) => kind === "dangling receipt" ? check.id === "receipt:claude:solo" : /^active:solo(?::|$)/.test(check.id));
  expect(hints.map((check) => check.next).sort()).toEqual(roots.map(({ host, root }) =>
    `askill setup ${host} --skills solo --root '${root}' --apply`).sort());
  for (const check of hints) expect(runHint(check.next!).exitCode).toBe(0);
  for (const { root } of roots) expect(resolve(root, readlinkSync(join(root, "solo")))).toBe(join(updated, "solo"));
  expect(existsSync(join(box.claudeRoot, "solo"))).toBe(false);
  expect(existsSync(join(box.home, ".codex", "skills", "solo"))).toBe(false);
  expect(readdirSync(join(box.skills, "receipts"))).toHaveLength(roots.length);
});

test("doctor's broken orphan active hint removes only the owned active link", () => {
  const source = join(box.base, "source");
  writeSkill(source, "solo");
  addSource(box.skills, "solo", source, "local", true, box.env);
  expect(box.run("setup", "claude", "--skills", "solo", "--apply").code).toBe(0);
  const dir = join(box.skills, "receipts");
  rmSync(join(dir, readdirSync(dir)[0]!));
  const preserved = join(box.claudeRoot, "solo");
  const target = readlinkSync(preserved);
  const updated = join(box.base, "moved-source");
  renameSync(source, updated);
  expect(box.run("source", "remove", "solo", "--apply").code).toBe(0);
  addSource(box.skills, "solo", updated, "local", true, box.env);
  expect(box.run("resolve", "solo", "--json").code).toBe(0);
  const next = doctor().checks.find((check) => check.id === "active:solo")?.next;
  expect(next).toBe("askill setup all --skills solo --undo");
  expect(runHint(next!).exitCode).toBe(0);
  expect(readlinkSync(preserved)).toBe(target);
  expect(readdirSync(join(box.skills, "active"))).toEqual([]);
});

test.each(["missing active", "missing recorded link"] as const)(
  "doctor's %s hint restores the link at the recorded root", (missing) => {
    const root = join(box.base, "recorded root");
    expect(box.run("setup", "claude", "--root", root, "--skills", "yunmun", "--apply").code).toBe(0);
    const active = join(box.skills, "active", "yunmun");
    const host = join(root, "yunmun");
    const link = missing === "missing active" ? active : host;
    rmSync(link);
    const id = missing === "missing active" ? "active-missing:claude:yunmun" : "receipt:claude:yunmun";
    const next = doctor().checks.find((check) => check.id === id)?.next;
    expect(next).toBe(`askill setup claude --skills yunmun --root '${root}' --apply`);
    expect(runHint(next!).exitCode).toBe(0);
    expect(existsSync(link)).toBe(true);
    expect(existsSync(box.claudeRoot)).toBe(false);
  },
);
