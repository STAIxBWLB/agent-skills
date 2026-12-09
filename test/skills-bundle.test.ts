import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "./helpers.ts";

test("bundle lint warns on both secrets paths without flagging command text", () => {
  const root = mkdtempSync(join(tmpdir(), "skills-bundle-test-"));
  try {
    mkdirSync(join(root, "skills", "probe"), { recursive: true });
    writeFileSync(join(root, "manifest.json"), JSON.stringify({
      version: 1,
      repoSlug: "fixtures/secrets-lint",
      skillsSubdir: "skills",
      skills: [{ name: "probe", path: "skills/probe" }],
    }));
    writeFileSync(join(root, "skills", "probe", "SKILL.md"), [
      "---",
      "name: probe",
      "description: Lint fixture",
      "---",
      "",
      "Path: .agenthub/suite/secrets",
      "Legacy path: .maru/secrets",
      "Command: asuite secrets get <id>",
      "",
    ].join("\n"));
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    execFileSync("git", ["add", "manifest.json", "skills/probe/SKILL.md"], { cwd: root });

    const result = Bun.spawnSync(["node", join(repoRoot, "scripts", "skills-bundle.mjs"), "verify", "--root", root], {
      cwd: repoRoot,
    });
    const warnings = result.stderr.toString();
    expect(result.exitCode).toBe(0);
    expect(warnings).toContain("skills/probe/SKILL.md:6: secrets directory");
    expect(warnings).toContain("skills/probe/SKILL.md:7: secrets directory");
    expect(warnings).not.toContain("skills/probe/SKILL.md:8: secrets directory");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
