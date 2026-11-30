import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { loadCatalog, loadSourceDir, type Catalog, type CatalogSkill, type SourceTier } from "./catalog.ts";
import { AskillError, checkState, homePaths, physical, shellQuote, withStateWrite, writeAtomic, type Env } from "./home.ts";

export type RegisteredTier = Exclude<SourceTier, "core">;
export const SOURCE_TIERS: readonly RegisteredTier[] = ["core-override", "private", "local"];

export interface SourceEntry {
  id: string;
  path: string;
  tier: RegisteredTier;
}

interface SourcesFile {
  version: 1;
  sources: SourceEntry[];
  [key: string]: unknown;
}

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function readSourcesFile(home: string): SourcesFile {
  const file = homePaths(home).sources;
  if (!existsSync(file)) return { version: 1, sources: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new AskillError("invalid_sources", `Cannot read ${file}: ${(error as Error).message}; fix or move the file aside`);
  }
  const data = value as Partial<SourcesFile> | null;
  const valid = data?.version === 1 && Array.isArray(data.sources) && data.sources.every((entry) =>
    typeof entry?.id === "string" && typeof entry.path === "string" && SOURCE_TIERS.includes(entry.tier));
  if (!valid) throw new AskillError("invalid_sources", `Invalid ${file}: expected { version: 1, sources: [{ id, path, tier }] }; fix or move the file aside`);
  return data as SourcesFile;
}

/** Registered sources from `$AGENTHUB_HOME/skills/sources.json`, in registration order. */
export function loadSources(home: string): SourceEntry[] {
  return readSourcesFile(home).sources.map(({ id, path, tier }) => ({ id, path, tier }));
}

/**
 * Read, change and write sources.json under one lock, so concurrent add/remove calls never
 * overwrite each other. `change` sees the locked read; unknown fields on the file and on the
 * entries it keeps are written back unchanged.
 */
function updateSources(home: string, env: Env, change: (current: SourceEntry[]) => SourceEntry[]): void {
  withStateWrite(home, env, join(home, ".sources.lock"), () => {
    const current = readSourcesFile(home);
    const byId = new Map(current.sources.map((entry) => [entry.id, entry]));
    const next = change(current.sources.map(({ id, path, tier }) => ({ id, path, tier })))
      .map((entry) => ({ ...byId.get(entry.id), ...entry }));
    checkState(home, env);
    writeAtomic(homePaths(home).sources, JSON.stringify({ ...current, version: 1, sources: next }, null, 2) + "\n");
  });
}

function checkAddable(sources: SourceEntry[], id: string, tier: RegisteredTier): void {
  if (sources.some((entry) => entry.id === id)) {
    throw new AskillError("duplicate_source_id", `Source "${id}" is already registered`, `askill source remove ${shellQuote(id)} --apply`);
  }
  const override = sources.find((entry) => entry.tier === "core-override");
  if (tier === "core-override" && override) {
    throw new AskillError("duplicate_source_id", `Source "${override.id}" already overrides core; remove it first`, `askill source remove ${shellQuote(override.id)} --apply`);
  }
}

export interface SourceChange {
  action: "add" | "remove";
  source: SourceEntry;
  applied: boolean;
  skills?: string[];
}

/** Register a source directory. Without `apply` it only validates and reports what it would add. */
export function addSource(home: string, id: string, path: string, tier: RegisteredTier, apply: boolean, env: Env = process.env): SourceChange {
  if (!ID.test(id) || id === "core") {
    throw new AskillError("invalid_source", `Invalid source id "${id}"; use lowercase letters, digits, ".", "_" or "-", and not "core"`);
  }
  if (!SOURCE_TIERS.includes(tier)) {
    throw new AskillError("invalid_source", `Invalid tier "${tier}"; use one of ${SOURCE_TIERS.join(", ")}`);
  }
  if (!isAbsolute(path)) throw new AskillError("invalid_source", `Source path "${path}" is relative; supply an absolute directory`);
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new AskillError("invalid_source", `Source path ${path} is not a directory; supply an existing skills checkout or directory`);
  }
  if (apply) checkState(home, env);
  checkAddable(loadSources(home), id, tier);
  const source: SourceEntry = { id, path: physical(path), tier };
  if (tier === "core-override" && !existsSync(`${source.path}/manifest.json`)) {
    throw new AskillError("invalid_source", `A core-override source needs manifest.json; ${source.path} is not an agent-skills checkout. Point at the root of an agent-skills checkout, or use --tier local for a skill folder`, `askill source add ${shellQuote(id)} ${shellQuote(source.path)} --tier local --apply`);
  }
  const skills = loadSourceDir(source.path, id, tier).skills.map((skill) => skill.name);
  if (skills.length === 0) {
    throw new AskillError("empty_source", `${source.path} has no skills: add a folder with SKILL.md, a folder of skill folders, or a checkout with manifest.json`);
  }
  if (apply) {
    updateSources(home, env, (current) => {
      checkAddable(current, id, tier);
      return [...current, source];
    });
  }
  return { action: "add", source, applied: apply, skills };
}

/** Unregister a source. Its directory is never touched. */
export function removeSource(home: string, id: string, apply: boolean, env: Env = process.env): SourceChange {
  const find = (sources: SourceEntry[]) => {
    const source = sources.find((entry) => entry.id === id);
    if (!source) throw new AskillError("unknown_source", `Unknown source "${id}"`, "askill source list");
    return source;
  };
  if (apply) checkState(home, env);
  let source = find(loadSources(home));
  if (apply) {
    updateSources(home, env, (current) => {
      source = find(current);
      return current.filter((entry) => entry.id !== id);
    });
  }
  return { action: "remove", source, applied: apply };
}

export interface DirtyReport {
  id: string;
  path: string;
  git: boolean;
  dirty: boolean;
  changes: string[];
  error?: string;
}

/** Uncommitted git changes in each registered source; a non-git source reports `git: false`. */
export function sourceDirty(home: string): DirtyReport[] {
  return loadSources(home).map(({ id, path }) => {
    const empty = { id, path, dirty: false, changes: [] };
    const runGit = (args: string[]) => Bun.spawnSync(["git", "--no-optional-locks", "-C", path, ...args], {
      env: { ...process.env, LC_ALL: "C" }, stderr: "pipe",
    });
    const gitError = (args: string[], cause: string) =>
      ({ ...empty, git: true, error: `git ${args.join(" ")} failed: ${cause}` });

    let args = ["rev-parse", "--is-inside-work-tree"];
    try {
      const probe = runGit(args);
      const probeError = probe.stderr.toString().trim();
      if (probe.exitCode !== 0) {
        if (probeError.startsWith("fatal: not a git repository (")) return { ...empty, git: false };
        return gitError(args, probeError || `exit ${probe.exitCode}`);
      }
      const worktree = probe.stdout.toString().trim();
      if (worktree === "false") return { ...empty, git: false };
      if (worktree !== "true") return gitError(args, `unexpected output: ${worktree}`);

      args = ["status", "--porcelain=v1", "--untracked-files=normal", "--", "."];
      const status = runGit(args);
      if (status.exitCode !== 0) return gitError(args, status.stderr.toString().trim() || `exit ${status.exitCode}`);
      const changes = status.stdout.toString().split("\n").filter(Boolean);
      return { id, path, git: true, dirty: changes.length > 0, changes };
    } catch (error) {
      return gitError(args, (error as Error).message);
    }
  });
}

export interface ActiveCatalog extends Catalog {
  /** Every discovered entry, including shadowed core entries and duplicates. */
  all: readonly CatalogSkill[];
  duplicates: ReadonlyMap<string, readonly string[]>;
  errors: readonly { source: string; message: string }[];
}

/**
 * The skills askill deploys. A `core-override` checkout replaces the bundled core. `private` and
 * `local` sources add skills. A name offered by more than one owner is a `duplicate_source`: every
 * copy is marked not installable until one owner is removed.
 */
export function activeCatalog(root: string, home: string, sources: SourceEntry[] = loadSources(home)): ActiveCatalog {
  const errors: { source: string; message: string }[] = [];
  const load = (source: SourceEntry): CatalogSkill[] => {
    try {
      return [...loadSourceDir(source.path, source.id, source.tier).skills];
    } catch (error) {
      errors.push({ source: source.id, message: (error as Error).message });
      return [];
    }
  };
  const override = sources.find((entry) => entry.tier === "core-override");
  const core = override ? load(override) : [...loadCatalog(root).skills];
  const extra = sources.filter((entry) => entry.tier !== "core-override").flatMap(load);
  const owners = new Map<string, string[]>();
  for (const skill of [...core, ...extra]) owners.set(skill.name, [...(owners.get(skill.name) ?? []), skill.source]);
  const duplicates = new Map([...owners].filter(([, ids]) => ids.length > 1));
  const all = [...core, ...extra].map((skill) => {
    const ids = duplicates.get(skill.name);
    if (!ids) return skill;
    const others = ids.filter((id) => id !== skill.source);
    // Remove a registered source that is not this one; core cannot be removed, and a source
    // that offers the name twice must be fixed in place.
    const removable = [...new Set(ids)].filter((id) => id !== "core");
    const next = removable.length > 1 || (removable.length === 1 && new Set(ids).size > 1)
      ? `askill source remove ${shellQuote(removable.at(-1)!)} --apply`
      : undefined;
    const reason = others.length
      ? `duplicate_source: also provided by ${[...new Set(others)].join(", ")}; keep one owner`
      : `duplicate_source: source ${skill.source} offers "${skill.name}" more than once; rename or remove one copy in that source`;
    return { ...skill, installable: false, reason, ...(next ? { next } : {}) };
  });
  return { skills: all, all, duplicates, errors };
}

/**
 * The error for a skill name the catalog does not have. When a source failed to load, the name may
 * live in that source, so the failure names the source instead of calling the skill unknown.
 */
export function missingSkill(catalog: Pick<ActiveCatalog, "errors">, name: string): AskillError {
  if (catalog.errors.length) {
    const detail = catalog.errors.map((error) => `source "${error.source}": ${error.message}`).join("; ");
    return new AskillError("source_error", `"${name}" was not found, and ${catalog.errors.length} source(s) failed to load: ${detail}`, "askill doctor");
  }
  return new AskillError("unknown_skill", `Unknown skill "${name}"; run \`askill list\` to see available skills`, "askill list");
}
