import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "./helpers.ts";

const script = join(repoRoot, "skills/io-kakao/scripts/kakao_send.py");

function runWithConfig(config: string | Uint8Array | null, ...args: string[]) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "kakao-send-")));
  try {
    if (config !== null) writeFileSync(join(base, "workspace.config.yaml"), config);
    const run = Bun.spawnSync(["python3", "-IB", script, "--work", base, "--chat", "room", "--text", "hi", ...args], {
      cwd: base,
      env: { ...process.env, HOME: base, USERPROFILE: base },
    });
    const queued = readdirSync(base, { recursive: true }).map(String).filter(file => file.endsWith(".json"));
    return {
      exitCode: run.exitCode,
      stdout: run.stdout.toString(),
      stderr: run.stderr.toString(),
      queuedDirs: queued.map(file => dirname(file)),
    };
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
  ['" relay "', " relay "],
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

const kakao = "io:\n  providers:\n    kakao:\n";
const prefix = kakao + "      relay_root:";
const valid = prefix + " relay\n";

test("the send helper accepts one document with block lists, mappings and inline collections", () => {
  const config = `# header\tcomment

--- # settings
0.team/a-b_c:
- one
- - two
  - three
- key: plain#text
  details:
    - nested: [one, {label: 'a # b'}] # comment
    - io:
        providers:
          kakao:
            relay_root: other
${prefix} "12"
after: {tags: ["a?", ':b']}
`;
  for (const text of [config, config.replaceAll("\n", "\r\n")]) {
    const run = runWithConfig(text);
    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    expect(run.queuedDirs).toEqual([join("12", "outbox", "pending")]);
  }
});

// Truncate the last UTF-8 character inside a comment.
const invalidUtf8 = Buffer.from(valid + "# 부분").subarray(0, -1);

for (const [name, config, line] of [
  ["anchor", prefix + " &folder private", 4],
  ["alias", prefix + " *folder", 4],
  ["tag", prefix + " !!str private", 4],
  ["multiline path", valid + "        continued", 5],
  ["block text containing a key", kakao + "      note: |\n        relay_root: private", 4],
  ["quoted key", valid + "'extra': private", 5],
  ["space before colon", valid + "extra : private", 5],
  ["misaligned sibling", valid + "   extra: private", 5],
  ["tab outside a comment", valid + "extra:\tprivate", 5],
  ["second document", valid + "---\n" + valid, 5],
  ["duplicate parent", valid + "io:", 5],
  ["duplicate folder", valid + "      relay_root: private", 5],
  ["inline parent", "io: {providers: {kakao: {relay_root: private}}}", 1],
  ["collection as folder", prefix + " [private]", 4],
  ["unterminated collection", valid + "extra: [private", 5],
  ["ambiguous inline text", valid + "extra: [private?]", 5],
  ["null", prefix + " null", 4],
  ["boolean", prefix + " true", 4],
  ["number", prefix + " 12", 4],
  ["date", prefix + " 2026-12-31", 4],
  ["colon and space", prefix + " private: folder", 4],
  ["escaped text", prefix + ' "private\\nfolder"', 4],
  ["doubled quote", prefix + " 'team''s folder'", 4],
  ["control character", valid + "# private\rmore", 5],
  ["zero-width joiner in a comment", valid + "# private 👩‍💻", 5],
  ["invalid UTF-8", invalidUtf8, 5],
] as const) {
  test(`refuses ${name} without disclosing the config or queueing`, () => {
    const run = runWithConfig(config);
    expect(run.exitCode).toBe(1);
    expect(run.queuedDirs).toEqual([]);
    expect(run.stdout).toBe("");
    expect(run.stderr.trimEnd()).toBe(`unsupported_workspace_config: line ${line}. Specify --relay-root.`);
  });
}

const emptyOverride = "--relay-root is empty. Specify a folder path.";
const missingFolder = "set io.providers.kakao.relay_root or use --relay-root.";

for (const [name, config, args, message] of [
  ["missing file", null, [], "workspace.config.yaml was not found under --work. Check --work or use --relay-root."],
  ["empty override", valid, ["--relay-root", ""], emptyOverride],
  ["space-only override", valid, ["--relay-root", " "], emptyOverride],
  ["whitespace-only override with tab", valid, ["--relay-root", " \t "], emptyOverride],
  ["empty folder", prefix + " ''", [], missingFolder],
  ["single-quoted blank folder", prefix + " ' '", [], missingFolder],
  ["double-quoted blank folder", prefix + ' " "', [], missingFolder],
] as const) {
  test(`a configuration error (${name}) gives recovery instructions without queueing`, () => {
    const run = runWithConfig(config, ...args);
    expect(run.exitCode).toBe(1);
    expect(run.queuedDirs).toEqual([]);
    expect(run.stdout).toBe("");
    expect(run.stderr.trimEnd()).toBe(`relay_root_not_configured: ${message}`);
  });
}

for (const [name, work, cause] of [
  ["a file as --work", "file", "Not a directory"],
  ["a folder in place of the configuration", ".", "Is a directory"],
] as const) {
  test(`${name} names the read error without queueing or printing the path`, () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "kakao-send-")));
    try {
      writeFileSync(join(base, "file"), "");
      mkdirSync(join(base, "workspace.config.yaml"));
      const run = Bun.spawnSync(["python3", "-IB", script, "--work", join(base, work), "--chat", "room", "--text", "hi"], { cwd: base });
      expect(run.exitCode).toBe(1);
      expect(run.stdout.toString()).toBe("");
      expect(run.stderr.toString().trimEnd()).toBe(
        `Cannot read workspace.config.yaml: ${cause}. Check --work or use --relay-root.`,
      );
      expect(readdirSync(base).sort()).toEqual(["file", "workspace.config.yaml"]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
}

test("an explicit folder skips even an unreadable configuration", () => {
  const run = runWithConfig(invalidUtf8, "--relay-root", "chosen");
  expect(run.stderr).toBe("");
  expect(run.exitCode).toBe(0);
  expect(run.queuedDirs).toEqual([join("chosen", "outbox", "pending")]);
});

test("annotations stay unevaluated, so the script starts on Python 3.9", () => {
  const code = "import runpy, sys; print(repr(runpy.run_path(sys.argv[1])['resolve_relay_root'].__annotations__['override']))";
  const run = Bun.spawnSync(["python3", "-IB", "-c", code, script]);
  expect(run.stderr.toString()).toBe("");
  // The quotes show a string. An evaluated annotation prints without them.
  expect(run.stdout.toString().trim()).toBe("'str | None'");
});
