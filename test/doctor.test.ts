import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeCatalog, addSource, applySetup, meetsFloor, planSetup, runDoctor } from "../src/index.ts";
import { repoRoot, sandbox, writeSkill, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

const doctor = (vmem: string | null = "0.16.0") =>
  runDoctor({ root: repoRoot, home: box.skills, env: box.env, vmemVersion: () => vmem });
const ids = (report: ReturnType<typeof doctor>, level: string) =>
  report.checks.filter((check) => check.level === level).map((check) => check.id);

describe("askill doctor", () => {
  test("a fresh home has no failures and writes nothing", () => {
    const report = doctor();
    expect(report.counts.fail).toBe(0);
    expect(ids(report, "warn")).toEqual(["env"]);
    expect(existsSync(box.hub)).toBe(false);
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
    expect(doctor().checks.find((c) => c.id === "active:solo")?.next).toBe("askill setup all --skills solo --undo");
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
