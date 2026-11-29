import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { loadCatalog, loadSourceDir, type Catalog, type CatalogSkill, type SourceTier } from "./catalog.ts";
import { AskillError, ensureHome, homePaths, physical, writeAtomic } from "./home.ts";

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

function writeSources(home: string, sources: SourceEntry[]): void {
  const current = readSourcesFile(home);
  ensureHome(home);
  // Keep unknown top-level fields and unknown fields on entries that stay.
  const byId = new Map(current.sources.map((entry) => [entry.id, entry]));
  const next = sources.map((entry) => ({ ...byId.get(entry.id), ...entry }));
  writeAtomic(homePaths(home).sources, JSON.stringify({ ...current, version: 1, sources: next }, null, 2) + "\n");
}

export interface SourceChange {
  action: "add" | "remove";
  source: SourceEntry;
  applied: boolean;
  skills?: string[];
}

/** Register a source directory. Without `apply` it only validates and reports what it would add. */
export function addSource(home: string, id: string, path: string, tier: RegisteredTier, apply: boolean): SourceChange {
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
  const sources = loadSources(home);
  if (sources.some((entry) => entry.id === id)) {
    throw new AskillError("duplicate_source_id", `Source "${id}" is already registered`, `askill source remove ${id} --apply`);
  }
  const override = sources.find((entry) => entry.tier === "core-override");
  if (tier === "core-override" && override) {
    throw new AskillError("duplicate_source_id", `Source "${override.id}" already overrides core; remove it first`, `askill source remove ${override.id} --apply`);
  }
  const source: SourceEntry = { id, path: physical(path), tier };
  if (tier === "core-override" && !existsSync(`${source.path}/manifest.json`)) {
    throw new AskillError("invalid_source", `A core-override source needs manifest.json; ${source.path} is not an agent-skills checkout`);
  }
  const skills = loadSourceDir(source.path, id, tier).skills.map((skill) => skill.name);
  if (apply) writeSources(home, [...sources, source]);
  return { action: "add", source, applied: apply, skills };
}

/** Unregister a source. Its directory is never touched. */
export function removeSource(home: string, id: string, apply: boolean): SourceChange {
  const sources = loadSources(home);
  const source = sources.find((entry) => entry.id === id);
  if (!source) throw new AskillError("unknown_source", `Unknown source "${id}"`, "askill source list");
  if (apply) writeSources(home, sources.filter((entry) => entry.id !== id));
  return { action: "remove", source, applied: apply };
}

export interface DirtyReport {
  id: string;
  path: string;
  git: boolean;
  dirty: boolean;
  changes: string[];
}

/** Uncommitted git changes in each registered source; a non-git source reports `git: false`. */
export function sourceDirty(home: string): DirtyReport[] {
  return loadSources(home).map(({ id, path }) => {
    const r = Bun.spawnSync(["git", "-C", path, "status", "--porcelain=v1", "--untracked-files=normal"], { stderr: "pipe" });
    if (r.exitCode !== 0) return { id, path, git: false, dirty: false, changes: [] };
    const changes = r.stdout.toString().split("\n").filter(Boolean);
    return { id, path, git: true, dirty: changes.length > 0, changes };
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
  const all = [...core, ...extra].map((skill) => duplicates.has(skill.name)
    ? { ...skill, installable: false, reason: `duplicate_source: also provided by ${duplicates.get(skill.name)!.filter((id) => id !== skill.source).join(", ")}` }
    : skill);
  return { skills: all, all, duplicates, errors };
}
