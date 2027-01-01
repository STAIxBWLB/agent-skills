import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "./helpers.ts";

const script = join(repoRoot, "skills/io-kakao/scripts/kakao_send.py");

// Relative roots keep the temporary path, which may itself contain " #", out of the YAML.
for (const [value, folder] of [
  ['"Project #1/relay"', "Project #1/relay"],
  ["'Project #1/relay'", "Project #1/relay"],
  ['"Project #1/relay" # the "old" one', "Project #1/relay"],
  ['"relay" # note', "relay"],
  ["relay # note", "relay"],
  ["relay#1", "relay#1"],
  ["relay", "relay"],
]) {
  test(`relay_root: ${value} queues in ${folder}`, () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "kakao-send-")));
    try {
      writeFileSync(join(base, "workspace.config.yaml"),
        `io:\n  providers:\n    kakao:\n      relay_root: ${value}\n`);
      const run = Bun.spawnSync(["python3", "-IB", script, "--work", base, "--chat", "room", "--text", "hi"], { cwd: base });
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      const queued = readdirSync(base, { recursive: true }).map(String).filter(file => file.endsWith(".json"));
      expect(queued.map(file => dirname(file))).toEqual([join(folder, "outbox", "pending")]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
}
