import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadCatalog, resolveSkill } from "../src/index.ts";

const root = resolve(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));

describe("loadCatalog", () => {
  test("discovers every manifest.json skill in order", () => {
    const { skills } = loadCatalog(root);
    expect(skills.map((s) => s.name)).toEqual(manifest.skills.map((s: { name: string }) => s.name));
    for (const skill of skills) {
      expect(skill.description.length).toBeGreaterThan(0);
      expect(skill.skillMd.endsWith(join(skill.name, "SKILL.md"))).toBe(true);
      expect(skill.installable).toBe(true);
    }
  });
});

describe("resolveSkill", () => {
  test("returns null for an unknown name", () => {
    expect(resolveSkill(loadCatalog(root), "no-such-skill")).toBeNull();
  });

  test("reports envPath only when env/current exists", () => {
    const home = mkdtempSync(join(tmpdir(), "askill-"));
    const prev = process.env.AGENTHUB_HOME;
    process.env.AGENTHUB_HOME = home;
    try {
      const catalog = loadCatalog(root);
      expect(resolveSkill(catalog, "yunmun")?.envPath).toBeNull();
      mkdirSync(join(home, "skills", "env", "current"), { recursive: true });
      const hit = resolveSkill(catalog, "yunmun");
      expect(hit?.envPath).toBe(join(home, "skills", "env", "current"));
      expect(hit?.source).toBe("core");
    } finally {
      if (prev === undefined) delete process.env.AGENTHUB_HOME;
      else process.env.AGENTHUB_HOME = prev;
    }
  });
});
