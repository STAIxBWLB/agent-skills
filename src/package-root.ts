import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { name, version } from "../package.json";
import { AskillError } from "./home.ts";

/**
 * Package root of this install, with a trailing slash: the directory holding package.json, skills/ and src/.
 *
 * A `bun compile` executable carries the code but not the skills. asuite puts it at `<version dir>/compiled/askill`,
 * so the root is the npm package in `<version dir>/node_modules`, accepted only at the executable's own version.
 * Messages name no absolute path: `resolve --identity` promises errors that can leave the machine.
 */
export function packageRoot(compiled = import.meta.dir.startsWith("/$bunfs/"), execPath = process.execPath): string {
  if (!compiled) return fileURLToPath(new URL("../", import.meta.url));
  const refuse = (reason: string) => new AskillError("package_root",
    `This compiled askill reads its skills from the npm package installed beside it, and ${reason}. Run asuite install askill, or use the npm build with npm install -g ${name}`,
    "asuite install askill");
  const place = `../node_modules/${name}`;
  let root: string;
  let pkg: { name?: unknown; version?: unknown } | null;
  try {
    root = realpathSync(join(dirname(realpathSync(execPath)), place));
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    throw refuse(`${place} (relative to the executable) has no readable package.json`);
  }
  if (pkg?.name !== name) throw refuse(`${place} (relative to the executable) is not ${name}`);
  // The version found is not echoed: that file is unchecked, and the message can leave the machine.
  if (pkg.version !== version) throw refuse(`that package is not version ${version}, which this executable needs`);
  return join(root, "/");
}
