import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  applySkillEntry, classifySkillTarget, EntryRefusal, planSkillEntry, resolveSkillRoots, SKILL_HOSTS, undoSkillEntry,
  type SkillEntryPlan, type SkillHostId,
} from "@staix/agent-hosts";
import type { CatalogSkill } from "./catalog.ts";
import { AskillError, ensureHome, homePaths, insideMaru, physical, shellQuote, swapSymlink, userHome, withLock, writeAtomic, type Env } from "./home.ts";
import { missingSkill, type ActiveCatalog } from "./sources.ts";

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
  next?: string;
}

export interface SetupPlan {
  mode: "preview";
  userHome?: string;
  rows: SetupRow[];
  plans: Array<{ row: SetupRow; plan: SkillEntryPlan; skill: CatalogSkill; givenRoot?: string }>;
}

/** `--root` must be absolute and name one host's skill root. */
function checkRoot(root: string, hosts: SkillHostId[]): string {
  if (!isAbsolute(root)) throw new AskillError("usage", `--root "${root}" is relative; supply an absolute directory`);
  if (hosts.length !== 1) throw new AskillError("usage", "--root names one host's skill root; pick one host, not all");
  return physical(root);
}

/** A refusal row for a host root that resolves into `~/.maru`, or undefined when the root is elsewhere. */
export function maruRow(host: SkillHostId, given: string, root: string, env: Env): SetupRow | undefined {
  const maru = insideMaru(root, env);
  if (!maru) return undefined;
  const via = given === root ? root : `${given}, which resolves to ${root}`;
  return {
    host, name: "*", root, change: "refused", code: "maru_root",
    reason: `${host}'s skill root is ${via}, inside ${maru}; askill never writes under ~/.maru`,
    next: `point ${host}'s skill root elsewhere, or use askill setup ${host} --root <dir outside ~/.maru>`,
  };
}

function stateRoots(home: string) {
  const { receipts, active, env } = homePaths(home);
  return [home, receipts, active, env].map((path) => ({ path, real: physical(path) }));
}

function stateRootRow(host: SkillHostId, given: string, root: string, state: ReturnType<typeof stateRoots>): SetupRow | undefined {
  const overlap = state.find(({ real }) => root === real || root.startsWith(real.endsWith("/") ? real : `${real}/`));
  if (!overlap) return undefined;
  return {
    host, name: "*", root, change: "refused", code: "state_root",
    reason: `${host}'s skill root ${given} resolves to ${root}, which overlaps askill state ${overlap.path} (resolves to ${overlap.real})`,
    next: "Choose a host skill root outside askill state or point the state link somewhere else",
  };
}

function hostRoots(hosts: SkillHostId[], env: Env, home: string, root?: string) {
  const state = stateRoots(home);
  const roots = new Map<SkillHostId, { given: string; real: string }>();
  const refused: SetupRow[] = [];
  const add = (host: SkillHostId, given: string) => {
    const real = physical(given);
    const blocked = maruRow(host, given, real, env) ?? stateRootRow(host, given, real, state);
    if (blocked) refused.push(blocked);
    else roots.set(host, { given, real });
  };
  if (root !== undefined) {
    checkRoot(root, hosts);
    add(hosts[0]!, root);
    return { roots, refused };
  }
  const resolved = resolveSkillRoots({ env, home: userHome(env), hosts });
  for (const host of hosts) {
    const first = resolved.roots[host]?.[0];
    if (first) add(host, first);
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
    if (!skill) throw missingSkill(catalog, name);
    return skill;
  });
}

/** Preview host links for the selected skills. Writes nothing. */
export function planSetup(options: SetupOptions): SetupPlan {
  const env = options.env ?? process.env;
  const hosts = selectHosts(options.target);
  const skills = selectSkills(options.catalog, options.skills);
  const receiptDir = homePaths(options.home).receipts;
  const { roots, refused } = hostRoots(hosts, env, options.home, options.root);
  const rows: SetupRow[] = [...refused];
  // Without --skills a failed source would plan nothing and look like success; report each one.
  if (!options.skills) {
    for (const error of options.catalog.errors) {
      rows.push({ host: hosts[0]!, name: `source:${error.source}`, root: "-", change: "refused", code: "source_error", reason: error.message, next: "askill doctor" });
    }
  }
  const plans: SetupPlan["plans"] = [];
  const receipts = maruReceipts(options.home, env, hosts);
  for (const [host, { given, real: root }] of roots) {
    for (const skill of skills) {
      const base = { host, name: skill.name, root, source: skill.dir };
      const blocked = receipts.get(receiptKey(base));
      if (blocked) {
        rows.push({ ...base, ...blocked });
        continue;
      }
      if (!skill.installable) {
        rows.push({ ...base, change: "refused", code: "duplicate_source", reason: skill.reason, next: skill.next });
        continue;
      }
      const plan = planSkillEntry({ host, root, name: skill.name, receiptDir, sourcePath: skill.dir, retarget: options.retarget });
      const row: SetupRow = plan.change === "refused"
        ? { ...base, change: "refused", code: plan.code, reason: plan.reason, next: rowNext({ host, name: skill.name, code: plan.code }) }
        : { ...base, change: plan.change };
      rows.push(row);
      if (plan.change !== "refused") plans.push({ row, plan, skill, givenRoot: given });
    }
  }
  return { mode: "preview", userHome: userHome(env), rows, plans };
}

export interface SetupResult {
  mode: "apply" | "undo";
  rows: SetupRow[];
}

/** Next step for a refused host row, keyed by the agent-hosts or askill refusal code. */
export function rowNext(row: Pick<SetupRow, "host" | "name" | "code">): string | undefined {
  const again = `askill setup ${row.host} --skills ${shellQuote(row.name)}`;
  switch (row.code) {
    case "invalid-receipt": return "Restore the receipt from a backup. If it cannot be restored, check the host link by hand before moving the receipt aside";
    case "duplicate_source": return "askill list";
    case "skill-tool-marker": return undefined; // owned by its tool; nothing for askill to do
    case "changed-since-preview":
    case "file-changed":
    case "pending-operation": return again;
    case "profile-root-changed": return `${again} --retarget`;
    case "lock-held":
    case "lock_held": return `${again} --apply`;
    case "io_error":
    case "io-error": return "askill doctor";
    default: return undefined;
  }
}

function refusedRow(row: SetupRow, error: unknown): SetupRow {
  if (error instanceof AskillError) return { ...row, change: "refused", code: error.code, reason: error.message, next: error.next };
  const refusal = error instanceof EntryRefusal ? error : undefined;
  const code = refusal?.code ?? "io_error";
  const reason = refusal ? refusal.reason : `${(error as Error).message}; check permissions on ${row.root} and the skills home, then retry`;
  return { ...row, change: "refused", code, reason, next: rowNext({ ...row, code }) };
}

/**
 * askill's own record of the `active/<name>` links it created. A link is replaced or removed only
 * when it is still the symlink recorded here; anything else in `active/` belongs to someone else.
 */
/** The ledger, `{}` when absent. A corrupt ledger is refused rather than read as empty. */
export function activeLedger(home: string): Record<string, string> {
  const file = join(home, "active.json");
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !lstatSync(file, { throwIfNoEntry: false })) return {};
    throw new AskillError("invalid_active", `${file} cannot be read: ${(error as Error).message}`, `mv ${shellQuote(file)} ${shellQuote(`${file}.invalid`)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.values(value).every((v) => typeof v === "string")) {
    throw new AskillError("invalid_active", `${file} is not a { name: path } object`, `mv ${shellQuote(file)} ${shellQuote(`${file}.invalid`)}`);
  }
  return value as Record<string, string>;
}

function ownedActive(home: string, name: string, ledger: Record<string, string>): boolean | "absent" {
  const path = join(homePaths(home).active, name);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    throw error;
  }
  return stat.isSymbolicLink() && ledger[name] !== undefined && readlinkSync(path) === ledger[name];
}

export function activeForeign(home: string, name: string, ledger: Record<string, string>): AskillError | undefined {
  if (ownedActive(home, name, ledger) !== false) return undefined;
  const file = join(homePaths(home).active, name);
  return new AskillError("active-foreign", `${file} is not a link askill made; left as is`,
    `Inspect ${shellQuote(file)} and move it aside if askill should manage this skill, then retry`);
}

/** Caller must hold the setup lock. */
function writeActiveLedger(home: string, ledger: Record<string, string>): void {
  writeAtomic(join(home, "active.json"), JSON.stringify(ledger, null, 2) + "\n");
}

/**
 * One lock per skills home for a whole apply or undo: every receipt change and the `active/`
 * reconciliation that follows it happen together, so an overlapping run never sees a receipt
 * without its active link or the reverse.
 */
function withSetupLock<T>(home: string, work: () => T): T {
  ensureHome(home);
  return withLock(join(home, ".setup.lock"), work);
}

/** Apply a preview: link each planned skill through @staix/agent-hosts and refresh `active/<name>`. */
export function applySetup(preview: SetupPlan, home: string): SetupResult {
  if (!preview.plans.length) return { mode: "apply", rows: preview.rows.filter((row) => row.change === "refused") };
  return withSetupLock(home, () => applyLocked(preview, home));
}

function applyLocked(preview: SetupPlan, home: string): SetupResult {
  const rows = preview.rows.filter((row) => row.change === "refused");
  let ledger;
  try {
    ledger = activeLedger(home);
  } catch (error) {
    for (const { row } of preview.plans) rows.push(refusedRow(row, error));
    return { mode: "apply", rows };
  }
  const state = stateRoots(home);
  const env = preview.userHome === undefined ? process.env : { HOME: preview.userHome };
  const receipts = maruReceipts(home, env);
  for (const { row, plan, skill, givenRoot = row.root } of preview.plans) {
    const root = physical(row.root);
    const givenResolved = givenRoot === row.root ? root : physical(givenRoot);
    const refused = maruRow(row.host, row.root, root, env)
      ?? stateRootRow(row.host, givenRoot, givenResolved, state)
      ?? stateRootRow(row.host, row.root, root, state)
      ?? receipts.get(receiptKey(row));
    if (refused) {
      rows.push({ ...row, ...refused, name: row.name });
      continue;
    }
    try {
      const foreign = activeForeign(home, skill.name, ledger);
      if (foreign) throw foreign;
      ensureHome(homePaths(home).receipts);
      const result = applySkillEntry(plan);
      swapSymlink(join(homePaths(home).active, skill.name), skill.dir);
      ledger[skill.name] = skill.dir;
      writeActiveLedger(home, ledger);
      rows.push({ ...row, change: result.change });
    } catch (error) {
      rows.push(refusedRow(row, error));
    }
  }
  return { mode: "apply", rows };
}

/** `file` is the receipt's own path, so a recovery step can name exactly that file. */
interface ReceiptEntry {
  host: SkillHostId;
  name: string;
  targetPath: string;
  previousPath?: string;
  file: string;
}

const receiptFilename = (host: SkillHostId, name: string): string =>
  `skill-${createHash("sha256").update(JSON.stringify([host, name])).digest("hex")}.json`;

export function receiptRecovery(file: string): string {
  return `Restore ${shellQuote(file)} from a backup. If it cannot be restored, check the host link by hand before moving the receipt aside`;
}

/** Discover receipt identities and keep file-level errors separate from trusted entries. */
export function scanReceipts(home: string): { entries: ReceiptEntry[]; failures: Map<string, string> } {
  const dir = homePaths(home).receipts;
  const entries: ReceiptEntry[] = [];
  const failures = new Map<string, string>();
  if (!existsSync(dir)) return { entries, failures };
  for (const filename of readdirSync(dir).sort()) {
    if (!/^skill-[a-f0-9]{64}\.json$/.test(filename)) continue;
    const file = join(dir, filename);
    try {
      if (!lstatSync(file).isFile()) throw new Error("expected a regular receipt file");
      const value = JSON.parse(readFileSync(file, "utf8"));
      const target = value?.installed?.targetPath;
      if (!skillHosts().includes(value?.host) || typeof value.name !== "string"
        || !/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,127}|\.system)$/.test(value.name)
        || typeof target !== "string" || !isAbsolute(target) || resolve(target) !== target
        || basename(target) !== value.name || receiptFilename(value.host, value.name) !== filename) {
        throw new Error("invalid receipt shape or identity");
      }
      const previous = value.pending?.previous?.targetPath;
      entries.push({
        host: value.host,
        name: value.name,
        targetPath: target,
        previousPath: typeof previous === "string" ? previous : undefined,
        file,
      });
    } catch (error) {
      failures.set(file, (error as Error).message);
    }
  }
  return { entries, failures };
}

function inspectReceipts(home: string): ReturnType<typeof scanReceipts> {
  const { entries, failures } = scanReceipts(home);
  const receiptDir = homePaths(home).receipts;
  return {
    entries: entries.filter((receipt) => {
      try {
        classifySkillTarget({ targetPath: receipt.targetPath, host: receipt.host, receiptDir });
      } catch (error) {
        if ((error instanceof EntryRefusal && error.file === receipt.file)
          || (error as NodeJS.ErrnoException).path === receipt.file) {
          failures.set(receipt.file, (error as Error).message);
          return false;
        }
        // Target inspection can fail independently of the receipt. The caller reports that per host.
      }
      return true;
    }),
    failures,
  };
}

/** Skill receipts recorded under `receipts/`, for the given hosts. */
export function readReceipts(home: string, hosts: SkillHostId[] = skillHosts()): ReceiptEntry[] {
  return scanReceipts(home).entries.filter((receipt) => hosts.includes(receipt.host));
}

const receiptKey = ({ host, name }: Pick<ReceiptEntry, "host" | "name">): string => `${host}\0${name}`;

function maruReceiptRefusal(
  receipt: ReceiptEntry,
  env: Env,
): Pick<SetupRow, "change" | "code" | "reason" | "next"> | undefined {
  // agent-hosts validates that the pending temporary link shares the installed link's parent.
  // Recovery may also remove the pending previous link, which can have a different parent.
  for (const target of [receipt.targetPath, receipt.previousPath]) {
    if (target === undefined) continue;
    const root = physical(resolve(target, ".."));
    if (!insideMaru(root, env)) continue;
    return {
      change: "refused",
      code: "maru_root",
      reason: `${receipt.name} is recorded at ${root}, inside ~/.maru; askill cannot modify the link. Move that receipt aside to stop tracking it`,
      next: `mv ${shellQuote(receipt.file)} ${shellQuote(`${receipt.file}.maru`)}`,
    };
  }
  return undefined;
}

function maruReceipts(home: string, env: Env, hosts?: SkillHostId[]) {
  const refusals = new Map<string, NonNullable<ReturnType<typeof maruReceiptRefusal>>>();
  for (const receipt of readReceipts(home, hosts)) {
    const refusal = maruReceiptRefusal(receipt, env);
    if (refusal) refusals.set(receiptKey(receipt), refusal);
  }
  return refusals;
}

/**
 * Remove owned, unmodified links recorded in receipts. Foreign links, tool-marker directories
 * (`.vmem-skill.json`, `.ahub-skill.json`, ...) and unmanaged entries are refused by agent-hosts and stay.
 * `--root` follows the same rules as for apply: absolute, and one host only.
 */
export function undoSetup(options: Omit<SetupOptions, "catalog" | "retarget">): SetupResult {
  const hosts = selectHosts(options.target);
  const root = options.root === undefined ? undefined : checkRoot(options.root, hosts);
  if (root !== undefined) {
    const maru = maruRow(hosts[0]!, options.root!, root, options.env ?? process.env);
    if (maru) return { mode: "undo", rows: [maru] };
  }
  if (!existsSync(options.home)) return { mode: "undo", rows: [] };
  return withSetupLock(options.home, () => undoLocked(options, hosts, root));
}

function undoLocked(options: Omit<SetupOptions, "catalog" | "retarget">, hosts: SkillHostId[], root: string | undefined): SetupResult {
  const receiptDir = homePaths(options.home).receipts;
  const env = options.env ?? process.env;
  const ledger = activeLedger(options.home);
  const { entries, failures } = inspectReceipts(options.home);
  const rows: SetupRow[] = [...failures].map(([file, cause]) => ({
    host: hosts[0]!, name: "*", root: file, change: "refused", code: "invalid-receipt",
    reason: `${file} cannot be used: ${cause}`, next: receiptRecovery(file),
  }));
  const undone = new Set<ReceiptEntry>();
  const owned = new Set<string>();
  for (const receipt of entries) {
    if (!hosts.includes(receipt.host)) continue;
    if (options.skills && !options.skills.includes(receipt.name)) continue;
    const recorded = resolve(receipt.targetPath, "..");
    if (root !== undefined && root !== recorded) continue;
    const row: SetupRow = { host: receipt.host, name: receipt.name, root: recorded, change: "unchanged" };
    const maru = maruReceiptRefusal(receipt, env);
    if (maru) {
      rows.push({ ...row, ...maru });
      continue;
    }
    try {
      if (ownedActive(options.home, receipt.name, ledger) === true) owned.add(receipt.name);
      const result = undoSkillEntry({ host: receipt.host, root: recorded, name: receipt.name, receiptDir });
      rows.push({ ...row, change: result.change, code: result.code });
      undone.add(receipt);
    } catch (error) {
      rows.push(refusedRow(row, error));
    }
  }
  // Preserve active links while a valid or unreadable receipt may still track the skill.
  const remaining = new Set(entries.filter((receipt) => !undone.has(receipt)).map((receipt) => receipt.name));
  const drop = [...new Set([...undone].map((receipt) => receipt.name))].filter((name) =>
    !remaining.has(name) && !skillHosts().some((host) => failures.has(join(receiptDir, receiptFilename(host, name)))));
  if (drop.length) {
    for (const name of drop) {
      if (owned.has(name) && ownedActive(options.home, name, ledger) === true) rmSync(join(homePaths(options.home).active, name));
      delete ledger[name];
    }
    writeActiveLedger(options.home, ledger);
  }
  return { mode: "undo", rows };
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
