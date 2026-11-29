import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Catalog } from "./catalog.ts";

export interface ResolvedSkill {
  name: string;
  skillMd: string;
  dir: string;
  source: "core";
  envPath: string | null;
}

export function resolveSkill(catalog: Catalog, name: string): ResolvedSkill | null {
  const skill = catalog.skills.find((entry) => entry.name === name);
  if (!skill) return null;

  const hubHome = process.env.AGENTHUB_HOME || resolve(homedir(), ".agenthub");
  const envPath = resolve(hubHome, "skills", "env", "current");
  return {
    name: skill.name,
    skillMd: skill.skillMd,
    dir: skill.dir,
    source: skill.source,
    envPath: existsSync(envPath) ? envPath : null,
  };
}
