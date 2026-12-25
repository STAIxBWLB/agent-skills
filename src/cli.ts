import { parseArgs } from "node:util";
import { join } from "node:path";
import { SKILL_HOSTS } from "@staix/agent-hosts";
import {
  asciiMarkers, errorLine, EXIT, paint, Report, resolveColor, streamEnv, streamWidth, terminalText, errorSpans,
} from "@staix/cli-output";
import { name, version } from "../package.json";
import { checkEnv, syncEnv } from "./env.ts";
import { runDoctor } from "./doctor.ts";
import { packageRoot } from "./package-root.ts";
import { AskillError, familyHome, shellQuote, skillsHome } from "./home.ts";
import { resolveIdentity, resolveSkill } from "./resolve.ts";
import { applyConsole, planConsole, undoConsole } from "./console.ts";
import { applySetup, planSetup, setupCommand, undoSetup, type SetupRow } from "./setup.ts";
import { activeCatalog, addSource, missingSkill, loadSources, removeSource, sourceDirty, SOURCE_TIERS, type RegisteredTier } from "./sources.ts";

interface CommandHelp {
  usage: string[];
  summary: string;
  flags?: Array<[string, string]>;
  examples?: string[];
}

const JSON_FLAG: [string, string] = ["--json", "Write one JSON document to stdout, never colored"];
const COLOR_FLAG: [string, string] = ["--color auto|always|never", "Color policy for human output (default auto)"];
const APPLY_FLAG: [string, string] = ["--apply", "Write the change; without it, only preview"];

const HELP: Record<string, CommandHelp> = {
  manifest: { usage: ["askill manifest [--json]"], summary: "Family capability manifest (name, version, commands)", flags: [JSON_FLAG] },
  capabilities: { usage: ["askill capabilities [--json]"], summary: "Federation contract; targets come from SKILL_HOSTS", flags: [JSON_FLAG] },
  list: { usage: ["askill list [--json]"], summary: "All discovered skills with owner source and installability", flags: [JSON_FLAG] },
  resolve: {
    usage: ["askill resolve <name> [--identity] [--json]"], summary: "SKILL.md path, directory, owner source and shared env path",
    flags: [["--identity", "Show only the ID, tier and SHA-256 of the SKILL.md bytes, without paths"], JSON_FLAG], examples: ["askill resolve yunmun --json"],
  },
  source: {
    usage: [
      "askill source add <id> <path> [--tier core-override|private|local] [--apply] [--json]",
      "askill source list [--json]",
      "askill source remove <id> [--apply] [--json]",
      "askill source dirty [--json]",
    ],
    summary: "Register linked skill checkouts and report uncommitted edits",
    flags: [["--tier core-override|private|local", "Source tier (default local)"], APPLY_FLAG, JSON_FLAG],
    examples: ["askill source add mine /abs/path/to/agent-skills --tier core-override --apply"],
  },
  setup: {
    usage: [
      "askill setup <host|all> [--skills <csv>] [--root <abs>] [--retarget] [--apply|--undo] [--json]",
      "askill setup console [--root <abs>] [--apply|--undo] [--json]",
    ],
    summary: "Link skills into host skill roots, or register the acon plugin",
    flags: [
      ["--skills <csv>", "Only these skills (default: all installable)"],
      ["--root <abs>", "One host's skill root; console: a package"],
      ["--retarget", "Move links recorded under another root"],
      APPLY_FLAG,
      ["--undo", "Remove owned, unmodified links from receipts"],
      JSON_FLAG,
    ],
    examples: ["askill setup claude --skills yunmun --apply"],
  },
  env: {
    usage: ["askill env check [--json]", "askill env sync [--apply] [--json]"],
    summary: "Check or build the shared helper environment",
    flags: [APPLY_FLAG, JSON_FLAG],
    examples: ["askill env sync --apply"],
  },
  doctor: { usage: ["askill doctor [--json]"], summary: "Check links, receipts, sources, tool floors and env", flags: [JSON_FLAG] },
  help: { usage: ["askill help [<command>]"], summary: "Show commands, or one command's usage" },
};

const commands = Object.keys(HELP).filter((command) => command !== "help");
const hasHelp = (command: string): boolean => Object.hasOwn(HELP, command);
const usageFor = (command?: string) => command && hasHelp(command)
  ? `Usage: ${HELP[command].usage[0]}\nRun 'askill help ${command}' for details.`
  : "Usage: askill <command> [args] [--json]\nRun 'askill help' for the command list.";

interface Io {
  json: boolean;
  color: boolean;
  errColor: boolean;
  width?: number;
  ascii: boolean;
}

function fail(io: Pick<Io, "json" | "errColor" | "ascii">, code: string, message: string, status: number, next?: string): number {
  if (io.json) {
    console.error(JSON.stringify({ code, message, ...(next ? { next } : {}) }));
  } else {
    const tty = process.stderr.isTTY === true;
    const width = streamWidth(tty, process.stderr.columns);
    const lines = io.errColor
      ? errorSpans("askill", code, terminalText(message), { tty, ascii: io.ascii, next }, width).map((line) => paint(line, true))
      : errorLine("askill", code, terminalText(message), { tty, ascii: io.ascii, next }, width);
    console.error(lines.join("\n"));
  }
  return status;
}

function usageError(io: Io, message: string, command?: string): number {
  return fail(io, "usage", `${message}\n${usageFor(command)}`, EXIT.usage);
}

function printHelp(io: Io, command?: string): number {
  const report = new Report(io.width, io.ascii);
  if (!command) {
    report.header("askill", "Help", `${name} ${version}`);
    report.section("Commands").table(["Command", "Summary"], Object.entries(HELP).map(([key, help]) => [key, help.summary]));
    report.line("");
    report.line("Run 'askill help <command>' for details.");
    report.line("Run 'askill --version' for the version alone.");
  } else {
    const help = HELP[command]!;
    report.header("askill", command).section("Usage");
    for (const form of help.usage) report.line(`  ${form}`);
    report.section("Description").line(`  ${help.summary}`);
    const flags = [...(help.flags ?? []), COLOR_FLAG];
    report.section("Flags", `(${flags.length})`).kv(flags);
    if (help.examples?.length) {
      report.section("Examples");
      for (const example of help.examples) report.line(`  ${example}`);
    }
  }
  console.log(report.render(io.color).join("\n"));
  return EXIT.ok;
}

function setupReport(report: Report, rows: SetupRow[], title: string): void {
  report.header("askill", title);
  if (!rows.length) {
    report.line("  Nothing to do.");
    return;
  }
  report.table(
    ["Host", "Skill", "Change", "Detail"],
    rows.map((row) => [row.host, row.name, row.change, row.reason ?? row.code ?? row.root]),
  );
  for (const next of new Set(rows.flatMap((row) => row.next ? [row.next] : []))) report.next(next);
}

export async function main(argv: string[]): Promise<number> {
  const jsonRequested = argv.includes("--json");
  const ascii = asciiMarkers(process.env, argv.includes("--ascii"));
  const early: Io = { json: jsonRequested, color: false, errColor: false, ascii };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
        color: { type: "string" },
        ascii: { type: "boolean" },
        apply: { type: "boolean" },
        undo: { type: "boolean" },
        retarget: { type: "boolean" },
        identity: { type: "boolean" },
        skills: { type: "string" },
        root: { type: "string" },
        tier: { type: "string" },
      },
    });
  } catch (error) {
    return usageError(early, (error as Error).message.split(". ")[0]!, argv.find(hasHelp));
  }

  const { values, positionals: [command, ...args] } = parsed;
  const json = values.json === true;
  const outTty = process.stdout.isTTY === true;
  const errTty = process.stderr.isTTY === true;
  const color = resolveColor(values.color, streamEnv(outTty), "askill");
  const errColor = resolveColor(values.color, streamEnv(errTty), "askill");
  if (color instanceof Error || errColor instanceof Error) {
    return usageError(early, (color instanceof Error ? color : errColor as Error).message, command);
  }
  const io: Io = { json, color: !json && color, errColor: !json && errColor, width: streamWidth(outTty, process.stdout.columns), ascii };

  if (values.version && !values.help) {
    if (command !== undefined) return usageError(io, `--version takes no command, got "${command}"`);
    console.log(json ? JSON.stringify({ name, version }) : version);
    return EXIT.ok;
  }
  if (values.help || command === undefined) return printHelp(io, values.help && command && hasHelp(command) ? command : undefined);
  if (command === "help") {
    if (args.length > 1) return usageError(io, `help takes at most one command, got ${args.length}`, "help");
    if (args[0] !== undefined && !hasHelp(args[0])) return usageError(io, `Unknown command "${args[0]}"`);
    return printHelp(io, args[0]);
  }
  if (!hasHelp(command)) return usageError(io, `Unknown command "${command}"`);

  const arity = (want: number, label: string): string | undefined => args.length === want
    ? undefined
    : args.length < want ? `${command} needs ${label}, got ${args.length} argument(s)` : `${command} takes ${want} argument(s), got extra: ${args.slice(want).join(" ")}`;

  const report = new Report(io.width, io.ascii);
  const out = (data: unknown): number => {
    console.log(json ? JSON.stringify(data) : report.render(io.color).join("\n"));
    return EXIT.ok;
  };

  try {
    switch (command) {
      case "manifest": {
        const problem = arity(0, "no arguments");
        if (problem) return usageError(io, problem, command);
        report.header("askill", "Manifest").kv([["Name", name], ["Version", version], ["Commands", commands.join(", ")]]);
        return out({ name, version, commands });
      }
      case "capabilities": {
        const problem = arity(0, "no arguments");
        if (problem) return usageError(io, problem, command);
        const targets = Object.keys(SKILL_HOSTS);
        report.header("askill", "Capabilities").kv([
          ["Schema version", 2], ["Targets", targets.join(", ")], ["Selected sync", true], ["List", true],
        ]);
        return out({ schemaVersion: 2, targets, selectedSync: true, list: true });
      }
      case "list": {
        const problem = arity(0, "no arguments");
        if (problem) return usageError(io, problem, command);
        const catalog = activeCatalog(packageRoot(), skillsHome());
        report.header("askill", "Skills").table(
          ["Name", "Source", "Description"],
          catalog.skills.map((skill) => [skill.name, skill.installable ? skill.source : `${skill.source} (blocked)`, skill.reason ?? skill.description]),
        );
        out(catalog.skills);
        // stdout keeps the bare array; a source that failed to load is reported on stderr and fails the run.
        for (const error of catalog.errors) fail(io, "source_error", `source "${error.source}": ${error.message}`, EXIT.fail, "askill doctor");
        return catalog.errors.length ? EXIT.fail : EXIT.ok;
      }
      case "resolve": {
        if (values.identity) {
          if (args.length !== 1) return usageError(io, "resolve --identity needs exactly one skill name", command);
          // Before resolveIdentity, which reports every loading error as catalog_error.
          const root = packageRoot();
          const identity = resolveIdentity(() => activeCatalog(root, skillsHome()), args[0]!);
          report.header("askill", identity.id).kv([
            ["Tier", identity.tier], ["SHA-256", identity.digest.value], ["Scope", "SKILL.md bytes only; not nested scripts or run status"],
          ]);
          return out(identity);
        }
        const problem = arity(1, "a skill name");
        if (problem) return usageError(io, problem, command);
        const root = packageRoot();
        const home = skillsHome();
        const catalog = activeCatalog(root, home);
        const skill = resolveSkill(catalog, args[0]!, home);
        if (!skill) throw missingSkill(catalog, args[0]!);
        report.header("askill", skill.name).kv([
          ["SKILL.md", skill.skillMd], ["Directory", skill.dir], ["Source", skill.source], ["Environment", skill.envPath],
        ]);
        return out(skill);
      }
      case "source":
        return sourceCommand(io, report, args, values, out);
      case "setup": {
        const problem = arity(1, "a host or all");
        if (problem) return usageError(io, problem, command);
        if (values.apply && values.undo) return usageError(io, "--apply and --undo cannot be combined", command);
        if (args[0] === "console") {
          if (values.skills || values.retarget) return usageError(io, "setup console takes only --root, --apply, --undo and --json", command);
          if (values.root === undefined) packageRoot(); // A missing package is reported before a bad AGENTHUB_HOME.
          if (values.undo) {
            const result = undoConsole({ family: familyHome(), root: values.root });
            report.header("askill", "Console undo").kv([["Registration", result.file], ["Change", result.change], ["Reason", result.reason ?? ""]], 2, { omitEmpty: true });
            return out(result);
          }
          const plan = planConsole({ family: familyHome(), root: values.root });
          if (!values.apply) {
            report.header("askill", "Console preview").kv([["Registration", plan.file], ["Module", plan.module], ["Change", plan.change]]);
            if (plan.change !== "unchanged") report.next(`askill ${argv.filter((arg) => arg !== "--json").map(shellQuote).join(" ")} --apply`);
            return out({ mode: plan.mode, file: plan.file, module: plan.module, change: plan.change });
          }
          const result = applyConsole(plan);
          report.header("askill", "Console apply").kv([["Registration", result.file], ["Module", result.module], ["Change", result.change]]);
          return out(result);
        }
        const root = values.undo ? undefined : packageRoot(); // Undo reads receipts only.
        const home = skillsHome();
        const skills = values.skills?.split(",").map((skill) => skill.trim()).filter(Boolean);
        if (values.undo) {
          const result = undoSetup({ target: args[0]!, home, skills, root: values.root });
          setupReport(report, result.rows, "Setup undo");
          out(result);
          return result.rows.some((row) => row.change === "refused") ? EXIT.fail : EXIT.ok;
        }
        const plan = planSetup({ target: args[0]!, catalog: activeCatalog(root!, home), home, skills, root: values.root, retarget: values.retarget });
        if (!values.apply) {
          setupReport(report, plan.rows, "Setup preview");
          if (plan.plans.some(({ row }) => row.change !== "unchanged")) {
            const byHost = new Map<SetupRow["host"], { root: string; skills: string[] }>();
            for (const { row } of plan.plans) {
              const group = byHost.get(row.host) ?? { root: row.root, skills: [] };
              group.skills.push(row.name);
              byHost.set(row.host, group);
            }
            for (const [host, { root, skills }] of byHost) {
              const command = setupCommand({ host, root, name: skills.join(",") });
              report.next(`${command}${values.retarget ? " --retarget" : ""} --apply`);
            }
          }
          return out({ mode: plan.mode, rows: plan.rows });
        }
        const result = applySetup(plan, home);
        setupReport(report, result.rows, "Setup apply");
        out(result);
        return result.rows.some((row) => row.change === "refused") ? EXIT.fail : EXIT.ok;
      }
      case "env": {
        const sub = args[0];
        if (args.length !== 1 || (sub !== "check" && sub !== "sync")) return usageError(io, sub ? `Unknown env subcommand "${args.slice(0).join(" ")}"` : "env needs check or sync", command);
        const envDir = join(packageRoot(), "envs", "default");
        const home = skillsHome();
        if (sub === "check") {
          const status = checkEnv(envDir, home);
          report.header("askill", "Env").kv([["State", status.state], ["Want", status.hash], ["Current", status.current], ["Path", status.path]]);
          if (status.state !== "ready") report.next("askill env sync --apply");
          return out(status);
        }
        const result = syncEnv(envDir, home, values.apply === true);
        report.header("askill", values.apply ? "Env sync" : "Env sync preview").kv([
          ["State", result.state], ["Want", result.hash], ["Current", result.current], ["Built", result.built],
        ]);
        if (!values.apply && result.state !== "ready") report.next("askill env sync --apply");
        return out(result);
      }
      case "doctor": {
        const problem = arity(0, "no arguments");
        if (problem) return usageError(io, problem, command);
        const result = runDoctor({ root: packageRoot(), home: skillsHome() });
        report.header("askill", "Doctor");
        const order = { fail: 0, warn: 1, ok: 2 } as const;
        for (const check of [...result.checks].sort((a, b) => order[a.level] - order[b.level])) {
          report.bullet(check.level, `${check.id}: ${check.message}`);
          if (check.next) report.next(check.next);
        }
        report.summary({ failed: result.counts.fail, warnings: result.counts.warn, ok: result.counts.ok });
        out(result);
        return result.counts.fail > 0 ? EXIT.fail : EXIT.ok;
      }
    }
    return usageError(io, `Unknown command "${command}"`);
  } catch (error) {
    if (error instanceof AskillError) {
      return fail(io, error.code, error.message, error.code === "usage" ? EXIT.usage : EXIT.fail, error.next);
    }
    const errno = (error as NodeJS.ErrnoException | undefined)?.code;
    if (typeof errno === "string" && /^E[A-Z]+$/.test(errno)) {
      const path = (error as NodeJS.ErrnoException).path;
      return fail(io, "io_error", `${(error as Error).message}; check that ${path ?? "the path"} exists and is writable by you, then retry`, EXIT.fail, "askill doctor");
    }
    return fail(io, "catalog_error", error instanceof Error ? error.message : "Operation failed", EXIT.fail);
  }
}

function sourceCommand(
  io: Io, report: Report, args: string[],
  values: { apply?: boolean; tier?: string },
  out: (data: unknown) => number,
): number {
  const [sub, ...rest] = args;
  const home = skillsHome();
  const want = (count: number, label: string): number | undefined => rest.length === count ? undefined
    : usageError(io, `source ${sub} needs ${label}, got ${rest.length} argument(s)`, "source");
  switch (sub) {
    case "add": {
      const bad = want(2, "<id> <path>");
      if (bad !== undefined) return bad;
      const tier = (values.tier ?? "local") as RegisteredTier;
      if (!SOURCE_TIERS.includes(tier)) return usageError(io, `--tier must be one of ${SOURCE_TIERS.join(", ")}, got "${values.tier}"`, "source");
      const change = addSource(home, rest[0]!, rest[1]!, tier, values.apply === true);
      report.header("askill", change.applied ? "Source added" : "Source add preview").kv([
        ["Id", change.source.id], ["Path", change.source.path], ["Tier", change.source.tier], ["Skills", change.skills?.join(", ") ?? ""],
      ]);
      if (!change.applied) report.next(`askill source add ${shellQuote(rest[0]!)} ${shellQuote(change.source.path)} --tier ${tier} --apply`);
      return out(change);
    }
    case "remove": {
      const bad = want(1, "<id>");
      if (bad !== undefined) return bad;
      const change = removeSource(home, rest[0]!, values.apply === true);
      report.header("askill", change.applied ? "Source removed" : "Source remove preview").kv([["Id", change.source.id], ["Path", change.source.path]]);
      if (!change.applied) report.next(`askill source remove ${shellQuote(rest[0]!)} --apply`);
      return out(change);
    }
    case "list": {
      const bad = want(0, "no arguments");
      if (bad !== undefined) return bad;
      const sources = loadSources(home);
      report.header("askill", "Sources");
      if (sources.length) report.table(["Id", "Tier", "Path"], sources.map((source) => [source.id, source.tier, source.path]));
      else report.line("  No sources registered; core skills come from this package.");
      return out(sources);
    }
    case "dirty": {
      const bad = want(0, "no arguments");
      if (bad !== undefined) return bad;
      const dirty = sourceDirty(home);
      report.header("askill", "Source changes");
      for (const source of dirty) {
        if (source.error) {
          report.bullet("fail", `${source.id}: ${source.error}`);
          continue;
        }
        report.bullet(!source.git ? "unknown" : source.dirty ? "warn" : "ok",
          `${source.id}: ${!source.git ? "not a git checkout" : source.dirty ? `${source.changes.length} uncommitted change(s)` : "clean"}`);
      }
      if (!dirty.length) report.line("  No sources registered.");
      const failed = dirty.some((source) => source.error !== undefined);
      if (failed) report.next("Fix the reported repository errors, then run askill source dirty");
      out(dirty);
      return failed ? EXIT.fail : EXIT.ok;
    }
    default:
      return usageError(io, sub ? `Unknown source subcommand "${sub}"` : "source needs add, list, remove or dirty", "source");
  }
}
