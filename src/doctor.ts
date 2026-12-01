import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifySkillTarget, EntryRefusal, resolveSkillRoots, type SkillHostId } from "@staix/agent-hosts";
import { checkEnv } from "./env.ts";
import { AskillError, homePaths, physical, shellQuote, userHome, type Env } from "./home.ts";
import { activeForeign, activeLedger, maruRow, readActive, receiptFilename, receiptRecovery, scanReceipts, setupCommand, skillHosts } from "./setup.ts";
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

  const known = new Set(catalog?.skills.map((skill) => skill.name) ?? []);
  let ledger: ReturnType<typeof activeLedger> | undefined;
  try {
    ledger = activeLedger(home);
  } catch (error) {
    add({ id: "active-ledger", level: "fail", message: (error as Error).message, next: (error as AskillError).next });
  }
  // Each receipt and each host root is checked on its own, so one refusal never hides the other checks.
  const receiptDir = homePaths(home).receipts;
  let inspection: ReturnType<typeof scanReceipts> | undefined;
  try {
    inspection = scanReceipts(home);
    for (const [file, cause] of inspection.failures) {
      add({ id: `receipt:${file}`, level: "fail", message: `invalid-receipt: ${file} cannot be used: ${cause}`, next: receiptRecovery(file) });
    }
  } catch (error) {
    add({ id: "receipts", level: "fail", message: `${receiptDir} cannot be read: ${(error as Error).message}`, next: "Restore read access to the receipts directory, then run askill doctor" });
  }
  const repair = (receipt: NonNullable<typeof inspection>["entries"][number], mode: "apply" | "undo") =>
    `${setupCommand({ ...receipt, root: join(receipt.targetPath, "..") })} --${mode}`;

  let active: ReturnType<typeof readActive> | undefined;
  const owned = new Set<string>();
  try {
    active = readActive(home);
    for (const link of active) {
      const foreign = ledger && activeForeign(home, link.name, ledger);
      if (foreign) {
        add({ id: `active:${link.name}`, level: "fail", message: `${foreign.code}: ${foreign.message}`, next: foreign.next });
        continue;
      }
      if (ledger) owned.add(link.name);
    }
  } catch (error) {
    add({ id: "active", level: "fail", message: `${homePaths(home).active} cannot be read: ${(error as Error).message}`, next: "askill doctor" });
  }

  const names = new Set(active?.map((link) => link.name));
  const receiptNames = new Set(inspection?.entries.map((receipt) => receipt.name));
  const unreadableReceipt = (name: string) =>
    skillHosts().some((host) => inspection?.failures.has(join(receiptDir, receiptFilename(host, name))));
  for (const name of owned) {
    if (!inspection || receiptNames.has(name) || unreadableReceipt(name)) continue;
    add({ id: `active-orphan:${name}`, level: "fail", message: `active/${name} is owned by askill and has no host receipt`,
      next: `askill setup all --skills ${shellQuote(name)} --undo` });
  }
  const repairs = new Map<string, Array<{ host: SkillHostId; target: string; next: string }>>();
  for (const receipt of inspection?.entries ?? []) {
    const id = `receipt:${receipt.host}:${receipt.name}`;
    const undo = repair(receipt, "undo");
    const relink = known.has(receipt.name) ? repair(receipt, "apply") : undo;
    let kind: string;
    try {
      kind = classifySkillTarget({ targetPath: receipt.targetPath, host: receipt.host, receiptDir }).kind;
    } catch (error) {
      const code = error instanceof EntryRefusal ? error.code : "io_error";
      const reason = error instanceof EntryRefusal ? error.reason : (error as Error).message;
      const next = error instanceof EntryRefusal && error.file === receipt.file
        ? receiptRecovery(receipt.file)
        : undo;
      add({ id, level: "fail", message: `${code}: ${reason}`, next });
      continue;
    }
    const next = kind === "absent" || kind === "owned-symlink"
      ? relink
      : `Inspect ${shellQuote(receipt.targetPath)} and move the foreign entry only if safe. Then run: ${relink}`;
    if (known.has(receipt.name)) {
      const hints = repairs.get(receipt.name) ?? [];
      hints.push({ host: receipt.host, target: receipt.targetPath, next });
      repairs.set(receipt.name, hints);
    }
    if (active && !names.has(receipt.name)) {
      add({ id: `active-missing:${receipt.host}:${receipt.name}`, level: "fail",
        message: `${receipt.file} records a host installation with no active/${receipt.name}`, next });
    }
    if (kind !== "owned-symlink") {
      add({ id, level: "warn", message: `${receipt.targetPath} is ${kind}, not the link askill recorded`, next });
    } else if (!existsSync(receipt.targetPath)) {
      add({ id, level: "fail", message: `${receipt.targetPath} is a dangling link`, next });
    }
  }
  for (const link of active ?? []) {
    if (!link.broken || (ledger && !owned.has(link.name))) continue;
    const hints = repairs.get(link.name) ?? [];
    const id = `active:${link.name}`;
    const message = `active/${link.name} points at missing ${link.target}`;
    if (!hints.length) {
      const next = !ledger || !inspection || unreadableReceipt(link.name) || (known.has(link.name) && receiptNames.has(link.name))
        ? "Repair the state files reported above, then run askill doctor"
        : `askill setup all --skills ${shellQuote(link.name)} --undo`;
      add({ id, level: "fail", message, next });
    }
    for (const [index, hint] of hints.entries()) {
      add({ id: index ? `${id}:${hint.host}` : id, level: "fail",
        message: `${message}; recorded for ${hint.host} at ${hint.target}`, next: hint.next });
    }
  }
  // Sibling tools own their skill directories through a marker; report them so nobody deletes them.
  const markers: string[] = [];
  let roots: ReturnType<typeof resolveSkillRoots> = { roots: {}, redirects: [], refusals: [] };
  try {
    roots = resolveSkillRoots({ env, home: userHome(env), hosts: skillHosts(), scopes: ["user"] });
  } catch (error) {
    add({ id: "roots", level: "fail", message: `host skill roots cannot be resolved: ${(error as Error).message}` });
  }
  for (const refusal of roots.refusals) {
    add({ id: `root:${refusal.host}`, level: "warn", message: `${refusal.code}: ${refusal.reason}` });
  }
  for (const [host, list] of Object.entries(roots.roots) as [SkillHostId, string[]][]) {
    const skillRoot = list[0];
    if (!skillRoot) continue;
    const real = physical(skillRoot);
    const maru = maruRow(host, skillRoot, real, env);
    if (maru) {
      add({ id: `root:${host}`, level: "warn", message: `maru_root: ${maru.reason}`, next: maru.next });
      continue;
    }
    const resolved: DoctorCheck = { id: `root:${host}`, level: "ok", message: `user skill root ${skillRoot}` };
    let entries: string[];
    try {
      if (!existsSync(skillRoot)) {
        add(resolved);
        continue;
      }
      entries = readdirSync(skillRoot);
    } catch (error) {
      add({ id: `root:${host}`, level: "warn", message: `${skillRoot} cannot be read: ${(error as Error).message}`, next: `Restore read access to ${shellQuote(skillRoot)}, then run askill doctor` });
      continue;
    }
    let refused: string | undefined;
    for (const entry of entries) {
      try {
        // hwp installs its skill itself without an agent-hosts marker; treat its entry as tool-owned.
        if (entry === "hwp") {
          markers.push(`${host}/hwp (hwp)`);
          continue;
        }
        const kind = classifySkillTarget({ targetPath: join(skillRoot, entry) });
        if (kind.kind === "tool-marker") markers.push(`${host}/${entry} (${kind.marker})`);
      } catch (error) {
        // A redirected root (for example a symlinked ~/.claude) refuses every entry the same way; report it once.
        refused ??= error instanceof EntryRefusal ? `${error.code}: ${error.reason}` : (error as Error).message;
      }
    }
    if (refused) {
      add({ id: `root:${host}`, level: "warn", message: `${skillRoot} is reached through a link (${refused}); askill links skills only at the physical path`, next: `Point ${host}'s skill root at ${shellQuote(real)}, then run askill doctor` });
    } else {
      add(resolved);
    }
  }
  if (markers.length) add({ id: "markers", level: "ok", message: `tool-owned skills left untouched: ${markers.join(", ")}` });

  try {
    for (const source of sourceDirty(home)) {
      if (source.error) add({ id: `dirty:${source.id}`, level: "warn", message: `source "${source.id}" at ${source.path}: ${source.error}`, next: "askill source dirty --json" });
      else if (source.dirty) add({ id: `dirty:${source.id}`, level: "warn", message: `source "${source.id}" has ${source.changes.length} uncommitted change(s) in ${source.path}`, next: `askill source dirty --json` });
    }
  } catch (error) {
    add({ id: "sources", level: "fail", message: (error as Error).message });
  }

  let requires: Record<string, string> = {};
  try {
    requires = (JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { requires?: Record<string, string> }).requires ?? {};
  } catch (error) {
    add({ id: "requires", level: "fail", message: `${join(root, "manifest.json")} cannot be read: ${(error as Error).message}`, next: "reinstall @staix/agent-skills" });
  }
  if (requires.vmem) {
    const version = (options.vmemVersion ?? installedVmem)();
    if (version === null) add({ id: "vmem", level: "warn", message: `vmem is not installed; vault skills need vmem ${requires.vmem}` });
    else if (!meetsFloor(version, requires.vmem)) add({ id: "vmem", level: "fail", message: `vmem ${version} is below the required ${requires.vmem}; upgrade vmem` });
    else add({ id: "vmem", level: "ok", message: `vmem ${version} meets ${requires.vmem}` });
  }

  const status = checkEnv(join(root, "envs", "default"), home);
  if (status.state === "ready") add({ id: "env", level: "ok", message: `shared env ${status.hash} is current` });
  else add({ id: "env", level: "warn", message: `shared env is ${status.state} (want ${status.hash}, current ${status.current ?? "none"})`, next: "askill env sync --apply" });

  // Legacy Maru skills are read, never written. Owner-approved wording (#179 Decisions).
  const legacy = join(userHome(env), ".maru", "skills");
  if (existsSync(legacy)) {
    add({ id: "legacy", level: "warn", message: `legacy Maru skills found at ${legacy}; askill reads them only and never changes them. To keep a custom skill from there, register its folder with askill source add <id> <folder> --tier local --apply` });
  }

  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const check of checks) counts[check.level]++;
  return { checks, counts };
}
