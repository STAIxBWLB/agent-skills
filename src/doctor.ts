import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifySkillTarget, resolveSkillRoots, type SkillHostId } from "@staix/agent-hosts";
import { checkEnv } from "./env.ts";
import { homePaths, shellQuote, userHome, type Env } from "./home.ts";
import { readActive, readReceipts, skillHosts } from "./setup.ts";
import { activeCatalog, sourceDirty } from "./sources.ts";

export type CheckLevel = "ok" | "warn" | "fail";

export interface DoctorCheck {
  id: string;
  level: CheckLevel;
  message: string;
  next?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  counts: { ok: number; warn: number; fail: number };
}

export interface DoctorOptions {
  root: string;
  home: string;
  env?: Env;
  /** Returns the installed vmem version, or null when vmem is absent. */
  vmemVersion?: () => string | null;
}

function installedVmem(): string | null {
  try {
    const r = Bun.spawnSync(["vmem", "--version"], { stderr: "pipe" });
    return r.exitCode === 0 ? r.stdout.toString().trim().split(/\s+/).pop() ?? null : null;
  } catch {
    return null;
  }
}

const parts = (version: string) => version.replace(/^v/, "").split("-")[0]!.split(".").map((n) => Number(n) || 0);

/** True when `version` meets a `>=X.Y.Z` floor. */
export function meetsFloor(version: string, floor: string): boolean {
  const want = parts(floor.replace(/^>=\s*/, ""));
  const have = parts(version);
  for (let i = 0; i < 3; i++) {
    if ((have[i] ?? 0) !== (want[i] ?? 0)) return (have[i] ?? 0) > (want[i] ?? 0);
  }
  return true;
}

/** Read-only checks over the skills home, host receipts, sources, tool floors and the shared env. */
export function runDoctor(options: DoctorOptions): DoctorReport {
  const env = options.env ?? process.env;
  const { root, home } = options;
  const checks: DoctorCheck[] = [];
  const add = (check: DoctorCheck) => checks.push(check);

  let catalog;
  try {
    catalog = activeCatalog(root, home);
    add({ id: "catalog", level: "ok", message: `${catalog.skills.length} skills discovered` });
    for (const error of catalog.errors) add({ id: `source:${error.source}`, level: "fail", message: error.message });
    for (const [name, owners] of catalog.duplicates) {
      const skill = catalog.skills.find((entry) => entry.name === name);
      add({ id: `duplicate:${name}`, level: "fail", message: `"${name}" is provided by ${owners.join(", ")}; setup refuses it. ${skill?.reason ?? ""}`.trim(), next: skill?.next });
    }
  } catch (error) {
    add({ id: "catalog", level: "fail", message: (error as Error).message });
  }

  for (const link of readActive(home)) {
    if (link.broken) add({ id: `active:${link.name}`, level: "fail", message: `active/${link.name} points at missing ${link.target}`, next: `askill setup all --skills ${shellQuote(link.name)} --apply` });
  }

  const receiptDir = homePaths(home).receipts;
  for (const receipt of readReceipts(home)) {
    const kind = classifySkillTarget({ targetPath: receipt.targetPath, host: receipt.host, receiptDir }).kind;
    if (kind !== "owned-symlink") {
      add({ id: `receipt:${receipt.host}:${receipt.name}`, level: "warn", message: `${receipt.targetPath} is ${kind}, not the link askill recorded`, next: `askill setup ${receipt.host} --skills ${shellQuote(receipt.name)}` });
    } else if (!existsSync(receipt.targetPath)) {
      add({ id: `receipt:${receipt.host}:${receipt.name}`, level: "fail", message: `${receipt.targetPath} is a dangling link`, next: `askill setup ${receipt.host} --skills ${shellQuote(receipt.name)} --apply` });
    }
  }
  if (existsSync(receiptDir)) {
    const bad = readdirSync(receiptDir).filter((file) => /^skill-.*\.json$/.test(file)).length - readReceipts(home).length;
    if (bad > 0) add({ id: "receipts", level: "warn", message: `${bad} receipt file(s) in ${receiptDir} could not be read; inspect them before undo` });
  }

  // Sibling tools own their skill directories through a marker; report them so nobody deletes them.
  const roots = resolveSkillRoots({ env, home: userHome(env), hosts: skillHosts() });
  const markers: string[] = [];
  for (const [host, list] of Object.entries(roots.roots) as [SkillHostId, string[]][]) {
    const skillRoot = list[0];
    if (!skillRoot || !existsSync(skillRoot)) continue;
    for (const entry of readdirSync(skillRoot)) {
      try {
        // hwp installs its skill itself without an agent-hosts marker; treat its entry as tool-owned.
        if (entry === "hwp") {
          markers.push(`${host}/hwp (hwp)`);
          continue;
        }
        const kind = classifySkillTarget({ targetPath: join(skillRoot, entry) });
        if (kind.kind === "tool-marker") markers.push(`${host}/${entry} (${kind.marker})`);
      } catch {
        // An entry that cannot be inspected safely is not a marker.
      }
    }
  }
  if (markers.length) add({ id: "markers", level: "ok", message: `tool-owned skills left untouched: ${markers.join(", ")}` });

  try {
    for (const source of sourceDirty(home)) {
      if (source.dirty) add({ id: `dirty:${source.id}`, level: "warn", message: `source "${source.id}" has ${source.changes.length} uncommitted change(s) in ${source.path}`, next: `askill source dirty --json` });
    }
  } catch (error) {
    add({ id: "sources", level: "fail", message: (error as Error).message });
  }

  const requires = (JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { requires?: Record<string, string> }).requires ?? {};
  if (requires.vmem) {
    const version = (options.vmemVersion ?? installedVmem)();
    if (version === null) add({ id: "vmem", level: "warn", message: `vmem is not installed; vault skills need vmem ${requires.vmem}` });
    else if (!meetsFloor(version, requires.vmem)) add({ id: "vmem", level: "fail", message: `vmem ${version} is below the required ${requires.vmem}; upgrade vmem` });
    else add({ id: "vmem", level: "ok", message: `vmem ${version} meets ${requires.vmem}` });
  }

  const status = checkEnv(join(root, "envs", "default"), home);
  if (status.state === "ready") add({ id: "env", level: "ok", message: `shared env ${status.hash} is current` });
  else add({ id: "env", level: "warn", message: `shared env is ${status.state} (want ${status.hash}, current ${status.current ?? "none"})`, next: "askill env sync --apply" });

  // Legacy Maru skills are read, never written. The wording is proposed in the PR for owner review.
  const legacy = join(userHome(env), ".maru", "skills");
  if (existsSync(legacy)) {
    add({ id: "legacy", level: "warn", message: `legacy Maru skills found at ${legacy}; askill reads them only and never changes them. To keep a custom skill from there, register its folder with askill source add <id> <folder> --tier local --apply` });
  }

  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const check of checks) counts[check.level]++;
  return { checks, counts };
}
