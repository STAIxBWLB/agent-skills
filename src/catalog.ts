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

const FIX = "; run `make skills-verify` in the package root, or reinstall @staix/agent-skills";

export function loadCatalog(root: string): Catalog {
  const manifestPath = resolve(root, "manifest.json");
  let manifest: BundleManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${manifestPath}: ${(error as Error).message}${FIX}`);
  }
  const skills = manifest.skills.map(({ name, path, tags }): CatalogSkill => {
    const listed = resolve(root, path, "SKILL.md");
    let skillMd: string;
    let metadata: { name?: unknown; description?: unknown } | null;
    try {
      skillMd = realpathSync(listed);
      const text = readFileSync(skillMd, "utf8");
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
      if (frontmatter === undefined) throw new Error("missing frontmatter");
      metadata = Bun.YAML.parse(frontmatter) as typeof metadata;
    } catch (error) {
      throw new Error(`Cannot read ${listed}: ${(error as Error).message}${FIX}`);
    }
    if (metadata?.name !== name) {
      throw new Error(`Invalid name in ${skillMd}: frontmatter name does not match manifest.json "${name}"${FIX}`);
    }
    if (typeof metadata.description !== "string" || !metadata.description.trim()) {
      throw new Error(`Invalid description in ${skillMd}: description is missing${FIX}`);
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
