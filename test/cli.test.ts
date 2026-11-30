import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SKILL_HOSTS } from "@staix/agent-hosts";
import { sandbox } from "./helpers.ts";

const bin = resolve(import.meta.dir, "..", "bin", "askill.ts");
const home = mkdtempSync(join(tmpdir(), "askill-cli-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

function run(...args: string[]) {
  const p = Bun.spawnSync(["bun", bin, ...args], { env: { ...process.env, AGENTHUB_HOME: home, NO_COLOR: "1" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("manifest --json", () => {
  const r = run("manifest", "--json");
  expect(r.code).toBe(0);
  const data = JSON.parse(r.out);
  expect(data.name).toBe("@staix/agent-skills");
  expect(data.commands).toEqual(["manifest", "capabilities", "list", "resolve", "source", "setup", "env", "doctor"]);
});

test("capabilities --json takes targets from SKILL_HOSTS", () => {
  const data = JSON.parse(run("capabilities", "--json").out);
  expect(data).toEqual({ schemaVersion: 2, targets: Object.keys(SKILL_HOSTS), selectedSync: true, list: true });
});

test("list --json", () => {
  const data = JSON.parse(run("list", "--json").out);
  expect(data.some((s: { name: string }) => s.name === "yunmun")).toBe(true);
});

test("resolve <name> --json", () => {
  const r = run("resolve", "yunmun", "--json");
  expect(r.code).toBe(0);
  const data = JSON.parse(r.out);
  expect(data.skillMd.endsWith(join("skills", "yunmun", "SKILL.md"))).toBe(true);
  expect(data.envPath).toBeNull();
});

test("resolve unknown fails with unknown_skill", () => {
  const r = run("resolve", "no-such-skill", "--json");
  expect(r.code).not.toBe(0);
  const err = JSON.parse(r.err);
  expect(err.code).toBe("unknown_skill");
  expect(err.message).toContain("askill list");
});

test("unknown command is a usage error", () => {
  const r = run("bogus", "--json");
  expect(r.code).not.toBe(0);
  const err = JSON.parse(r.err);
  expect(err.code).toBe("usage");
  expect(err.message).toContain("Usage: askill");
});

test("bad option is a usage error with askill usage", () => {
  const r = run("list", "--bogus", "--json");
  expect(r.code).toBe(2);
  const err = JSON.parse(r.err);
  expect(err.code).toBe("usage");
  expect(err.message).toContain("Usage: askill");
  expect(err.message).not.toContain("--'");
});

test("help lists commands and points at help <command>", () => {
  for (const args of [["help"], ["--help"], []]) {
    const r = run(...args);
    expect(r.code).toBe(0);
    for (const command of ["manifest", "list", "resolve", "source", "setup", "env", "doctor"]) expect(r.out).toContain(command);
    expect(r.out).toContain("Run 'askill help <command>' for details.");
  }
  const one = run("help", "setup");
  expect(one.code).toBe(0);
  expect(one.out).toContain("--undo");
  expect(one.out).toContain("--color");
  expect(run("help", "nope").code).toBe(2);
});

test("argument-count usage errors name the cause", () => {
  const missing = JSON.parse(run("resolve", "--json").err);
  expect(missing.message).toContain("got 0 argument(s)");
  expect(missing.message).toContain("Run 'askill help resolve'");
  const extra = JSON.parse(run("list", "x", "y", "--json").err);
  expect(extra.message).toContain("got extra: x y");
});

test("--color never and NO_COLOR emit no ESC; --color always does; bad value is usage", () => {
  expect(run("manifest", "--color", "never").out).not.toContain("\x1b");
  expect(run("manifest").out).not.toContain("\x1b");
  expect(run("manifest", "--color", "always").out).toContain("\x1b[");
  expect(run("manifest", "--color", "always", "--json").out).not.toContain("\x1b");
  expect(run("manifest", "--color", "sometimes").code).toBe(2);
});

test("inherited help topics and command names return usage errors", () => {
  const box = sandbox();
  try {
    for (const key of ["__proto__", "constructor"]) {
      const plain = box.run("help", key);
      expect(plain.code).toBe(2);
      expect(plain.err).toContain(`Unknown command "${key}"`);
      const json = box.run("help", key, "--json");
      expect(json.code).toBe(2);
      expect(JSON.parse(json.err)).toMatchObject({ code: "usage", message: expect.stringContaining(key) });
      const command = box.run(key, "--json");
      expect(command.code).toBe(2);
      expect(JSON.parse(command.err)).toMatchObject({ code: "usage" });
      const invalidOption = box.run(key, "--bogus", "--json");
      expect(invalidOption.code).toBe(2);
      expect(JSON.parse(invalidOption.err)).toMatchObject({ code: "usage" });
    }
  } finally {
    box.cleanup();
  }
});

test("setup preview prints an apply command pinned to the previewed host root", () => {
  const box = sandbox();
  try {
    const preview = box.run("setup", "claude", "--skills", "yunmun");
    const command = `askill setup claude --skills yunmun --root ${box.claudeRoot} --apply`;
    expect(preview.out).toContain(command);
    box.env.CLAUDE_CONFIG_DIR = join(box.home, "new-default");
    const result = Bun.spawnSync(["sh", "-c", 'askill() { bun "$ASKILL_BIN" "$@"; }; ' + command], {
      env: { PATH: process.env.PATH ?? "", ...box.env, ASKILL_BIN: bin },
    });
    expect(result.exitCode).toBe(0);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(true);
    expect(existsSync(join(box.env.CLAUDE_CONFIG_DIR, "skills", "yunmun"))).toBe(false);
  } finally {
    box.cleanup();
  }
});
