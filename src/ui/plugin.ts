// acon console plugin for askill (api 1). Runs inside the console process; data only, no writes
// outside the two confirmed sync actions.
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ActionResult, ConsoleContext, ConsolePanelManifest, ConsolePlugin, ConsoleProvider, InboxItem } from "@staix/agent-console/contract";
import { name, version } from "../../package.json";
import { runDoctor } from "../doctor.ts";
import { checkEnv } from "../env.ts";
import { AskillError, homePaths, shellQuote, skillsHome } from "../home.ts";
import { packageRoot } from "../package-root.ts";
import { applySetup, planSetup, readActive, readReceipts, rowNext, setupCommand, skillHosts, undoSetup, type SetupRow } from "../setup.ts";
import { activeCatalog, loadSources, sourceDirty } from "../sources.ts";

const asset = (file: string) => Bun.file(new URL(file, import.meta.url)).text();

export const manifest: ConsolePanelManifest = {
  api: 1,
  tool: "askill",
  version,
  title: "Skills",
  icon: "tools",
  panels: [
    { id: "overview", title: "Overview", order: 0 },
    { id: "catalog", title: "Catalog", order: 1 },
    { id: "sources", title: "Sources", order: 2 },
    { id: "sync", title: "Sync", order: 3 },
  ],
  pollMs: 15_000,
  capabilities: { actions: ["sync.apply", "sync.undo"], confirm: true, inbox: true },
};

/** An ISO time that only changes when the thing it describes changes: the entry's own mtime. */
function stableAt(path: string, fallback: string): string {
  try {
    return new Date(lstatSync(path).mtimeMs).toISOString();
  } catch {
    return fallback;
  }
}

const EPOCH = new Date(0).toISOString();

function parseSkills(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new AskillError("usage", "skills must be a list of skill names");
  return value as string[];
}

/** Exact host/name pairs, as offered by a sync.apply result for its undo. */
function parsePairs(value: unknown): Array<{ host: string; name: string }> | undefined {
  if (value === undefined) return undefined;
  const ok = Array.isArray(value) && value.every((item) => item && typeof item === "object" && typeof (item as { host?: unknown }).host === "string" && typeof (item as { name?: unknown }).name === "string");
  if (!ok) throw new AskillError("usage", "pairs must be a list of {host, name}");
  return (value as Array<{ host: string; name: string }>).map(({ host, name }) => ({ host, name }));
}

/** An error message with its next step, so a maru_root or lock_held refusal is never shown bare. */
function explain(error: unknown): string {
  const next = error instanceof AskillError ? error.next : undefined;
  return next ? `${(error as Error).message}. Next: ${next}` : (error as Error).message;
}

/** Console writes give up on a busy setup lock quickly and report lock_held instead of blocking the console. */
export const CONSOLE_LOCK_TIMEOUT_MS = 2_000;

/** A refused row as the panel shows it: what, why, and the next step. */
function refusal(row: SetupRow) {
  const next = row.next ?? rowNext(row) ?? (row.name === "*" ? "askill doctor" : undefined) ?? `inspect ${join(row.root, row.name)}; askill left it as is`;
  return { host: row.host, name: row.name, code: row.code ?? "refused", reason: row.reason ?? row.code ?? "refused", next };
}

/** Outcome of a write: an error when nothing succeeded, else what changed plus every refusal. */
function outcome(done: string, succeeded: number, refused: SetupRow[], rows: SetupRow[], extra: Record<string, unknown> = {}): ActionResult {
  const reasons = refused.map(refusal);
  const why = reasons.map((r) => `${r.host}: ${r.name}: ${r.reason} (next: ${r.next})`).join("; ");
  if (succeeded === 0 && reasons.length) return { ok: false, error: `${reasons.length} refused, nothing changed. ${why}` };
  return { ok: true, message: reasons.length ? `${done}; ${reasons.length} refused: ${why}` : done, rows, refused: reasons, ...extra };
}

function hostOf(value: unknown): string {
  if (typeof value !== "string" || !value) throw new AskillError("usage", "host is required: a host name or all");
  return value;
}

const fingerprintOf = (kind: string, host: string, rows: SetupRow[]) =>
  createHash("sha256").update(JSON.stringify([kind, host, rows.map((row) => [row.host, row.name, row.root, row.source ?? "", row.change, row.code ?? ""])])).digest("hex");

const line = (row: SetupRow) => `${row.host}: ${row.name} ${row.change}${row.source ? ` from ${row.source}` : ""}${row.code ? ` (${row.code})` : ""}`;

/**
 * Build the plugin. `env` selects the host skill roots (HOME, CLAUDE_CONFIG_DIR, ...); the console
 * process environment by default. Tests pass a sandbox so no real host root is read or written.
 */
export function createPlugin(env: Readonly<Record<string, string | undefined>> = process.env): ConsolePlugin {
  return { manifest, open: (ctx) => openProvider(ctx, env) };
}

async function openProvider(ctx: ConsoleContext, env: Readonly<Record<string, string | undefined>>): Promise<ConsoleProvider> {
    // Resolve the skills home on every call (the console is long-lived and links can change), through
    // skillsHome so the ~/.maru guard and the relative-path refusal apply here as on the CLI.
    const skillsEnv = { ...env, AGENTHUB_HOME: ctx.home };
    const homeNow = () => skillsHome(skillsEnv);
    const root = packageRoot();
    const assets = { js: await asset("./panel.js"), css: await asset("./panel.css") };

    function inbox(home: string): InboxItem[] {
      const items: InboxItem[] = [];
      const sourcesAt = stableAt(homePaths(home).sources, EPOCH);
      let catalog;
      try {
        catalog = activeCatalog(root, home);
      } catch (error) {
        items.push({
          id: "askill:catalog", group: "alert", kind: "catalog_error", title: "Skill catalog cannot be read",
          detail: explain(error), at: sourcesAt, chip: { text: "error", tone: "err" }, verbs: [], link: { panel: "overview" },
        });
        return items;
      }
      for (const [skill, owners] of catalog.duplicates) {
        items.push({
          id: `askill:duplicate:${skill}`, group: "alert", kind: "duplicate_source", title: `Skill "${skill}" has more than one owner`,
          detail: `Provided by ${owners.join(", ")}. Setup refuses it until one source is removed with askill source remove.`,
          at: sourcesAt, chip: { text: "blocked", tone: "warn" }, verbs: [], link: { panel: "sources" },
        });
      }
      const known = new Set(catalog.skills.map((skill) => skill.name));
      const receipts = readReceipts(home);
      for (const link of readActive(home)) {
        if (!link.broken) continue;
        // --undo has no preview, so the hint is scoped to this one skill; --apply only while it is still in the catalog.
        const quoted = shellQuote(link.name);
        const owners = receipts.filter((receipt) => receipt.name === link.name);
        const relink = owners.length
          ? owners.map((receipt) => `${setupCommand({ host: receipt.host, name: link.name, root: dirname(receipt.targetPath) })} --apply`).join(" and ")
          : `askill setup all --skills ${quoted} --apply (this links it on every supported host)`;
        const fix = known.has(link.name)
          ? `Run ${relink} to relink it, or askill setup all --skills ${quoted} --undo to unlink it.`
          : `Run askill setup all --skills ${quoted} --undo to unlink it.`;
        items.push({
          id: `askill:active:${link.name}`, group: "alert", kind: "broken_active", title: `active/${link.name} points at a missing folder`,
          detail: `${link.target} no longer exists. ${fix}`,
          at: stableAt(join(homePaths(home).active, link.name), EPOCH), chip: { text: "broken", tone: "err" }, verbs: [], link: { panel: "sync" },
        });
      }
      const status = checkEnv(join(root, "envs", "default"), home);
      if (status.state === "drift" || status.state === "broken") {
        items.push({
          id: `askill:env:${status.hash}`, group: "alert", kind: "env_drift", title: `Shared skill environment is ${status.state}`,
          detail: `Want ${status.hash}, current ${status.current ?? "none"}. Run askill env sync --apply.`,
          at: stableAt(homePaths(home).envCurrent, EPOCH), chip: { text: status.state, tone: "warn" }, verbs: [], link: { panel: "overview" },
        });
      }
      return items;
    }

    async function snapshot(input: { after: number; panel: string } & Record<string, unknown>): Promise<Record<string, unknown>> {
      try {
        const home = homeNow();
        switch (input.panel) {
          case "inbox":
            return { items: inbox(home) };
          case "overview": {
            const doctor = runDoctor({ root, home, env });
            const catalog = activeCatalog(root, home);
            const bySource: Record<string, number> = {};
            for (const skill of catalog.skills) bySource[skill.source] = (bySource[skill.source] ?? 0) + 1;
            const byHost: Record<string, number> = Object.fromEntries(skillHosts().map((host) => [host, 0]));
            for (const receipt of readReceipts(home)) byHost[receipt.host] = (byHost[receipt.host] ?? 0) + 1;
            return { tool: name, version, skills: catalog.skills.length, bySource, byHost, env: checkEnv(join(root, "envs", "default"), home), checks: doctor.checks, counts: doctor.counts };
          }
          case "catalog": {
            const catalog = activeCatalog(root, home);
            const exposure = new Map<string, string[]>();
            for (const receipt of readReceipts(home)) exposure.set(receipt.name, [...(exposure.get(receipt.name) ?? []), receipt.host]);
            return {
              skills: catalog.skills.map((skill) => ({
                name: skill.name, description: skill.description, source: skill.source, tier: skill.tier, tags: skill.tags,
                installable: skill.installable, ...(skill.reason ? { reason: skill.reason } : {}), hosts: exposure.get(skill.name) ?? [],
              })),
              errors: catalog.errors,
            };
          }
          case "sources":
            return { sources: loadSources(home), dirty: sourceDirty(home) };
          case "sync": {
            const host = typeof input.host === "string" ? input.host : "all";
            const preview = planSetup({ target: host, catalog: activeCatalog(root, home), home, env });
            return { host, hosts: [...skillHosts(), "all"], rows: preview.rows };
          }
          default:
            return { error: `Unknown panel "${input.panel}"` };
        }
      } catch (error) {
        // An inbox snapshot must keep its shape; the refusal shows as one alert.
        if (input.panel === "inbox") {
          return { items: [{ id: "askill:home", group: "alert", kind: (error as AskillError).code ?? "error", title: "askill state home is refused",
            detail: explain(error), at: EPOCH, chip: { text: "error", tone: "err" }, verbs: [], link: { panel: "overview" } }] };
        }
        return { error: explain(error) };
      }
    }

    async function action(input: { action: string; confirmed?: true; fingerprint?: string } & Record<string, unknown>): Promise<ActionResult> {
      try {
        const home = homeNow();
        switch (input.action) {
          case "sync.apply": {
            const host = hostOf(input.host);
            const skills = parseSkills(input.skills);
            const preview = planSetup({ target: host, catalog: activeCatalog(root, home), home, env, skills });
            const fingerprint = fingerprintOf("apply", host, preview.rows);
            const pending = preview.plans.filter(({ row }) => row.change !== "unchanged");
            if (input.confirmed !== true || input.fingerprint !== fingerprint) {
              return {
                ok: false, needsConfirm: true, fingerprint, verb: "Link skills",
                preview: pending.length ? pending.map(({ row }) => line(row)) : ["Nothing to link; every selected skill is already in place."],
                changes: pending.map(({ row }) => ({ op: row.change === "add" ? "create" : "modify", target: join(row.root, row.name) })),
                warnings: preview.rows.filter((row) => row.change === "refused").map((row) => `${line(row)}: ${row.reason ?? ""}`),
              };
            }
            const result = applySetup(preview, home, { lockTimeoutMs: CONSOLE_LOCK_TIMEOUT_MS });
            const refused = result.rows.filter((row) => row.change === "refused" || row.code === "active-foreign");
            // Undo covers only links this apply created; replaced links cannot be restored by undo.
            const added = result.rows.filter((row) => row.change === "add").map((row) => ({ host: row.host, name: row.name }));
            const linked = result.rows.filter((row) => row.change !== "refused" && row.change !== "unchanged").length;
            const unchanged = result.rows.filter((row) => row.change === "unchanged").length;
            return outcome(`${linked} linked, ${unchanged} unchanged`, linked + unchanged, refused, result.rows,
              added.length ? { undo: { action: "sync.undo", host, pairs: added } } : {});
          }
          case "sync.undo": {
            const host = hostOf(input.host);
            const skills = parseSkills(input.skills);
            const pairs = parsePairs(input.pairs);
            const owned = readReceipts(home).filter((receipt) => (host === "all" || receipt.host === host) && (!skills || skills.includes(receipt.name))
              && (!pairs || pairs.some((pair) => pair.host === receipt.host && pair.name === receipt.name)));
            const rows = owned.map((receipt): SetupRow => ({ host: receipt.host, name: receipt.name, root: join(receipt.targetPath, ".."), change: "remove" }));
            const fingerprint = fingerprintOf(pairs ? "undo-pairs" : "undo", host, rows);
            if (input.confirmed !== true || input.fingerprint !== fingerprint) {
              return {
                ok: false, needsConfirm: true, fingerprint, verb: "Unlink skills",
                preview: rows.length ? rows.map((row) => `${row.host}: ${row.name}`) : ["No askill links recorded for this selection."],
                changes: owned.map((receipt) => ({ op: "delete", target: receipt.targetPath, note: "only if still the link askill made" })),
              };
            }
            const lock = { lockTimeoutMs: CONSOLE_LOCK_TIMEOUT_MS };
            let results: SetupRow[];
            if (pairs) {
              // Rows named "*" (unreadable receipts) come back from every per-pair call; keep each once.
              const seen = new Set<string>();
              results = [];
              for (const pair of pairs) {
                const rows = undoSetup({ target: pair.host, home, env, skills: [pair.name] }, lock).rows;
                for (const row of rows) {
                  if (row.name !== pair.name && row.name !== "*") continue;
                  const key = row.name === "*" ? `*\0${row.code}\0${row.root}` : `${row.host}\0${row.name}`;
                  if (!seen.has(key)) { seen.add(key); results.push(row); }
                }
                if (!rows.some((row) => row.name === pair.name)) {
                  results.push({ host: pair.host as SetupRow["host"], name: pair.name, root: "-", change: "refused", code: "no-receipt",
                    reason: "askill has no readable receipt for this link", next: "askill doctor" });
                }
              }
            } else {
              results = undoSetup({ target: host, home, env, skills }, lock).rows;
            }
            const removed = results.filter((row) => row.change === "removed").length;
            const absent = results.filter((row) => row.change === "unchanged").length;
            const refused = results.filter((row) => row.change === "refused");
            return outcome(`${removed} unlinked${absent ? `, ${absent} already absent` : ""}`, removed + absent, refused, results);
          }
          default:
            return { ok: false, error: `Unknown action "${input.action}"` };
        }
      } catch (error) {
        return { ok: false, error: explain(error) };
      }
    }

    return { assets, snapshot, action };
}

export const plugin: ConsolePlugin = createPlugin();
export default plugin;
