import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** `core` is the bundled package; the other tiers are registered sources (`askill source add`). */
export type SourceTier = "core" | "core-override" | "private" | "local";

/** Keys the digest of the bytes the loader read; a symbol keeps it out of every JSON response. */
export const INSTRUCTION_SHA256 = Symbol("instruction-sha256");
export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export interface CatalogSkill {
  name: string;
  description: string;
  tags: readonly string[];
  /** `core` for the bundled package, otherwise the registered source id. */
  source: string;
  tier: SourceTier;
  installable: boolean;
  reason?: string;
  /** Command that resolves `reason`, when askill knows one. */
  next?: string;
  skillMd: string;
  dir: string;
  [INSTRUCTION_SHA256]?: string;
}

export interface Catalog {
  skills: readonly CatalogSkill[];
}

interface ManifestSkill { name: string; path: string; tags?: string[] }

const CORE_FIX = "; run `make skills-verify` in the package root, or reinstall @staix/agent-skills";

function readSkill(listed: string, name: string, fix: string): { description: string; file: Pick<CatalogSkill, "skillMd" | "dir" | typeof INSTRUCTION_SHA256> } {
  let skillMd: string;
  let digest: string;
  let metadata: { name?: unknown; description?: unknown } | null;
  try {
    skillMd = realpathSync(listed);
    const bytes = readFileSync(skillMd);
    digest = sha256(bytes);
    const text = bytes.toString("utf8");
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
    if (frontmatter === undefined) throw new Error("missing frontmatter");
    metadata = Bun.YAML.parse(frontmatter) as typeof metadata;
  } catch (error) {
    throw new Error(`Cannot read ${listed}: ${(error as Error).message}${fix}`);
  }
  if (metadata?.name !== name) {
    throw new Error(`Invalid name in ${skillMd}: frontmatter name does not match "${name}"${fix}`);
  }
  if (typeof metadata.description !== "string" || !metadata.description.trim()) {
    throw new Error(`Invalid description in ${skillMd}: description is missing${fix}`);
  }
  return { description: metadata.description.trim(), file: { skillMd, dir: dirname(skillMd), [INSTRUCTION_SHA256]: digest } };
}

function readManifest(manifestPath: string, fix: string): ManifestSkill[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${manifestPath}: ${(error as Error).message}${fix}`);
  }
  const skills = (manifest as { skills?: unknown } | null)?.skills;
  const valid = Array.isArray(skills) && skills.every((entry) =>
    typeof entry?.name === "string" && typeof entry?.path === "string"
    && (entry.tags === undefined || (Array.isArray(entry.tags) && entry.tags.every((tag: unknown) => typeof tag === "string"))));
  if (!valid) throw new Error(`Invalid ${manifestPath}: "skills" must be an array of { name, path, tags }${fix}`);
  return skills as ManifestSkill[];
}

/** Load a bundle root (a directory with `manifest.json`): this package or an agent-skills checkout. */
export function loadCatalog(root: string, source = "core", tier: SourceTier = "core"): Catalog {
  const fix = tier === "core" ? CORE_FIX : `; run \`make skills-verify\` in ${root}`;
  const skills = readManifest(resolve(root, "manifest.json"), fix).map(({ name, path, tags = [] }): CatalogSkill => {
    const { description, file } = readSkill(resolve(root, path, "SKILL.md"), name, fix);
    return { name, description, tags, source, tier, installable: true, ...file };
  });
  return { skills };
}

/**
 * Load a registered source directory, in this order: a checkout with `manifest.json` loads as a
 * bundle; a folder that holds `SKILL.md` is one skill named after the folder; any other folder
 * contributes each child `<name>/SKILL.md`. Frontmatter `name` must match the skill's folder name.
 */
export function loadSourceDir(dir: string, source: string, tier: SourceTier): Catalog {
  if (existsSync(join(dir, "manifest.json"))) return loadCatalog(dir, source, tier);
  const fix = `; fix the skill, or remove the source with \`askill source remove ${source} --apply\``;
  if (existsSync(join(dir, "SKILL.md"))) {
    const name = basename(dir);
    const { description, file } = readSkill(join(dir, "SKILL.md"), name, fix);
    return { skills: [{ name, description, tags: [], source, tier, installable: true, ...file }] };
  }
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch (error) {
    throw new Error(`Cannot read source "${source}" at ${dir}: ${(error as Error).message}${fix}`);
  }
  const skills: CatalogSkill[] = [];
  for (const entry of entries) {
    const listed = join(dir, entry, "SKILL.md");
    if (entry.startsWith(".") || !existsSync(listed)) continue;
    const { description, file } = readSkill(listed, entry, fix);
    skills.push({ name: entry, description, tags: [], source, tier, installable: true, ...file });
  }
  return { skills };
}
