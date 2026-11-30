import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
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
 * When `path` (already physical) is `~/.maru` or inside it, the physical `~/.maru`; else undefined.
 * askill never writes there (#179): a host root that resolves into it is refused, whatever symlink led there.
 */
export function insideMaru(path: string, env: Env = process.env): string | undefined {
  const maru = physical(join(userHome(env), ".maru"));
  return path === maru || path.startsWith(`${maru}/`) ? maru : undefined;
}

/** The family home as given: `$AGENTHUB_HOME`, default `~/.agenthub`. A relative value is refused. */
export function familyHome(env: Env = process.env): string {
  const hub = env.AGENTHUB_HOME?.trim();
  if (hub && !isAbsolute(hub)) {
    throw new AskillError("relative_home", `AGENTHUB_HOME is relative ("${hub}"); unset it or supply an absolute directory`);
  }
  return resolve(hub || join(userHome(env), ".agenthub"));
}

/**
 * `$AGENTHUB_HOME/skills`, default `~/.agenthub/skills`. A relative `AGENTHUB_HOME` is refused,
 * as @staix/agent-hosts refuses a relative host override. Nothing here resolves under `~/.maru`.
 */
/**
 * `$AGENTHUB_HOME/skills`, default `~/.agenthub/skills`. A relative `AGENTHUB_HOME` is refused,
 * as @staix/agent-hosts refuses a relative host override. Nothing here resolves under `~/.maru`.
 */
export function skillsHome(env: Env = process.env): string {
  const given = join(familyHome(env), "skills");
  checkState(given, env);
  return physical(given);
}

export function checkStatePath(path: string, env: Env): void {
  const resolved = physical(path);
  if (insideMaru(resolved, env)) {
    throw new AskillError("maru_root", `${path} resolves to ${resolved}, inside ~/.maru`,
      "Point AGENTHUB_HOME or the state directory link outside ~/.maru, then retry");
  }
}

export function checkState(home: string, env: Env): void {
  const { receipts, active, env: helperEnv } = homePaths(home);
  for (const path of [home, receipts, active, helperEnv]) checkStatePath(path, env);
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
 * Run `work` holding an exclusive lock file (created with `O_EXCL`, holder pid inside).
 *
 * A live holder is waited for up to `timeoutMs`. A lock whose holder is gone is never taken over
 * automatically: any rename-or-unlink takeover races with another contender acquiring the path.
 * It is refused as `lock_held` with the holder pid, so a person removes it after checking. Release
 * unlinks the path only while it is still the file this call created (same device and inode).
 */
export function withLock<T>(lockFile: string, work: () => T, timeoutMs = 600_000): T {
  return lockPath(lockFile, work, timeoutMs);
}

function lockPath<T>(lockFile: string, work: () => T, timeoutMs: number, beforeOpen?: () => void, beforeUnlink?: () => void): T {
  mkdirSync(dirname(lockFile), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    beforeOpen?.();
    let fd: number | undefined;
    try {
      fd = openSync(lockFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (fd !== undefined) {
      const mine = fstatSync(fd);
      try {
        writeSync(fd, `${process.pid}\n`);
        return work();
      } finally {
        try {
          beforeUnlink?.();
          const named = lstatSync(lockFile);
          if (named.dev === mine.dev && named.ino === mine.ino) unlinkSync(lockFile);
        } catch {
          // Already gone; nothing of ours to release.
        } finally {
          closeSync(fd);
        }
      }
    }
    const recovery = "Once no askill run is active, inspect the lock, remove it if stale, and retry";
    const remove = `rm ${shellQuote(lockFile)}`;
    let holder = Number.NaN;
    let released = false;
    try {
      const reader = openSync(lockFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!fstatSync(reader).isFile()) throw new Error("lock path is not a regular file");
        holder = Number.parseInt(readFileSync(reader, "utf8"), 10);
      } finally {
        closeSync(reader);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new AskillError("lock_held", `Cannot read lock ${lockFile}: ${(error as Error).message}. ${recovery}`, remove);
      }
      released = true;
    }
    const stale = Number.isInteger(holder) && !alive(holder);
    if (released && Date.now() >= deadline) {
      throw new AskillError("lock_held", `Lock ${lockFile} disappeared before it could be read and the retry deadline elapsed. Retry the askill command`);
    }
    if (stale || Date.now() >= deadline) {
      const who = Number.isInteger(holder) ? `process ${holder}${stale ? ", which is no longer running" : ""}` : "a starting process";
      throw new AskillError("lock_held", `${lockFile} is held by ${who}; once no askill run is active, remove that file and retry`, `rm ${shellQuote(lockFile)}`);
    }
    sleep(50);
  }
}

/** Guard cooperating writes, including lock retries. A path can still change between a check and the next syscall. */
/** `timeoutMs` bounds the wait for a live holder; the CLI keeps the 10 minute default, the console passes a short one. */
export function withStateWrite<T>(home: string, env: Env, lock: string, work: () => T, timeoutMs = 600_000): T {
  checkState(home, env);
  ensureHome(home);
  const parent = dirname(lock);
  const realParent = physical(parent);
  const pinned = join(realParent, basename(lock));
  const check = () => {
    checkState(home, env);
    if (physical(parent) !== realParent) {
      throw new AskillError("state_changed", `${parent} moved while acquiring ${lock}`, "Restore the state directory or retry after it stops moving");
    }
  };
  check();
  return lockPath(pinned, () => {
    check();
    return work();
  }, timeoutMs, check, () => checkStatePath(realParent, env));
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
