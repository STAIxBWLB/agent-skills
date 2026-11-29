import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  applySkillEntry, classifySkillTarget, EntryRefusal, planSkillEntry, resolveSkillRoots, SKILL_HOSTS, undoSkillEntry,
  type SkillEntryPlan, type SkillHostId,
} from "@staix/agent-hosts";
import type { CatalogSkill } from "./catalog.ts";
import { AskillError, ensureHome, homePaths, physical, swapSymlink, userHome, type Env } from "./home.ts";
import type { ActiveCatalog } from "./sources.ts";

/** Hosts askill knows of that @staix/agent-hosts does not list in SKILL_HOSTS yet. */
export const UNSUPPORTED_HOSTS = ["kimi", "jcode", "agy"] as const;

export const skillHosts = (): SkillHostId[] => Object.keys(SKILL_HOSTS) as SkillHostId[];

/** Expand `<host|all>` to SKILL_HOSTS ids; refuse a known host agent-hosts does not support. */
export function selectHosts(target: string): SkillHostId[] {
  if (target === "all") return skillHosts();
  if (Object.hasOwn(SKILL_HOSTS, target)) return [target as SkillHostId];
  if ((UNSUPPORTED_HOSTS as readonly string[]).includes(target)) {
    throw new AskillError("unsupported_host", `@staix/agent-hosts has no skill root for "${target}" yet; use one of ${skillHosts().join(", ")}`);
  }
  if (target === "console") {
    throw new AskillError("not_available", "The console target arrives with the acon plugin; use a host name or all");
  }
  throw new AskillError("usage", `Unknown host "${target}"; use one of ${[...skillHosts(), "all"].join(", ")}`);
}

export interface SetupOptions {
  target: string;
  catalog: ActiveCatalog;
  home: string;
  env?: Env;
  skills?: string[];
  root?: string;
  retarget?: boolean;
}

export interface SetupRow {
  host: SkillHostId;
  name: string;
  root: string;
  change: string;
  code?: string;
  reason?: string;
  source?: string;
}

export interface SetupPlan {
  mode: "preview";
  rows: SetupRow[];
  plans: Array<{ row: SetupRow; plan: SkillEntryPlan; skill: CatalogSkill }>;
}

function hostRoots(hosts: SkillHostId[], env: Env, root?: string): { roots: Map<SkillHostId, string>; refused: SetupRow[] } {
  const roots = new Map<SkillHostId, string>();
  const refused: SetupRow[] = [];
  if (root !== undefined) {
    if (!isAbsolute(root)) throw new AskillError("usage", `--root "${root}" is relative; supply an absolute directory`);
    if (hosts.length !== 1) throw new AskillError("usage", "--root names one host's skill root; pick one host, not all");
    roots.set(hosts[0]!, physical(root));
    return { roots, refused };
  }
  const resolved = resolveSkillRoots({ env, home: userHome(env), hosts });
  for (const host of hosts) {
    const first = resolved.roots[host]?.[0];
    if (first) roots.set(host, physical(first));
  }
  for (const refusal of resolved.refusals) {
    refused.push({ host: refusal.host as SkillHostId, name: "*", root: "-", change: "refused", code: refusal.code, reason: refusal.reason });
  }
  return { roots, refused };
}

function selectSkills(catalog: ActiveCatalog, names?: string[]): CatalogSkill[] {
  if (!names) return [...catalog.skills];
  return names.map((name) => {
    const skill = catalog.skills.find((entry) => entry.name === name);
    if (!skill) throw new AskillError("unknown_skill", `Unknown skill "${name}"`, "askill list");
    return skill;
  });
}

/** Preview host links for the selected skills. Writes nothing. */
export function planSetup(options: SetupOptions): SetupPlan {
  const env = options.env ?? process.env;
  const hosts = selectHosts(options.target);
  const skills = selectSkills(options.catalog, options.skills);
  const receiptDir = homePaths(options.home).receipts;
  const { roots, refused } = hostRoots(hosts, env, options.root);
  const rows: SetupRow[] = [...refused];
  const plans: SetupPlan["plans"] = [];
  for (const [host, root] of roots) {
    for (const skill of skills) {
      const base = { host, name: skill.name, root, source: skill.dir };
      if (!skill.installable) {
        rows.push({ ...base, change: "refused", code: "duplicate_source", reason: `${skill.reason}; remove one source with askill source remove <id> --apply` });
        continue;
      }
      const plan = planSkillEntry({ host, root, name: skill.name, receiptDir, sourcePath: skill.dir, retarget: options.retarget });
      const row: SetupRow = plan.change === "refused"
        ? { ...base, change: "refused", code: plan.code, reason: plan.reason }
        : { ...base, change: plan.change };
      rows.push(row);
      if (plan.change !== "refused") plans.push({ row, plan, skill });
    }
  }
  return { mode: "preview", rows, plans };
}

export interface SetupResult {
  mode: "apply" | "undo";
  rows: SetupRow[];
}

/** Apply a preview: link each planned skill through @staix/agent-hosts and refresh `active/<name>`. */
export function applySetup(preview: SetupPlan, home: string): SetupResult {
  ensureHome(home);
  ensureHome(homePaths(home).receipts);
  const rows = preview.rows.filter((row) => row.change === "refused");
  for (const { row, plan, skill } of preview.plans) {
    try {
      const result = applySkillEntry(plan);
      rows.push({ ...row, change: result.change });
      swapSymlink(join(homePaths(home).active, skill.name), skill.dir);
    } catch (error) {
      const refusal = error instanceof EntryRefusal ? error : undefined;
      rows.push({ ...row, change: "refused", code: refusal?.code ?? "io_error", reason: (error as Error).message });
    }
  }
  return { mode: "apply", rows };
}

interface ReceiptEntry { host: SkillHostId; name: string; targetPath: string }

/** Skill receipts recorded under `receipts/`, for the given hosts. */
export function readReceipts(home: string, hosts: SkillHostId[] = skillHosts()): ReceiptEntry[] {
  const dir = homePaths(home).receipts;
  if (!existsSync(dir)) return [];
  const entries: ReceiptEntry[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!/^skill-[a-f0-9]{64}\.json$/.test(file)) continue;
    try {
      const value = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (hosts.includes(value.host) && typeof value.name === "string" && typeof value.installed?.targetPath === "string") {
        entries.push({ host: value.host, name: value.name, targetPath: value.installed.targetPath });
      }
    } catch {
      // A malformed receipt is reported by doctor; undo leaves it alone.
    }
  }
  return entries;
}

/**
 * Remove owned, unmodified links recorded in receipts. Foreign links, tool-marker directories
 * (`.vmem-skill.json`, `.ahub-skill.json`, ...) and unmanaged entries are refused by agent-hosts and stay.
 */
export function undoSetup(options: Omit<SetupOptions, "catalog" | "retarget">): SetupResult {
  const hosts = selectHosts(options.target);
  const receiptDir = homePaths(options.home).receipts;
  const rows: SetupRow[] = [];
  for (const receipt of readReceipts(options.home, hosts)) {
    if (options.skills && !options.skills.includes(receipt.name)) continue;
    const root = resolve(receipt.targetPath, "..");
    if (options.root !== undefined && physical(options.root) !== root) continue;
    try {
      const result = undoSkillEntry({ host: receipt.host, root, name: receipt.name, receiptDir });
      rows.push({ host: receipt.host, name: receipt.name, root, change: result.change, code: result.code });
    } catch (error) {
      const refusal = error instanceof EntryRefusal ? error : undefined;
      rows.push({ host: receipt.host, name: receipt.name, root, change: "refused", code: refusal?.code ?? "io_error", reason: (error as Error).message });
    }
  }
  pruneActive(options.home);
  return { mode: "undo", rows };
}

/** Drop `active/<name>` links whose skill no host receipt references any more. */
function pruneActive(home: string): void {
  const active = homePaths(home).active;
  if (!existsSync(active)) return;
  const names = new Set(readReceipts(home).map((receipt) => receipt.name));
  for (const entry of readdirSync(active)) {
    const path = join(active, entry);
    if (!names.has(entry) && lstatSync(path).isSymbolicLink()) rmSync(path);
  }
}

export interface ActiveLink { name: string; target: string; broken: boolean }

export function readActive(home: string): ActiveLink[] {
  const active = homePaths(home).active;
  if (!existsSync(active)) return [];
  return readdirSync(active).sort().filter((name) => !name.startsWith(".")).map((name) => {
    const path = join(active, name);
    const target = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : path;
    return { name, target, broken: !existsSync(path) };
  });
}

export { classifySkillTarget };
