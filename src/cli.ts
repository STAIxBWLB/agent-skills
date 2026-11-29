import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { SKILL_HOSTS } from "@staix/agent-hosts";
import { asciiMarkers, errorLine, EXIT, Report, resolveColor, streamEnv, streamWidth, terminalText } from "@staix/cli-output";
import { name, version } from "../package.json";
import { loadCatalog, resolveSkill } from "./index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const commands = ["manifest", "capabilities", "list", "resolve"] as const;
const USAGE = "Usage: askill <manifest|capabilities|list|resolve <name>> [--json]";

function fail(json: boolean, code: string, message: string, status: number): number {
  if (json) {
    console.error(JSON.stringify({ code, message }));
  } else {
    const tty = process.stderr.isTTY === true;
    console.error(errorLine("askill", code, terminalText(message, { singleLine: true }), {
      tty,
      ascii: asciiMarkers(),
    }, streamWidth(tty, process.stderr.columns)).join("\n"));
  }
  return status;
}

export async function main(argv: string[]): Promise<number> {
  const jsonRequested = argv.includes("--json");
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return fail(jsonRequested, "usage", `${(error as Error).message.split(". ")[0]}. ${USAGE}`, EXIT.usage);
  }

  const { values: { json = false, help }, positionals: [command, ...args] } = parsed;
  const tty = process.stdout.isTTY === true;
  const report = new Report(streamWidth(tty, process.stdout.columns), asciiMarkers());
  const color = resolveColor(undefined, streamEnv(tty), "askill") === true;

  if (help || argv.length === 0) {
    report.line(USAGE);
    console.log(report.render(color).join("\n"));
    return EXIT.ok;
  }

  if (command === undefined || !(commands as readonly string[]).includes(command)) {
    return fail(json, "usage", `${command ? `Unknown command "${command}"` : "A command is required"}. ${USAGE}`, EXIT.usage);
  }
  if (args.length !== (command === "resolve" ? 1 : 0)) {
    const usage = command === "resolve" ? "resolve <name>" : command;
    return fail(json, "usage", `Usage: askill ${usage} [--json]`, EXIT.usage);
  }

  try {
    let data: unknown;
    switch (command) {
      case "manifest":
        data = { name, version, commands };
        report.header("askill", "Manifest").kv([
          ["Name", name], ["Version", version], ["Commands", commands.join(", ")],
        ]);
        break;
      case "capabilities": {
        const targets = Object.keys(SKILL_HOSTS);
        data = { schemaVersion: 2, targets, selectedSync: true, list: true };
        report.header("askill", "Capabilities").kv([
          ["Schema version", 2], ["Targets", targets.join(", ")], ["Selected sync", true], ["List", true],
        ]);
        break;
      }
      case "list": {
        const { skills } = loadCatalog(root);
        data = skills;
        report.header("askill", "Skills").table(
          ["Name", "Source", "Description"],
          skills.map((skill) => [skill.name, skill.source, skill.description]),
        );
        break;
      }
      case "resolve": {
        const skill = resolveSkill(loadCatalog(root), args[0]);
        if (!skill) return fail(json, "unknown_skill", `Unknown skill "${args[0]}"; run \`askill list\` to see available skills`, EXIT.fail);
        data = skill;
        report.header("askill", skill.name).kv([
          ["SKILL.md", skill.skillMd], ["Directory", skill.dir], ["Source", skill.source], ["Environment", skill.envPath],
        ]);
        break;
      }
    }

    console.log(json ? JSON.stringify(data) : report.render(color).join("\n"));
    return EXIT.ok;
  } catch (error) {
    return fail(json, "catalog_error", error instanceof Error ? error.message : "Operation failed", EXIT.fail);
  }
}
