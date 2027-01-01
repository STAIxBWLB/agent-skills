import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "./helpers.ts";

const script = join(repoRoot, "skills/io-kakao/scripts/kakao_send.py");

function runWithConfig(config: string) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "kakao-send-")));
  try {
    writeFileSync(join(base, "workspace.config.yaml"), config);
    const run = Bun.spawnSync(["python3", "-IB", script, "--work", base, "--chat", "room", "--text", "hi"], {
      cwd: base,
      env: { ...process.env, HOME: base, USERPROFILE: base },
    });
    const queued = readdirSync(base, { recursive: true }).map(String).filter(file => file.endsWith(".json"));
    return { exitCode: run.exitCode, stderr: run.stderr.toString(), queuedDirs: queued.map(file => dirname(file)) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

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
    const run = runWithConfig(`io:\n  providers:\n    kakao:\n      relay_root: ${value}\n`);
    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.queuedDirs).toEqual([join(folder, "outbox", "pending")]);
  });
}

test("a comment-only relay_root is unconfigured and queues nothing", () => {
  const run = runWithConfig("io:\n  providers:\n    kakao:\n      relay_root: # configure later\n");
  expect(run.exitCode).toBe(1);
  expect(run.stderr).toContain("relay_root_not_configured");
  expect(run.queuedDirs).toEqual([]);
});

test("comments on the io, providers and kakao sections preserve relay_root", () => {
  const run = runWithConfig(`io: # config
  providers: # channels
    kakao: # relay settings
      relay_root: relay
`);
  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.queuedDirs).toEqual([join("relay", "outbox", "pending")]);
});

test("annotations stay unevaluated, so the script starts on Python 3.9", () => {
  const code = "import runpy, sys; print(repr(runpy.run_path(sys.argv[1])['resolve_relay_root'].__annotations__['override']))";
  const run = Bun.spawnSync(["python3", "-IB", "-c", code, script]);
  expect(run.stderr.toString()).toBe("");
  // The quotes show a string. An evaluated annotation prints without them.
  expect(run.stdout.toString().trim()).toBe("'str | None'");
});
