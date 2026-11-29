import { chmodSync, closeSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Run `work` holding an exclusive lock file (`O_EXCL`, holder pid inside). A lock left by a dead
 * process is taken over; a live holder is waited for up to `timeoutMs`, then refused as `lock_held`.
 */
export function withLock<T>(lockFile: string, work: () => T, timeoutMs = 600_000): T {
  mkdirSync(dirname(lockFile), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let fd: number | undefined;
    try {
      fd = openSync(lockFile, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (fd !== undefined) {
      try {
        writeSync(fd, `${process.pid}\n`);
        closeSync(fd);
        return work();
      } finally {
        rmSync(lockFile, { force: true });
      }
    }
    let holder = Number.NaN;
    try {
      holder = Number.parseInt(readFileSync(lockFile, "utf8"), 10);
    } catch {
      continue; // released between open and read
    }
    if (Number.isInteger(holder) && !alive(holder)) {
      // Take a dead holder's lock over without deleting a fresh one: move it aside, and if it
      // turns out to be someone else's live lock, put it back with link(2), which never clobbers.
      const aside = `${lockFile}.${randomUUID()}.stale`;
      try {
        renameSync(lockFile, aside);
      } catch {
        continue;
      }
      if (Number.parseInt(readFileSync(aside, "utf8"), 10) !== holder) {
        try {
          linkSync(aside, lockFile);
        } catch {
          // Another process already holds a newer lock; the moved one is gone either way.
        }
      }
      rmSync(aside, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      throw new AskillError("lock_held", `${lockFile} is held by process ${Number.isNaN(holder) ? "(starting)" : holder}; wait for it to finish, or remove the file if that process is gone`);
    }
    sleep(50);
  }
}

/** Quote one shell argument so a copied command keeps paths with spaces whole. */
export function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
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
