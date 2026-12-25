import { existsSync, readFileSync } from "node:fs";
import { INSTRUCTION_SHA256, sha256, type Catalog, type SourceTier } from "./catalog.ts";
import { AskillError, homePaths, skillsHome } from "./home.ts";
import type { ActiveCatalog } from "./sources.ts";

export interface ResolvedSkill {
  name: string;
  skillMd: string;
  dir: string;
  source: string;
  tier: SourceTier;
  installable: boolean;
  reason?: string;
  envPath: string | null;
}

/** Resolve one skill in a catalog; `envPath` is `$AGENTHUB_HOME/skills/env/current` when present. */
export function resolveSkill(catalog: Catalog, name: string, home: string = skillsHome()): ResolvedSkill | null {
  const matches = catalog.skills.filter((entry) => entry.name === name);
  const skill = matches.find((entry) => entry.installable) ?? matches[0];
  if (!skill) return null;
  const envPath = homePaths(home).envCurrent;
  return {
    name: skill.name,
    skillMd: skill.skillMd,
    dir: skill.dir,
    source: skill.source,
    tier: skill.tier,
    installable: skill.installable,
    ...(skill.reason ? { reason: skill.reason } : {}),
    envPath: existsSync(envPath) ? envPath : null,
  };
}

/** What a skill's instructions are, without where they are. Safe to copy off this machine. */
export interface SkillIdentity {
  id: string;
  tier: SourceTier;
  digest: { algorithm: "sha256"; scope: "instruction-bytes"; value: string };
}

/**
 * Identify one skill by the SKILL.md bytes the catalog verified. `instruction-bytes` covers that
 * file only: not nested scripts, and not whether anything ran. Every error here is free of paths,
 * names and file content, because callers may export errors along with the projection.
 */
export function resolveIdentity(load: () => Pick<ActiveCatalog, "skills" | "errors">, name: string): SkillIdentity {
  let catalog: ReturnType<typeof load>;
  try {
    catalog = load();
  } catch {
    throw new AskillError("catalog_error", "The skill catalog could not be loaded; run `askill doctor` for the cause", "askill doctor");
  }
  if (catalog.errors.length) {
    // The unreadable source may hold the same name, so a single match proves nothing.
    throw new AskillError("source_error", `${catalog.errors.length} registered source(s) failed to load, so the match may not be unique; repair or remove them`, "askill doctor");
  }
  const matches = catalog.skills.filter((entry) => entry.name === name);
  const skill = matches[0];
  if (!skill) throw new AskillError("unknown_skill", "No skill has the requested name; run `askill list` to see available skills", "askill list");
  if (matches.length > 1) throw new AskillError("ambiguous_skill", `${matches.length} skills have the requested name; keep one owner`, "askill list");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(skill.name)) {
    throw new AskillError("unsafe_skill_id", "The skill name is not a portable ID; use 1-64 letters, digits, dots, underscores or hyphens, starting with a letter or digit");
  }
  let value: string;
  try {
    value = sha256(readFileSync(skill.skillMd));
  } catch {
    throw new AskillError("skill_unreadable", "SKILL.md could not be read again after the catalog loaded; restore read access, then retry", "askill doctor");
  }
  if (value !== skill[INSTRUCTION_SHA256]) {
    throw new AskillError("skill_changed", "SKILL.md changed while it was being identified; retry when edits have stopped");
  }
  return { id: skill.name, tier: skill.tier, digest: { algorithm: "sha256", scope: "instruction-bytes", value } };
}
