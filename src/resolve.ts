import { existsSync } from "node:fs";
import type { Catalog, SourceTier } from "./catalog.ts";
import { homePaths, skillsHome } from "./home.ts";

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
