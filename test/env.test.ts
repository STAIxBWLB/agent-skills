import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkEnv, envHash, syncEnv } from "../src/index.ts";
import { sandbox, type Sandbox } from "./helpers.ts";

let box: Sandbox;
let envDir: string;
beforeEach(() => {
  box = sandbox();
  envDir = join(box.base, "envs-default");
  mkdirSync(envDir);
  writeFileSync(join(envDir, "pyproject.toml"), "[project]\nname = \"fixture\"\n");
  writeFileSync(join(envDir, "package.json"), "{}\n");
});
afterEach(() => box.cleanup());

/** Hermetic builder: records the lockfiles it saw instead of running uv and pnpm. */
const fake = (seen: string[]) => (target: string) => {
  seen.push(...readdirSync(target).sort());
  writeFileSync(join(target, "built.txt"), "ok");
};

describe("askill env", () => {
  test("hash follows lockfile bytes", () => {
    const before = envHash(envDir);
    expect(before).toMatch(/^[a-f0-9]{16}$/);
    writeFileSync(join(envDir, "package.json"), "{\"x\":1}\n");
    expect(envHash(envDir)).not.toBe(before);
  });

  test("check is missing, sync without --apply writes nothing", () => {
    expect(checkEnv(envDir, box.skills).state).toBe("missing");
    const preview = syncEnv(envDir, box.skills, false, () => { throw new Error("must not build"); });
    expect(preview.applied).toBe(false);
    expect(existsSync(box.hub)).toBe(false);
  });

  test("sync stages env/<hash>/ then flips env/current; drift is detected and re-synced", () => {
    const seen: string[] = [];
    const first = syncEnv(envDir, box.skills, true, fake(seen));
    expect(first.state).toBe("ready");
    expect(first.built).toBe(true);
    expect(seen).toEqual(["package.json", "pyproject.toml"]);
    expect(readlinkSync(join(box.skills, "env", "current"))).toBe(first.hash);
    expect(readFileSync(join(box.skills, "env", first.hash, "built.txt"), "utf8")).toBe("ok");

    expect(syncEnv(envDir, box.skills, true, () => { throw new Error("no rebuild"); }).built).toBe(false);

    writeFileSync(join(envDir, "package.json"), "{\"changed\":true}\n");
    expect(checkEnv(envDir, box.skills).state).toBe("drift");
    const second = syncEnv(envDir, box.skills, true, fake([]));
    expect(second.hash).not.toBe(first.hash);
    expect(readlinkSync(join(box.skills, "env", "current"))).toBe(second.hash);
  });

  test("a failed build leaves env/current pointing at the previous env, never dangling", () => {
    const first = syncEnv(envDir, box.skills, true, fake([]));
    writeFileSync(join(envDir, "package.json"), "{\"v\":2}\n");
    expect(() => syncEnv(envDir, box.skills, true, () => { throw new Error("build broke"); })).toThrow("build broke");
    expect(readlinkSync(join(box.skills, "env", "current"))).toBe(first.hash);
    expect(existsSync(join(box.skills, "env", "current", "built.txt"))).toBe(true);
    expect(readdirSync(join(box.skills, "env")).sort()).toEqual([first.hash, "current"].sort());
  });

  test("an env directory without its completion marker is rebuilt", () => {
    const first = syncEnv(envDir, box.skills, true, fake([]));
    rmSync(join(box.skills, "env", first.hash, ".askill-env-complete"));
    expect(checkEnv(envDir, box.skills).state).toBe("broken");
    expect(syncEnv(envDir, box.skills, true, fake([])).built).toBe(true);
  });

  test("CLI env check reports the bundled envs/default", () => {
    const r = box.run("env", "check", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).state).toBe("missing");
    expect(box.run("env", "bogus", "--json").code).toBe(2);
  });
});
