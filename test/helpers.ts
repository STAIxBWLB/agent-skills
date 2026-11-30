import { lstatSync, readdirSync, readFileSync, readlinkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const repoRoot = resolve(import.meta.dir, "..");
export const bin = join(repoRoot, "bin", "askill.ts");

/**
 * A sandbox where HOME, AGENTHUB_HOME and every host skill override point at temp directories,
 * so no test reads or writes the real hub home or host skill roots.
 */
export function sandbox() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "askill-t-")));
  const home = join(base, "home");
  const hub = join(base, "hub");
  mkdirSync(home, { recursive: true });
  const env: Record<string, string> = {
    HOME: home,
    AGENTHUB_HOME: hub,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
    QWEN_HOME: join(home, ".qwen"),
    XDG_CONFIG_HOME: join(home, ".config"),
    OPENCODE_CONFIG_DIR: join(home, ".config", "opencode"),
    GEMINI_CLI_HOME: home,
    ORCA_USER_DATA_PATH: join(base, "orca"),
    NO_COLOR: "1",
  };
  return {
    base, home, hub, env,
    skills: join(hub, "skills"),
    claudeRoot: join(home, ".claude", "skills"),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
    run(...args: string[]) {
      const p = Bun.spawnSync(["bun", bin, ...args], { env: { PATH: process.env.PATH ?? "", ...env } });
      return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
    },
  };
}

export type Sandbox = ReturnType<typeof sandbox>;

/** A minimal skill directory with valid frontmatter. */
export function writeSkill(dir: string, name: string, description = `${name} test skill`): string {
  const skillDir = join(dir, name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`);
  return skillDir;
}

/** Include names, modes and bytes without following any symlinks. */
export function treeSnapshot(path: string): unknown {
  const stat = lstatSync(path);
  const mode = stat.mode & 0o777;
  if (stat.isSymbolicLink()) return [mode, readlinkSync(path)];
  if (stat.isDirectory()) return [mode, readdirSync(path).sort().map((name) => [name, treeSnapshot(join(path, name))])];
  return [mode, readFileSync(path, "utf8")];
}
