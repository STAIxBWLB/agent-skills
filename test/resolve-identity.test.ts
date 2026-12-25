import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeCatalog, addSource, resolveIdentity } from "../src/index.ts";
import { repoRoot, sandbox, writeSkill, type Sandbox } from "./helpers.ts";

const SECRET = "instruction-text-marker";
let box: Sandbox;
let other: Sandbox;
beforeEach(() => { box = sandbox(); other = sandbox(); });
afterEach(() => { box.cleanup(); other.cleanup(); });

function register(target: Sandbox, id = "mine", name = "solo"): string {
  const dir = join(target.base, id);
  writeSkill(dir, name, SECRET);
  addSource(target.skills, id, dir, "local", true);
  return join(dir, name, "SKILL.md");
}

const identify = (target: Sandbox, name = "solo") => target.run("resolve", name, "--identity", "--json");

/** A refusal is non-zero, prints nothing on stdout and leaks no path, environment value or skill text. */
function refused(result: ReturnType<Sandbox["run"]>, code: string, status = 1): void {
  expect(result.code).toBe(status);
  expect(result.out).toBe("");
  expect(JSON.parse(result.err).code).toBe(code);
  clean(result.err);
}

function clean(text: string): void {
  for (const secret of [box.base, other.base, repoRoot, SECRET, "/"]) expect(text).not.toContain(secret);
}

test("the default response keeps its seven keys", () => {
  register(box);
  expect(Object.keys(JSON.parse(box.run("resolve", "solo", "--json").out)))
    .toEqual(["name", "skillMd", "dir", "source", "tier", "installable", "envPath"]);
});

test("the same bytes under two homes share one identity, and one byte changes it", () => {
  const file = register(box);
  register(other, "elsewhere");
  const first = identify(box);
  expect(first.code).toBe(0);
  clean(first.out);
  expect(JSON.parse(first.out)).toEqual({
    id: "solo", tier: "local",
    digest: { algorithm: "sha256", scope: "instruction-bytes", value: createHash("sha256").update(readFileSync(file)).digest("hex") },
  });
  expect(identify(other).out).toBe(first.out);

  appendFileSync(file, "x");
  const edited = JSON.parse(identify(box).out);
  expect(edited.id).toBe("solo");
  expect(edited.digest.value).not.toBe(JSON.parse(first.out).digest.value);
});

test("a nested script does not change the identity, and human output names the scope", () => {
  const file = register(box);
  const before = identify(box).out;
  writeFileSync(join(file, "..", "run.sh"), "echo hi\n");
  expect(identify(box).out).toBe(before);
  const human = box.run("resolve", "solo", "--identity").out;
  expect(human).toContain("SKILL.md bytes only");
  clean(human);
});

test("a symlinked skill folder has the identity of its target", () => {
  register(box);
  const real = writeSkill(join(other.base, "real"), "solo", SECRET);
  const linked = join(other.base, "linked");
  mkdirSync(linked);
  symlinkSync(real, join(linked, "solo"));
  addSource(other.skills, "linked", linked, "local", true);
  expect(identify(other).out).toBe(identify(box).out);
});

test("unknown names and extra arguments are refused without echoing them", () => {
  refused(identify(box, join(box.base, "nope")), "unknown_skill");
  refused(box.run("resolve", "solo", box.base, "--identity", "--json"), "usage", 2);
});

test("two owners of one name are ambiguous", () => {
  register(box, "a");
  register(box, "b");
  refused(identify(box), "ambiguous_skill");
});

test("a missing file, a broken source and a broken registry are refused", () => {
  const file = register(box);
  writeFileSync(file, `---\nname: other\ndescription: ${SECRET}\n---\n`);
  refused(identify(box), "source_error");
  writeFileSync(join(box.skills, "sources.json"), `{ "${SECRET}`);
  refused(identify(box), "catalog_error");
  register(other);
  rmSync(join(other.base, "mine", "solo", "SKILL.md"));
  refused(identify(other), "unknown_skill");
});

test("a name that is not a portable ID is refused", () => {
  register(box, "mine", "solo skill");
  refused(identify(box, "solo skill"), "unsafe_skill_id");
});

test("a file that changes or becomes unreadable after the catalog loads is refused", () => {
  const file = register(box);
  const catalog = activeCatalog(repoRoot, box.skills);
  appendFileSync(file, "x");
  expect(() => resolveIdentity(() => catalog, "solo")).toThrow(expect.objectContaining({ code: "skill_changed" }));
  rmSync(file);
  expect(() => resolveIdentity(() => catalog, "solo")).toThrow(expect.objectContaining({ code: "skill_unreadable" }));
});
