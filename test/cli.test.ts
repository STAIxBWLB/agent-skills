import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SKILL_HOSTS } from "@staix/agent-hosts";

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
  expect(data.commands).toEqual(["manifest", "capabilities", "list", "resolve"]);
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
