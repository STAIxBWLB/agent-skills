import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot, sandbox, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

function run(command: string, ...args: string[]) {
  return execFileSync(command, args, {
    cwd: box.base,
    // Inherited Python settings could suppress or redirect the cache under test.
    env: { ...box.env, PATH: process.env.PATH, SKILL_PYTHON: Bun.which("python3") ?? "" },
    encoding: "utf8",
  });
}

for (const script of ["new_business_unit.py", "new_year_cycle.py", "graduate_unit.py"]) {
  test(`${script} --help leaves no bytecode beside lifecycle_common`, () => {
    const scripts = join(repoRoot, "skills/business-unit-lifecycle/scripts");
    for (const file of [script, "lifecycle_common.py"]) {
      copyFileSync(join(scripts, file), join(box.base, file));
    }
    expect(run("python3", script, "--help")).toContain("--help");
    expect(existsSync(join(box.base, "__pycache__"))).toBe(false);
  });
}

for (const skill of ["share-outbox", "io-telegram"]) {
  test(`${skill} run.sh imports a sibling without writing bytecode`, () => {
    writeFileSync(join(box.base, "sibling.py"), 'value = "imported"\n');
    writeFileSync(join(box.base, "probe.py"), "import sibling\nprint(sibling.value)\n");
    const wrapper = join(repoRoot, "skills", skill, "scripts/run.sh");
    expect(run("bash", wrapper, "probe.py").trim()).toBe("imported");
    expect(existsSync(join(box.base, "__pycache__"))).toBe(false);
  });
}
