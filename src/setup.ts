import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  applySkillEntry, classifySkillTarget, EntryRefusal, planSkillEntry, resolveSkillRoots, SKILL_HOSTS, undoSkillEntry,
  type SkillEntryPlan, type SkillHostId,
} from "@staix/agent-hosts";
import type { CatalogSkill } from "./catalog.ts";
import { AskillError, checkState, ensureHome, homePaths, insideMaru, physical, shellQuote, swapSymlink, userHome, withStateWrite, writeAtomic, type Env } from "./home.ts";
import { missingSkill, type ActiveCatalog } from "./sources.ts";

/** Hosts askill knows of that @staix/agent-hosts does not list in SKILL_HOSTS yet. */
export const UNSUPPORTED_HOSTS = ["kimi", "jcode", "agy"] as const;

const SKILL_NAME = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,127}|\.system)$/;

export const skillHosts = (): SkillHostId[] => Object.keys(SKILL_HOSTS) as SkillHostId[];

/** Expand `<host|all>` to SKILL_HOSTS ids; refuse a known host agent-hosts does not support. */
export function selectHosts(target: string): SkillHostId[] {
  if (target === "all") return skillHosts();
  if (Object.hasOwn(SKILL_HOSTS, target)) return [target as SkillHostId];
  if ((UNSUPPORTED_HOSTS as readonly string[]).includes(target)) {
    throw new AskillError("unsupported_host", `@staix/agent-hosts has no skill root for "${target}" yet; use one of ${skillHosts().join(", ")}`);
  }
  throw new AskillError("usage", `Unknown host "${target}"; use one of ${[...skillHosts(), "all", "console"].join(", ")}`);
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
    next: `Point ${host}'s skill root outside ~/.maru, then retry the original setup operation`,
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
  return [...new Set(names)].map((name) => {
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
        ? { ...base, change: "refused", code: plan.code, reason: plan.reason, next: rowNext({ ...base, code: plan.code }) }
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

export function setupCommand(row: Pick<SetupRow, "host" | "name"> & { root?: string }): string {
  const root = row.root ? ` --root ${shellQuote(row.root)}` : "";
  return `askill setup ${row.host} --skills ${shellQuote(row.name)}${root}`;
}

/** Next step for a refused host row, keyed by the agent-hosts or askill refusal code. */
export function rowNext(row: Pick<SetupRow, "host" | "name" | "code"> & { root?: string }): string | undefined {
  const again = setupCommand(row);
  switch (row.code) {
    case "invalid-receipt": return "Restore the receipt from a backup. If it cannot be restored, check the host link by hand before moving the receipt aside";
    case "duplicate_source": return "askill list";
    case "skill-tool-marker": return undefined; // owned by its tool; nothing for askill to do
    case "changed-since-preview":
    case "file-changed":
    case "lock-held":
    case "lock_held": return `${again} --apply`;
    case "pending-operation": return "Finish the interrupted publication named in the refusal before retrying setup";
    case "profile-root-changed": return `${again} --retarget --apply`;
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
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.entries(value).every(([name, target]) => SKILL_NAME.test(name) && typeof target === "string")) {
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

// Internal seam for testing failures that agent-hosts reports after publishing a link.
export const setupWrites = { applySkillEntry, writeAtomic };

function writeActiveLedger(home: string, ledger: Record<string, string>): void {
  setupWrites.writeAtomic(join(home, "active.json"), JSON.stringify(ledger, null, 2) + "\n");
}

export interface LockOptions {
  /** Longest wait for a live lock holder before lock_held; default 600000 ms. */
  lockTimeoutMs?: number;
}

function withSetupLock<T>(home: string, env: Env, work: () => T, lock: LockOptions = {}): T {
  return withStateWrite(home, env, join(home, ".setup.lock"), work, lock.lockTimeoutMs);
}

/** Apply a preview under the setup lock. */
export function applySetup(preview: SetupPlan, home: string, lock: LockOptions = {}): SetupResult {
  const env = preview.userHome === undefined ? process.env : { HOME: preview.userHome };
  checkState(home, env);
  if (!preview.plans.length) return { mode: "apply", rows: preview.rows.filter((row) => row.change === "refused") };
  return withSetupLock(home, env, () => applyLocked(preview, home, env), lock);
}

function applyLocked(preview: SetupPlan, home: string, env: Env): SetupResult {
  const rows = preview.rows.filter((row) => row.change === "refused");
  let ledger: Record<string, string>;
  try {
    ledger = activeLedger(home);
  } catch (error) {
    for (const { row } of preview.plans) rows.push(refusedRow(row, error));
    return { mode: "apply", rows };
  }
  let changed = false;
  for (const { row, plan, skill, givenRoot = row.root } of preview.plans) {
    try {
      checkState(home, env);
    } catch (error) {
      if (!changed) throw error;
      rows.push(refusedRow(row, error));
      continue;
    }
    const receiptFile = join(homePaths(home).receipts, receiptFilename(row.host, row.name));
    const guardRoot = () => {
      const state = stateRoots(home);
      const root = physical(row.root);
      const givenResolved = givenRoot === row.root ? root : physical(givenRoot);
      return maruRow(row.host, row.root, root, env)
        ?? stateRootRow(row.host, givenRoot, givenResolved, state)
        ?? stateRootRow(row.host, row.root, root, state)
        ?? recordedMaruRefusal(receiptFile, env);
    };
    const refused = guardRoot();
    if (refused) {
      rows.push({ ...row, ...refused, name: row.name });
      continue;
    }
    if (plan.change === "refused") {
      rows.push(refusedRow(row, new EntryRefusal(plan.code, plan.reason)));
      continue;
    }
    if (!SKILL_NAME.test(skill.name) || row.name !== skill.name
      || plan.options.host !== row.host || plan.options.name !== skill.name
      || plan.options.root !== row.root || plan.options.sourcePath !== skill.dir
      || plan.options.receiptDir !== homePaths(home).receipts) {
      rows.push({ ...row, change: "refused", code: "invalid_preview",
        reason: `The preview for ${row.host}/${row.name} does not match the skill, host root or receipts directory for this apply`,
        next: "Create a new setup preview with the intended skills home and host root, then apply it" });
      continue;
    }
    const link = join(homePaths(home).active, skill.name);
    const command = setupCommand(row);
    const previousLedger = ledger;
    let previousLink: string | undefined;
    let publishedLink = false;
    let publishedLedger = false;
    let hostAttempted = false;
    let previousHost: ReturnType<typeof pathIdentity>;
    let previousReceipt: Buffer | undefined;
    try {
      const foreign = activeForeign(home, skill.name, ledger);
      if (foreign) throw foreign;
      if (ownedActive(home, skill.name, ledger) === true) previousLink = readlinkSync(link);
      previousHost = pathIdentity(plan.targetPath);
      previousReceipt = receiptBytes(receiptFile);
      ensureHome(homePaths(home).receipts);
      if (previousLink !== skill.dir) {
        swapSymlink(link, skill.dir);
        publishedLink = true;
      }
      if (!Object.hasOwn(ledger, skill.name) || ledger[skill.name] !== skill.dir) {
        const next = { ...ledger, [skill.name]: skill.dir };
        writeActiveLedger(home, next);
        ledger = next;
        publishedLedger = true;
      }
      checkState(home, env);
      const blocked = guardRoot();
      if (blocked) throw new AskillError(blocked.code!, blocked.reason!, blocked.next);
      hostAttempted = true;
      const result = setupWrites.applySkillEntry(plan);
      changed = true;
      rows.push({ ...row, change: result.change });
    } catch (error) {
      const failure = refusedRow(row, error);
      const retarget = plan.options.retarget || failure.code === "profile-root-changed";
      const retry = `${command}${retarget ? " --retarget" : ""} --apply`;
      // agent-hosts can refuse after renaming the link, leaving its recovery receipt in place.
      let recoveringHost = hostAttempted;
      try {
        if (hostAttempted && (pathIdentity(plan.targetPath) !== previousHost || !receiptUnchanged(receiptFile, previousReceipt))) {
          const target = classifySkillTarget({ targetPath: plan.targetPath, host: row.host, receiptDir: homePaths(home).receipts });
          if (target.kind !== "owned-symlink" || physical(resolve(row.root, target.link)) !== physical(skill.dir)) {
            throw new Error(`${plan.targetPath} could not be verified as an owned link to the requested source`);
          }
          changed = true;
          rows.push({ ...failure, reason: `${failure.reason}; the new host link and matching active state are in place`, next: retry });
          continue;
        }
        recoveringHost = false;
        if (publishedLink || publishedLedger) checkState(home, env);
        if (publishedLink) {
          if (readlinkSync(link) !== skill.dir) throw new Error(`${link} changed while applying`);
          if (previousLink === undefined) rmSync(link);
          else swapSymlink(link, previousLink);
        }
        if (publishedLedger) {
          writeActiveLedger(home, previousLedger);
          ledger = previousLedger;
        }
        const next = (error instanceof AskillError && failure.code !== "lock_held")
          || failure.code === "invalid-receipt" || failure.code === "pending-operation"
          ? failure.next
          : retry;
        const guidance = failure.code === "lock_held" && failure.next ? `${failure.next}. Then retry: ${retry}` : next;
        rows.push({ ...failure, next: guidance });
      } catch (recovery) {
        changed = true;
        const detail = recoveringHost ? "host and receipt could not be verified; active state was kept" : "active state could not be fully restored";
        const restore = recoveringHost
          ? "Verify the host link and receipt first, then make the active link and ledger agree with the verified installation"
          : `Restore ${link} to ${previousLink ?? "absent"} and its active.json entry to ${Object.hasOwn(previousLedger, row.name) ? previousLedger[row.name] : "absent"}`;
        rows.push({ ...failure, reason: `${failure.reason}; ${detail}: ${(recovery as Error).message}. Inspect ${link}, active.json, and ${receiptFile}`,
          next: `Restore safe state paths and permissions. ${restore}. Then retry: ${retry}` });
      }
    }
  }
  return { mode: "apply", rows };
}

function pathIdentity(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  return JSON.stringify([stat.dev, stat.ino, stat.birthtimeMs, stat.isSymbolicLink() ? readlinkSync(path) : null]);
}

/** Receipt recovery can atomically republish the original bytes with a new inode. */
function receiptUnchanged(file: string, before: Buffer | undefined): boolean {
  const after = receiptBytes(file);
  return before === undefined ? after === undefined : after?.equals(before) === true;
}

function receiptBytes(file: string): Buffer | undefined {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${file} is not a regular receipt file`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** `file` is the receipt's own path, so a recovery step can name exactly that file. */
interface ReceiptEntry {
  host: SkillHostId;
  name: string;
  targetPath: string;
  previousPath?: string;
  file: string;
}

export const receiptFilename = (host: SkillHostId, name: string): string =>
  `skill-${createHash("sha256").update(JSON.stringify([host, name])).digest("hex")}.json`;

export function receiptRecovery(file: string): string {
  return `Restore ${shellQuote(file)} from a backup. If it cannot be restored, check the host link by hand before moving the receipt aside`;
}

function readReceiptEntry(file: string): ReceiptEntry {
  if (!lstatSync(file).isFile()) throw new Error("expected a regular receipt file");
  const value = JSON.parse(readFileSync(file, "utf8"));
  const target = value?.installed?.targetPath;
  if (!skillHosts().includes(value?.host) || typeof value.name !== "string"
    || !SKILL_NAME.test(value.name)
    || typeof target !== "string" || !isAbsolute(target) || resolve(target) !== target
    || basename(target) !== value.name || receiptFilename(value.host, value.name) !== basename(file)) {
    throw new Error("invalid receipt shape or identity");
  }
  const previous = value.pending?.previous?.targetPath;
  return {
    host: value.host,
    name: value.name,
    targetPath: target,
    previousPath: typeof previous === "string" ? previous : undefined,
    file,
  };
}

/** Discover receipt identities and keep file-level errors separate from trusted entries. */
export function scanReceipts(home: string): { entries: ReceiptEntry[]; failures: Map<string, string> } {
  const dir = homePaths(home).receipts;
  const entries: ReceiptEntry[] = [];
  const failures = new Map<string, string>();
  let files;
  try {
    files = readdirSync(dir).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !lstatSync(dir, { throwIfNoEntry: false })) return { entries, failures };
    throw error;
  }
  for (const filename of files) {
    if (!/^skill-[a-f0-9]{64}\.json$/.test(filename)) continue;
    const file = join(dir, filename);
    try {
      entries.push(readReceiptEntry(file));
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

function recordedMaruRefusal(file: string, env: Env): ReturnType<typeof maruReceiptRefusal> {
  let entry;
  try {
    entry = readReceiptEntry(file);
  } catch {
    // agent-hosts validates the receipt before using any of its paths.
    return undefined;
  }
  return maruReceiptRefusal(entry, env);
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
export function undoSetup(options: Omit<SetupOptions, "catalog" | "retarget">, lock: LockOptions = {}): SetupResult {
  const hosts = selectHosts(options.target);
  const root = options.root === undefined ? undefined : checkRoot(options.root, hosts);
  if (root !== undefined) {
    const maru = maruRow(hosts[0]!, options.root!, root, options.env ?? process.env);
    if (maru) return { mode: "undo", rows: [maru] };
  }
  const env = options.env ?? process.env;
  checkState(options.home, env);
  if (!existsSync(options.home)) return { mode: "undo", rows: [] };
  return withSetupLock(options.home, env, () => undoLocked(options, hosts, root), lock);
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
  const undone = new Set<string>();
  let changed = false;
  for (const receipt of entries) {
    if (!hosts.includes(receipt.host)) continue;
    if (options.skills && !options.skills.includes(receipt.name)) continue;
    const recorded = resolve(receipt.targetPath, "..");
    if (root !== undefined && root !== recorded) continue;
    const row: SetupRow = { host: receipt.host, name: receipt.name, root: recorded, change: "unchanged" };
    const maru = recordedMaruRefusal(receipt.file, env);
    if (maru) {
      rows.push({ ...row, ...maru });
      continue;
    }
    try {
      checkState(options.home, env);
      const result = undoSkillEntry({ host: receipt.host, root: recorded, name: receipt.name, receiptDir });
      rows.push({ ...row, change: result.change, code: result.code });
      changed = true;
      undone.add(receipt.name);
    } catch (error) {
      if (!changed && error instanceof AskillError && error.code === "maru_root") throw error;
      const failure = refusedRow(row, error);
      const retry = `${setupCommand(row)} --undo`;
      const guidance = error instanceof AskillError || failure.code === "invalid-receipt" ? failure.next : undefined;
      rows.push({ ...failure, next: guidance ? `${guidance}. Then retry: ${retry}` : retry });
    }
  }
  const names = root === undefined ? Object.keys(ledger) : [...undone];
  for (const name of names) {
    if (options.skills && !options.skills.includes(name)) continue;
    if (!Object.hasOwn(ledger, name)) continue;
    const link = join(homePaths(options.home).active, name);
    const row: SetupRow = { host: hosts[0]!, name, root: link, change: "removed" };
    try {
      checkState(options.home, env);
      const remaining = scanReceipts(options.home);
      if (remaining.entries.some((entry) => entry.name === name)
        || skillHosts().some((host) => remaining.failures.has(join(receiptDir, receiptFilename(host, name))))) continue;
      const ownership = ownedActive(options.home, name, ledger);
      if (ownership === false) continue;
      if (ownership === true) rmSync(link);
      const next = { ...ledger };
      delete next[name];
      writeActiveLedger(options.home, next);
      delete ledger[name];
      changed = true;
      if (!undone.has(name)) rows.push(row);
    } catch (error) {
      if (!changed && error instanceof AskillError && error.code === "maru_root") throw error;
      const failure = refusedRow(row, error);
      rows.push({ ...failure, reason: `Could not finish cleanup of ${link} and active.json: ${failure.reason}`,
        next: `${failure.next && failure.code === "maru_root" ? failure.next + ". Then run " : "Restore access to the state directories and retry: "}askill setup all --skills ${shellQuote(name)} --undo` });
    }
  }
  return { mode: "undo", rows };
}

export interface ActiveLink { name: string; target: string; broken: boolean }

export function readActive(home: string): ActiveLink[] {
  const active = homePaths(home).active;
  if (!existsSync(active)) return [];
  return readdirSync(active).sort().filter((name) => name === ".system" || !name.startsWith(".")).map((name) => {
    const path = join(active, name);
    const target = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : path;
    return { name, target, broken: !existsSync(path) };
  });
}

export { classifySkillTarget };
