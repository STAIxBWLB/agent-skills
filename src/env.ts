import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { AskillError, ensureHome, homePaths, swapSymlink } from "./home.ts";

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

/** Compare `env/current` with the hash of the bundled `envs/default/` lockfiles. Writes nothing. */
export function checkEnv(envDir: string, home: string): EnvStatus {
  const hash = envHash(envDir);
  const { envCurrent } = homePaths(home);
  let current: string | null = null;
  try {
    current = basename(readlinkSync(envCurrent));
  } catch {
    return { state: "missing", hash, current, path: envCurrent, envDir };
  }
  if (!existsSync(join(envCurrent, COMPLETE))) return { state: "broken", hash, current, path: envCurrent, envDir };
  return { state: current === hash ? "ready" : "drift", hash, current, path: envCurrent, envDir };
}

/** Builds the environment into `target`, a fresh directory holding a copy of the lockfiles. */
export type EnvBuilder = (target: string) => void;

function run(argv: string[], cwd: string, env: Record<string, string>): void {
  const r = Bun.spawnSync(argv, { cwd, env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) throw new AskillError("env_build_failed", `${argv.join(" ")} exited ${r.exitCode} in ${cwd}`);
}

/** Default builder: `uv sync --frozen` into `.venv` and `pnpm install --frozen-lockfile` for node_modules. */
export const defaultBuilder: EnvBuilder = (target) => {
  run(["uv", "sync", "--frozen", "--no-install-project"], target, { UV_PROJECT_ENVIRONMENT: join(target, ".venv") });
  run(["pnpm", "install", "--frozen-lockfile", "--ignore-workspace"], target, {});
};

export interface EnvSyncResult extends EnvStatus {
  applied: boolean;
  built: boolean;
}

/**
 * Build `env/<hash>/` when it is not complete, then flip `env/current` with an atomic symlink
 * rename. A failed build removes its directory and leaves `current` as it was.
 */
export function syncEnv(envDir: string, home: string, apply: boolean, build: EnvBuilder = defaultBuilder): EnvSyncResult {
  const status = checkEnv(envDir, home);
  if (!apply || status.state === "ready") return { ...status, applied: false, built: false };
  const { env } = homePaths(home);
  ensureHome(home);
  ensureHome(env);
  const final = join(env, status.hash);
  let built = false;
  if (!existsSync(join(final, COMPLETE))) {
    // Build in place (a venv records its absolute path), then mark it complete. A partial
    // directory from an earlier failure is rebuilt from scratch.
    rmSync(final, { recursive: true, force: true });
    mkdirSync(final, { mode: 0o700 });
    try {
      for (const name of ENV_LOCKFILES) {
        if (existsSync(join(envDir, name))) cpSync(join(envDir, name), join(final, name));
      }
      build(final);
      writeFileSync(join(final, COMPLETE), `${status.hash}\n`, { mode: 0o600 });
      built = true;
    } catch (error) {
      rmSync(final, { recursive: true, force: true });
      throw error;
    }
  }
  swapSymlink(homePaths(home).envCurrent, status.hash);
  return { ...checkEnv(envDir, home), applied: true, built };
}
