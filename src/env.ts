import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { AskillError, checkState, checkStatePath, homePaths, physical, swapSymlink, withStateWrite, writeAtomic, type Env } from "./home.ts";

/** Files in `envs/default/` whose bytes define the shared helper environment. */
export const ENV_LOCKFILES = [".python-version", "pyproject.toml", "uv.lock", "package.json", "pnpm-lock.yaml"] as const;

/** sha256 over the lockfiles (name and bytes), first 16 hex digits. */
export function envHash(envDir: string): string {
  const hash = createHash("sha256");
  for (const name of ENV_LOCKFILES) {
    const file = join(envDir, name);
    hash.update(`${name}\0`);
    hash.update(existsSync(file) ? readFileSync(file) : "<absent>");
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** Written last by a successful build; an env directory without it is incomplete. */
export const COMPLETE = ".askill-env-complete";

export type EnvState = "ready" | "missing" | "drift" | "broken";

export interface EnvStatus {
  state: EnvState;
  hash: string;
  current: string | null;
  path: string;
  envDir: string;
}

function completeEnv(env: string, hash: string): boolean {
  if (!/^[a-f0-9]{16}$/.test(hash)) return false;
  const target = join(physical(env), hash);
  try {
    return physical(target) === target && lstatSync(join(target, COMPLETE)).isFile()
      && readFileSync(join(target, COMPLETE), "utf8").trim() === hash;
  } catch {
    return false;
  }
}

/** Compare `env/current` with the hash of the bundled `envs/default/` lockfiles. Writes nothing. */
export function checkEnv(envDir: string, home: string): EnvStatus {
  const hash = envHash(envDir);
  const { env, envCurrent } = homePaths(home);
  let current: string;
  try {
    current = basename(readlinkSync(envCurrent));
  } catch (error) {
    const state = (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "broken";
    return { state, hash, current: null, path: envCurrent, envDir };
  }
  if (physical(envCurrent) !== join(physical(env), current) || !completeEnv(env, current)) return { state: "broken", hash, current, path: envCurrent, envDir };
  return { state: current === hash ? "ready" : "drift", hash, current, path: envCurrent, envDir };
}

/** Builds the environment into `target`, a fresh directory holding a copy of the lockfiles. */
export type EnvBuilder = (target: string) => void;

/**
 * Run one build step. Its stdout and stderr both go to askill's stderr, so `--json` on stdout
 * stays one document.
 */
export function runStep(argv: string[], cwd: string, env: Record<string, string> = {}): void {
  if (!Bun.which(argv[0]!, { PATH: process.env.PATH ?? "" })) {
    throw new AskillError("env_tool_missing", `${argv[0]} is not on PATH; install ${argv[0]}, then retry`, "askill env sync --apply");
  }
  const r = Bun.spawnSync(argv, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  process.stderr.write(r.stdout);
  process.stderr.write(r.stderr);
  if (r.exitCode !== 0) {
    throw new AskillError("env_build_failed", `${argv.join(" ")} exited ${r.exitCode} in ${cwd}; read its output above, fix the cause, then retry`, "askill env sync --apply");
  }
}

/** Default builder: `uv sync --frozen` into `.venv` and `pnpm install --frozen-lockfile` for node_modules. */
export const defaultBuilder = (target: string, check: () => void = () => {}): void => {
  runStep(["uv", "sync", "--frozen", "--no-install-project"], target, { UV_PROJECT_ENVIRONMENT: join(target, ".venv") });
  check();
  runStep(["pnpm", "install", "--frozen-lockfile", "--ignore-workspace"], target);
};

export interface EnvSyncResult extends EnvStatus {
  applied: boolean;
  built: boolean;
}

/**
 * Build `env/<hash>/` when it is not complete, then flip `env/current` with an atomic symlink
 * rename. A failed build removes its directory and leaves `current` as it was.
 */
export function syncEnv(envDir: string, home: string, apply: boolean, build: EnvBuilder = defaultBuilder, callerEnv: Env = process.env): EnvSyncResult {
  if (!apply) return { ...checkEnv(envDir, home), applied: false, built: false };
  const { env } = homePaths(home);
  // One lock per env home keeps the build and shared env/current flip in order across hashes.
  return withStateWrite(home, callerEnv, join(env, ".sync.lock"), () => {
    const status = checkEnv(envDir, home);
    if (status.state === "ready") return { ...status, applied: false, built: false };
    const originalEnv = physical(env);
    const final = join(originalEnv, status.hash);
    const check = () => {
      checkState(home, callerEnv);
      checkStatePath(final, callerEnv);
      if (physical(env) !== originalEnv || physical(final) !== final) {
        throw new AskillError("state_changed", `${env} or ${final} moved during the build`,
          "Restore the state directory or retry after it stops moving");
      }
    };
    let built = false;
    if (!completeEnv(env, status.hash)) {
      // Build in place (a venv records its absolute path), then mark it complete. A partial
      // directory left by a crashed build is rebuilt from scratch.
      checkState(home, callerEnv);
      rmSync(final, { recursive: true, force: true });
      mkdirSync(final, { mode: 0o700 });
      try {
        check();
        for (const name of ENV_LOCKFILES) {
          if (existsSync(join(envDir, name))) cpSync(join(envDir, name), join(final, name), { dereference: true });
        }
        check();
        if (build === defaultBuilder) defaultBuilder(final, check);
        else build(final);
        check();
        writeAtomic(join(final, COMPLETE), `${status.hash}\n`);
        built = true;
      } catch (error) {
        try {
          check();
          rmSync(final, { recursive: true, force: true });
        } catch (cleanup) {
          throw new AskillError(cleanup instanceof AskillError ? cleanup.code : "io_error",
            `${(error as Error).message}; cleanup left the staged build for ${status.hash} in the original env directory (${originalEnv} before it moved): ${(cleanup as Error).message}`,
            "Restore the state path or its permissions, inspect the incomplete build, then run askill env sync --apply");
        }
        throw error;
      }
    }
    check();
    swapSymlink(homePaths(home).envCurrent, status.hash);
    return { ...checkEnv(envDir, home), applied: true, built };
  });
}
