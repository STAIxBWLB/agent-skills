import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface CatalogSkill {
  name: string;
  description: string;
  tags: readonly string[];
  source: "core";
  installable: boolean;
  skillMd: string;
  dir: string;
}

export interface Catalog {
  skills: readonly CatalogSkill[];
}

interface BundleManifest {
  skills: Array<{ name: string; path: string; tags: string[] }>;
}

export function loadCatalog(root: string): Catalog {
  const manifest: BundleManifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
  const skills = manifest.skills.map(({ name, path, tags }): CatalogSkill => {
    const skillMd = realpathSync(resolve(root, path, "SKILL.md"));
    const text = readFileSync(skillMd, "utf8");
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
    if (frontmatter === undefined) throw new Error(`Missing frontmatter in ${skillMd}`);

    const metadata = Bun.YAML.parse(frontmatter) as { name?: unknown; description?: unknown } | null;
    if (metadata?.name !== name || typeof metadata.description !== "string" || !metadata.description.trim()) {
      throw new Error(`Invalid name or description in ${skillMd}`);
    }

    return {
      name,
      description: metadata.description.trim(),
      tags,
      source: "core",
      installable: true,
      skillMd,
      dir: dirname(skillMd),
    };
  });
  return { skills };
}
