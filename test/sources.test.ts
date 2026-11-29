import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeCatalog, addSource, loadSources, removeSource, resolveSkill, skillsHome, sourceDirty } from "../src/index.ts";
import { repoRoot, sandbox, writeSkill, type Sandbox } from "./helpers.ts";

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
    expect(() => addSource(box.skills, "p", plain, "core-override", false)).toThrow("manifest.json");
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
});
