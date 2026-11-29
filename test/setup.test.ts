import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeCatalog, addSource, applySetup, planSetup, undoSetup } from "../src/index.ts";
import { repoRoot, sandbox, writeSkill, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

const plan = (skills?: string[], target = "claude") =>
  planSetup({ target, catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills });

describe("askill setup", () => {
  test("preview writes nothing", () => {
    const preview = plan(["yunmun", "gaejosik"]);
    expect(preview.rows.map((row) => [row.name, row.change])).toEqual([["yunmun", "add"], ["gaejosik", "add"]]);
    expect(preview.rows[0]!.root).toBe(box.claudeRoot);
    expect(existsSync(box.hub)).toBe(false);
    expect(existsSync(box.claudeRoot)).toBe(false);
  });

  test("apply links owned skills and updates active/, undo removes only owned links", () => {
    const result = applySetup(plan(["yunmun"]), box.skills);
    expect(result.rows.map((row) => row.change)).toEqual(["add"]);
    const link = join(box.claudeRoot, "yunmun");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(join(link, "SKILL.md"))).toBe(true);
    expect(readlinkSync(join(box.skills, "active", "yunmun"))).toBe(join(repoRoot, "skills", "yunmun"));
    expect(readdirSync(join(box.skills, "receipts")).length).toBe(1);

    expect(plan(["yunmun"]).rows[0]!.change).toBe("unchanged");

    const undo = undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(undo.rows.map((row) => [row.name, row.change])).toEqual([["yunmun", "removed"]]);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(box.skills, "active", "yunmun"))).toBe(false);
  });

  test("tool markers, foreign links and unmanaged entries are preserved", () => {
    mkdirSync(join(box.claudeRoot, "yunmun"), { recursive: true });
    writeFileSync(join(box.claudeRoot, "yunmun", ".vmem-skill.json"), "{}");
    mkdirSync(join(box.claudeRoot, "gaejosik"), { recursive: true });
    writeFileSync(join(box.claudeRoot, "gaejosik", ".ahub-skill.json"), "{}");
    mkdirSync(join(box.claudeRoot, "hwp"), { recursive: true });
    symlinkSync("/nonexistent/elsewhere", join(box.claudeRoot, "canva-deck"));

    const preview = plan(["yunmun", "gaejosik", "canva-deck", "md2docx"]);
    const byName = Object.fromEntries(preview.rows.map((row) => [row.name, row]));
    expect(byName.yunmun!.code).toBe("skill-tool-marker");
    expect(byName.gaejosik!.code).toBe("skill-tool-marker");
    expect(byName["canva-deck"]!.code).toBe("foreign-skill-link");
    expect(byName.md2docx!.change).toBe("add");

    applySetup(preview, box.skills);
    undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(existsSync(join(box.claudeRoot, "yunmun", ".vmem-skill.json"))).toBe(true);
    expect(existsSync(join(box.claudeRoot, "gaejosik", ".ahub-skill.json"))).toBe(true);
    expect(existsSync(join(box.claudeRoot, "hwp"))).toBe(true);
    expect(readlinkSync(join(box.claudeRoot, "canva-deck"))).toBe("/nonexistent/elsewhere");
    expect(existsSync(join(box.claudeRoot, "md2docx"))).toBe(false);
  });

  test("undo leaves a link the user replaced", () => {
    applySetup(plan(["yunmun"]), box.skills);
    const link = join(box.claudeRoot, "yunmun");
    Bun.spawnSync(["rm", link]);
    symlinkSync("/tmp", link);
    const undo = undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(undo.rows[0]!.change).toBe("refused");
    expect(readlinkSync(link)).toBe("/tmp");
  });

  test("duplicate names are refused for setup until resolved", () => {
    const dup = join(box.base, "dup"); writeSkill(dup, "yunmun");
    addSource(box.skills, "dup", dup, "local", true);
    const row = plan(["yunmun"]).rows[0]!;
    expect(row.change).toBe("refused");
    expect(row.code).toBe("duplicate_source");
  });

  test("unsupported hosts and the console target are refused", () => {
    for (const host of ["kimi", "jcode", "agy"]) {
      const r = box.run("setup", host, "--json");
      expect(r.code).toBe(1);
      expect(JSON.parse(r.err).code).toBe("unsupported_host");
    }
    expect(JSON.parse(box.run("setup", "console", "--json").err).code).toBe("not_available");
    expect(box.run("setup", "nope", "--json").code).toBe(2);
  });

  test("CLI: all hosts preview, --root, --apply then --undo", () => {
    const preview = JSON.parse(box.run("setup", "all", "--skills", "yunmun", "--json").out);
    expect(new Set(preview.rows.map((row: { host: string }) => row.host))).toEqual(new Set(["claude", "codex", "pi", "qwen", "opencode", "gemini"]));
    expect(existsSync(box.hub)).toBe(false);

    const custom = join(box.base, "custom-root");
    mkdirSync(custom);
    const applied = box.run("setup", "codex", "--skills", "yunmun", "--root", custom, "--apply", "--json");
    expect(applied.code).toBe(0);
    expect(lstatSync(join(custom, "yunmun")).isSymbolicLink()).toBe(true);
    expect(box.run("setup", "codex", "--undo", "--json").code).toBe(0);
    expect(existsSync(join(custom, "yunmun"))).toBe(false);
    expect(box.run("setup", "codex", "--apply", "--undo").code).toBe(2);
  });
});
