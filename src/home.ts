import { chmodSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export type Env = Readonly<Record<string, string | undefined>>;

/** A refusal or failure with a stable code and, when known, the next command to run. */
export class AskillError extends Error {
  constructor(readonly code: string, message: string, readonly next?: string) {
    super(message);
    this.name = "AskillError";
  }
}

/** Resolve the longest existing prefix physically so paths match what @staix/agent-hosts accepts. */
export function physical(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(physical(parent), basename(absolute));
  }
}

/** The user's home directory for host skill roots: `HOME` when set, else the OS value. */
export function userHome(env: Env = process.env): string {
  const home = env.HOME?.trim();
  return physical(home && isAbsolute(home) ? home : homedir());
}

/**
 * `$AGENTHUB_HOME/skills`, default `~/.agenthub/skills`. A relative `AGENTHUB_HOME` is refused,
 * as @staix/agent-hosts refuses a relative host override. Nothing here resolves under `~/.maru`.
 */
export function skillsHome(env: Env = process.env): string {
  const hub = env.AGENTHUB_HOME?.trim();
  if (hub && !isAbsolute(hub)) {
    throw new AskillError("relative_home", `AGENTHUB_HOME is relative ("${hub}"); unset it or supply an absolute directory`);
  }
  return physical(join(hub || join(userHome(env), ".agenthub"), "skills"));
}

/** Create the skills home with mode 0700. */
export function ensureHome(home: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  return home;
}

export const homePaths = (home: string) => ({
  sources: join(home, "sources.json"),
  receipts: join(home, "receipts"),
  active: join(home, "active"),
  env: join(home, "env"),
  envCurrent: join(home, "env", "current"),
});

/** Write a file through a same-directory temp file and rename. */
export function writeAtomic(file: string, text: string): void {
  const temp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
  writeFileSync(temp, text, { mode: 0o600 });
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Point `link` at `target` atomically: a temp symlink renamed over the old one. */
export function swapSymlink(link: string, target: string): void {
  mkdirSync(dirname(link), { recursive: true, mode: 0o700 });
  const temp = join(dirname(link), `.${basename(link)}.${randomUUID()}.tmp`);
  symlinkSync(target, temp);
  try {
    renameSync(temp, link);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
