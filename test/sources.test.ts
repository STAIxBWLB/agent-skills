import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeCatalog, addSource, loadSources, removeSource, resolveSkill, skillsHome, sourceDirty } from "../src/index.ts";
import { bin, repoRoot, sandbox, treeSnapshot, writeSkill, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

/** A minimal agent-skills checkout: manifest.json plus one skill. */
function checkout(dir: string, name: string): string {
  writeSkill(join(dir, "skills"), name);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ skills: [{ name, path: `skills/${name}`, tags: [] }] }));
  return dir;
}

describe("skillsHome", () => {
  test("is $AGENTHUB_HOME/skills and refuses a relative AGENTHUB_HOME", () => {
    expect(skillsHome(box.env)).toBe(box.skills);
    expect(() => skillsHome({ ...box.env, AGENTHUB_HOME: "rel/hub" })).toThrow("relative");
    const r = box.run("list", "--json");
    expect(r.code).toBe(0);
    const bad = Bun.spawnSync(["bun", join(repoRoot, "bin", "askill.ts"), "list", "--json"], { env: { ...process.env, ...box.env, AGENTHUB_HOME: "rel" } });
    expect(JSON.parse(bad.stderr.toString()).code).toBe("relative_home");
  });
});

describe("askill source", () => {
  test("add previews without writing, --apply writes sources.json with mode 0700 home", () => {
    const local = join(box.base, "mine");
    writeSkill(local, "alpha");
    const preview = addSource(box.skills, "mine", local, "local", false);
    expect(preview.applied).toBe(false);
    expect(preview.skills).toEqual(["alpha"]);
    expect(existsSync(box.skills)).toBe(false);

    addSource(box.skills, "mine", local, "local", true);
    expect(statSync(box.skills).mode & 0o777).toBe(0o700);
    expect(loadSources(box.skills)).toEqual([{ id: "mine", path: local, tier: "local" }]);
    expect(activeCatalog(repoRoot, box.skills).skills.some((s) => s.name === "alpha" && s.source === "mine")).toBe(true);
  });

  test("remove keeps unknown fields of other entries and the file's extra keys", () => {
    const a = join(box.base, "a"); writeSkill(a, "one");
    const b = join(box.base, "b"); writeSkill(b, "two");
    addSource(box.skills, "a", a, "local", true);
    addSource(box.skills, "b", b, "private", true);
    const file = join(box.skills, "sources.json");
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.note = "keep";
    data.sources[1].extra = 1;
    writeFileSync(file, JSON.stringify(data));
    removeSource(box.skills, "a", true);
    const after = JSON.parse(readFileSync(file, "utf8"));
    expect(after.note).toBe("keep");
    expect(after.sources).toEqual([{ id: "b", path: b, tier: "private", extra: 1 }]);
    expect(existsSync(a)).toBe(true);
  });

  test("duplicate names across sources are blocked as duplicate_source", () => {
    const a = join(box.base, "a"); writeSkill(a, "yunmun");
    addSource(box.skills, "a", a, "local", true);
    const catalog = activeCatalog(repoRoot, box.skills);
    const copies = catalog.skills.filter((s) => s.name === "yunmun");
    expect(copies.length).toBe(2);
    expect(copies.every((s) => !s.installable && s.reason?.startsWith("duplicate_source"))).toBe(true);
    expect(catalog.duplicates.get("yunmun")).toEqual(["core", "a"]);
  });

  test("a core-override checkout replaces core and live edits show in resolve (AC3)", () => {
    const dir = checkout(join(box.base, "agent-skills"), "beta");
    addSource(box.skills, "dev", dir, "core-override", true);
    const catalog = activeCatalog(repoRoot, box.skills);
    expect(catalog.skills.map((s) => s.name)).toEqual(["beta"]);
    const hit = resolveSkill(catalog, "beta", box.skills)!;
    expect(hit.skillMd).toBe(join(dir, "skills", "beta", "SKILL.md"));
    writeFileSync(hit.skillMd, "---\nname: beta\ndescription: edited live\n---\n");
    expect(activeCatalog(repoRoot, box.skills).skills[0]!.description).toBe("edited live");
    const r = box.run("resolve", "beta", "--json");
    expect(JSON.parse(r.out).source).toBe("dev");
  });

  test("a second core-override and a core-override without manifest.json are refused", () => {
    const dir = checkout(join(box.base, "x"), "beta");
    addSource(box.skills, "dev", dir, "core-override", true);
    expect(() => addSource(box.skills, "dev2", dir, "core-override", true)).toThrow("already overrides core");
    removeSource(box.skills, "dev", true);
    const plain = join(box.base, "plain"); writeSkill(plain, "z");
    let refusal: { message: string; next?: string } | undefined;
    try { addSource(box.skills, "p", plain, "core-override", false); } catch (error) { refusal = error as typeof refusal; }
    expect(refusal!.message).toContain("use --tier local for a skill folder");
    expect(refusal!.next).toBe(`askill source add p ${plain} --tier local --apply`);
  });

  test("dirty reports uncommitted git changes (AC3)", () => {
    const dir = join(box.base, "repo");
    cpSync(join(repoRoot, "skills", "yunmun"), join(dir, "yunmun"), { recursive: true });
    for (const argv of [["init", "-q"], ["add", "."], ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "init"]]) {
      expect(Bun.spawnSync(["git", "-C", dir, ...argv]).exitCode).toBe(0);
    }
    addSource(box.skills, "repo", dir, "private", true);
    expect(sourceDirty(box.skills)).toEqual([{ id: "repo", path: dir, git: true, dirty: false, changes: [] }]);
    writeFileSync(join(dir, "yunmun", "SKILL.md"), readFileSync(join(dir, "yunmun", "SKILL.md"), "utf8") + "\nedit\n");
    const r = box.run("source", "dirty", "--json");
    expect(r.code).toBe(0);
    const [report] = JSON.parse(r.out);
    expect(report.dirty).toBe(true);
    expect(report.changes[0]).toContain("yunmun/SKILL.md");
  });

  test("CLI source add without --apply writes nothing; bad tier is a usage error", () => {
    const local = join(box.base, "mine"); writeSkill(local, "alpha");
    expect(box.run("source", "add", "mine", local, "--json").code).toBe(0);
    expect(existsSync(join(box.skills, "sources.json"))).toBe(false);
    expect(box.run("source", "add", "mine", local, "--apply", "--json").code).toBe(0);
    expect(JSON.parse(box.run("source", "list", "--json").out)[0].id).toBe("mine");
    const bad = box.run("source", "add", "x", local, "--tier", "bogus", "--json");
    expect(bad.code).toBe(2);
  });

  test("the approved legacy command registers one skill folder (SKILL.md at the root)", () => {
    const legacy = join(box.home, ".maru", "skills");
    const custom = writeSkill(legacy, "my-custom");
    const before = readFileSync(join(custom, "SKILL.md"), "utf8");
    const r = box.run("source", "add", "maru-custom", custom, "--tier", "local", "--apply", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).skills).toEqual(["my-custom"]);
    const hit = JSON.parse(box.run("resolve", "my-custom", "--json").out);
    expect(hit.source).toBe("maru-custom");
    expect(hit.skillMd).toBe(join(custom, "SKILL.md"));
    expect(readFileSync(join(custom, "SKILL.md"), "utf8")).toBe(before);
  });

  test("a folder with no skills is refused as empty_source", () => {
    const empty = join(box.base, "empty");
    mkdirSync(empty);
    expect(() => addSource(box.skills, "e", empty, "local", false)).toThrow("has no skills");
  });

  test("concurrent add calls keep every registration", async () => {
    const count = 8;
    const dirs = Array.from({ length: count }, (_, i) => writeSkill(join(box.base, `src${i}`), `skill${i}`));
    const procs = dirs.map((dir, i) => Bun.spawn(["bun", bin, "source", "add", `s${i}`, dir, "--apply", "--json"], { env: { PATH: process.env.PATH ?? "", ...box.env }, stdout: "pipe", stderr: "pipe" }));
    const codes = await Promise.all(procs.map((p) => p.exited));
    expect(codes).toEqual(Array(count).fill(0));
    expect(loadSources(box.skills).map((s) => s.id).sort()).toEqual(dirs.map((_, i) => `s${i}`).sort());
  });

  test("a duplicate inside one source names no removable placeholder", () => {
    const dir = join(box.base, "bundle");
    writeSkill(join(dir, "skills"), "twice");
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ skills: [{ name: "twice", path: "skills/twice" }, { name: "twice", path: "skills/twice" }] }));
    addSource(box.skills, "b", dir, "private", true);
    const copy = activeCatalog(repoRoot, box.skills).skills.find((s) => s.name === "twice")!;
    expect(copy.reason).toContain("more than once");
    expect(copy.next).toBeUndefined();
    const core = join(box.base, "c"); writeSkill(core, "yunmun");
    addSource(box.skills, "c", core, "local", true);
    expect(activeCatalog(repoRoot, box.skills).skills.find((s) => s.name === "yunmun")!.next).toBe("askill source remove c --apply");
  });

  test("preview next step quotes a path with spaces", () => {
    const spaced = writeSkill(join(box.base, "with space"), "spaced");
    const r = box.run("source", "add", "sp", spaced);
    expect(r.out).toContain(`'${spaced}'`);
  });

  test("a core-override that fails to load gives source_error, not unknown_skill; list exits 1 with the bare array", () => {
    const dir = join(box.base, "broken-checkout");
    mkdirSync(dir);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ skills: [{ name: "beta", path: "skills/beta" }] }));
    writeSkill(join(dir, "skills"), "beta");
    addSource(box.skills, "dev", dir, "core-override", true);
    writeFileSync(join(dir, "manifest.json"), "{ broken");

    const resolved = box.run("resolve", "yunmun", "--json");
    expect(resolved.code).toBe(1);
    const err = JSON.parse(resolved.err);
    expect(err.code).toBe("source_error");
    expect(err.message).toContain('source "dev"');
    expect(err.next).toBe("askill doctor");

    const setup = box.run("setup", "claude", "--skills", "yunmun", "--json");
    expect(JSON.parse(setup.err).code).toBe("source_error");

    const list = box.run("list", "--json");
    expect(list.code).toBe(1);
    expect(Array.isArray(JSON.parse(list.out))).toBe(true);
    expect(JSON.parse(list.err.trim().split("\n")[0]!).code).toBe("source_error");
  });
});

test("skills home rejects state directories that resolve into Maru", () => {
  const maru = join(box.home, ".maru", "skills");
  mkdirSync(maru, { recursive: true });
  for (const name of ["skills", "receipts", "active", "env"]) {
    const hub = join(box.base, name);
    const home = join(hub, "skills");
    const given = name === "skills" ? home : join(home, name);
    mkdirSync(name === "skills" ? hub : home, { recursive: true });
    symlinkSync(maru, given);
    try {
      skillsHome({ ...box.env, AGENTHUB_HOME: hub });
      throw new Error("expected maru_root");
    } catch (error) {
      expect(error).toMatchObject({ code: "maru_root" });
      expect((error as Error).message).toContain(given);
      expect((error as Error).message).toContain(maru);
      expect(error).toMatchObject({ next: expect.stringContaining("Point AGENTHUB_HOME") });
    }
  }
});

test("a dangling sibling does not hide a registered skill", () => {
  const dir = join(box.base, "source");
  writeSkill(dir, "my-skill");
  addSource(box.skills, "local", dir, "local", true);
  symlinkSync(join(dir, "missing"), join(dir, "unused"));
  const result = box.run("resolve", "my-skill", "--json");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).source).toBe("local");
});

test.each(["add", "remove"] as const)("source %s refuses a home relinked into Maru", (action) => {
  const source = join(box.base, "source");
  writeSkill(source, "solo");
  addSource(box.skills, "old", source, "local", true, box.env);
  const maru = join(box.home, ".maru", "skills");
  mkdirSync(join(box.home, ".maru"), { mode: 0o755 });
  renameSync(box.skills, maru);
  symlinkSync(maru, box.skills);
  const before = treeSnapshot(maru);
  const run = () => action === "add"
    ? addSource(box.skills, "new", source, "local", true, box.env)
    : removeSource(box.skills, "old", true, box.env);
  expect(run).toThrow(expect.objectContaining({ code: "maru_root", next: expect.any(String) }));
  expect(treeSnapshot(maru)).toEqual(before);
});

test("source dirty distinguishes unreadable Git status from non-repositories and clean checkouts", () => {
  box.env.GIT_CEILING_DIRECTORIES = box.base;
  const git = (path: string, ...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", path, ...args], { env: { PATH: process.env.PATH ?? "", ...box.env } });
    expect(result.exitCode).toBe(0);
  };
  for (const id of ["plain", "clean", "dirty", "bad-index", "bad-config"]) {
    const dir = join(box.base, id);
    writeSkill(dir, id);
    expect(box.run("source", "add", id, dir, "--apply").code).toBe(0);
    if (id === "plain") continue;
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "-c", "core.hooksPath=/dev/null", "commit", "--no-gpg-sign", "-qm", "fixture");
    if (id === "dirty") writeFileSync(join(dir, "edit.txt"), "uncommitted");
  }
  expect(box.run("source", "dirty").code).toBe(0);
  writeFileSync(join(box.base, "bad-index", ".git", "index"), "bad");
  writeFileSync(join(box.base, "bad-config", ".git", "config"), "[invalid");
  const plain = box.run("source", "dirty");
  expect(plain.code).toBe(1);
  expect(plain.out).toContain("plain: not a git checkout");
  expect(plain.out).toContain("clean: clean");
  expect(plain.out).toContain("dirty: 1 uncommitted change(s)");
  expect(plain.out).toContain("bad-index: git status");
  expect(plain.out).toContain("bad-config: git rev-parse");
  expect(plain.out).toContain("run askill source dirty");

  const json = box.run("source", "dirty", "--json");
  expect(json.code).toBe(1);
  const reports = new Map((JSON.parse(json.out) as ReturnType<typeof sourceDirty>).map((report) => [report.id, report]));
  expect(reports.get("plain")).toMatchObject({ git: false, dirty: false, changes: [] });
  expect(reports.get("clean")).toMatchObject({ git: true, dirty: false, changes: [] });
  expect(reports.get("dirty")).toMatchObject({ git: true, dirty: true, changes: ["?? edit.txt"] });
  const checked = JSON.parse(box.run("doctor", "--json").out);
  for (const [id, match] of [["bad-index", /git status .*index file/i], ["bad-config", /git rev-parse .*config/i]] as const) {
    const report = reports.get(id)!;
    const error = report.error!;
    expect(error).toMatch(match);
    expect(report).toMatchObject({ git: true, dirty: false, changes: [] });
    const warning = checked.checks.find((check: { id: string }) => check.id === `dirty:${id}`);
    expect(warning).toMatchObject({ level: "warn", next: "askill source dirty --json" });
    expect(warning.message).toContain(error);
    expect(warning.message).toContain(join(box.base, id));
  }
});
