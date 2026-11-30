import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AskillError, insideMaru, physical, withLock, writeAtomic, type Env } from "./home.ts";

/** Package root of this install: the directory holding package.json and src/. */
export const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));

export interface ConsoleOptions {
  /** The family home as given, `$AGENTHUB_HOME` (default `~/.agenthub`); see `familyHome`. */
  family: string;
  /** Environment for the `~/.maru` check; the process environment by default. */
  env?: Env;
  /** An installed package root: registers `askill@<version>.json` for that copy instead of `askill.json`. */
  root?: string;
}

export interface ConsoleRegistration { api: 1; tool: "askill"; module: string; sha256: string }

export interface ConsolePlan {
  mode: "preview";
  options: ConsoleOptions;
  file: string;
  module: string;
  change: "add" | "replace" | "unchanged";
  next: ConsoleRegistration;
}

export interface ConsoleResult {
  file: string;
  module: string;
  change: "add" | "replace" | "unchanged" | "removed" | "none";
  reason?: string;
}

/**
 * `$AGENTHUB_HOME/console/plugins`, as acon reads it. Refused as maru_root, before anything is
 * created, when it or any existing parent resolves inside `~/.maru`.
 */
function pluginDir(options: ConsoleOptions): string {
  const dir = join(options.family, "console", "plugins");
  const env = options.env ?? process.env;
  for (const path of [options.family, join(options.family, "console"), dir]) {
    const resolved = physical(path);
    if (insideMaru(resolved, env)) {
      throw new AskillError("maru_root", `${path} resolves to ${resolved}, inside ~/.maru; askill never writes there. Point AGENTHUB_HOME or the console directory link outside ~/.maru`);
    }
  }
  return dir;
}

function target(options: ConsoleOptions): { file: string; module: string } {
  const root = options.root === undefined ? PACKAGE_ROOT : options.root;
  if (!isAbsolute(root)) throw new AskillError("usage", `--root "${root}" is relative; supply the absolute path of an installed @staix/agent-skills`);
  const base = physical(root);
  let pkg: { name?: unknown; version?: unknown };
  try {
    pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
  } catch {
    throw new AskillError("invalid_root", `${base} has no readable package.json; point --root at an installed @staix/agent-skills`);
  }
  if (pkg.name !== "@staix/agent-skills" || typeof pkg.version !== "string") {
    throw new AskillError("invalid_root", `${base} is not an @staix/agent-skills package; point --root at an installed copy`);
  }
  const module = join(base, "src", "ui", "plugin.ts");
  if (!existsSync(module)) throw new AskillError("invalid_root", `${module} is missing; reinstall @staix/agent-skills at ${base}`);
  const name = options.root === undefined ? "askill.json" : `askill@${pkg.version}.json`;
  return { file: join(pluginDir(options), name), module };
}

/** acon refuses a plugin directory or manifest that is a link, another entry kind or another user's. */
function checkEntries(file: string): void {
  for (const [path, kind] of [[dirname(file), "directory"], [file, "file"]] as const) {
    let info;
    try {
      info = lstatSync(path);
    } catch {
      continue;
    }
    if (kind === "directory" ? !info.isDirectory() : !info.isFile()) {
      throw new AskillError("console_unsafe", `${path} must be a real ${kind}, not a link or another entry; move it aside and retry`);
    }
    if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
      throw new AskillError("console_unsafe", `${path} is owned by another user, so acon would refuse it; chown it to the current user or move it aside, then rerun askill setup console --apply`);
    }
  }
}

function readRegistration(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

const same = (a: Record<string, unknown> | undefined, b: ConsoleRegistration) =>
  !!a && a.api === b.api && a.tool === b.tool && a.module === b.module && a.sha256 === b.sha256 && Object.keys(a).length === 4;

/** Preview the acon registration `{api, tool, module, sha256}`. Writes nothing. */
export function planConsole(options: ConsoleOptions): ConsolePlan {
  const { file, module } = target(options);
  checkEntries(file);
  const next: ConsoleRegistration = { api: 1, tool: "askill", module, sha256: createHash("sha256").update(readFileSync(module)).digest("hex") };
  const before = readRegistration(file);
  const change = !before ? "add" : same(before, next) ? "unchanged" : "replace";
  return { mode: "preview", options, file, module, change, next };
}

/** Write the registration (0700 directory, 0600 file), the shape acon's plugin scan accepts. */
export function applyConsole(plan: ConsolePlan): ConsoleResult {
  // Recheck where the plugin directory resolves: a link may have changed since the preview.
  if (pluginDir(plan.options) !== dirname(plan.file)) throw new AskillError("changed_since_preview", `${plan.file} moved since the preview; rerun askill setup console`);
  const dir = dirname(plan.file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return withLock(join(dir, ".askill.lock"), () => {
    checkEntries(plan.file);
    const before = readRegistration(plan.file);
    if (same(before, plan.next)) return { file: plan.file, module: plan.module, change: "unchanged" };
    writeAtomic(plan.file, `${JSON.stringify(plan.next, null, 2)}\n`);
    chmodSync(plan.file, 0o600);
    return { file: plan.file, module: plan.module, change: before ? "replace" : "add" };
  });
}

/** Remove the registration only when it points at this install's module. */
export function undoConsole(options: ConsoleOptions): ConsoleResult {
  const { file, module } = target(options);
  checkEntries(file);
  if (!existsSync(file)) return { file, module, change: "none", reason: "no askill console registration" };
  return withLock(join(dirname(file), ".askill.lock"), () => {
    const before = readRegistration(file);
    if (!before) return { file, module, change: "none", reason: "no askill console registration" };
    if (before.tool !== "askill" || before.module !== module) {
      throw new AskillError("console_foreign", `${file} points at ${String(before.module)}, not this install; left as is. Run askill setup console --undo from that install (or with --root <that package root>), or remove the file by hand if that install is gone`);
    }
    unlinkSync(file);
    return { file, module, change: "removed" };
  });
}
