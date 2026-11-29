import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
});
