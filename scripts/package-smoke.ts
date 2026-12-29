import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import pkg from "../package.json";
import catalog from "../manifest.json";
import { parsePackJson } from "./npm-pack-json.mjs";

const root = resolve(import.meta.dir, "..");
const fixture = catalog.skills[0]!;
const temp = realpathSync(mkdtempSync(join(tmpdir(), "askill-package-")));
try {
  const home = join(temp, "home");
  const app = join(temp, "consumer");
  const npmrc = join(temp, "npmrc");
  mkdirSync(home);
  mkdirSync(app);
  writeFileSync(npmrc, "");
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "askill-package-smoke", private: true }));
  const env = {
    PATH: [dirname(process.execPath), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"),
    HOME: home,
    AGENTHUB_HOME: join(temp, "hub"),
    npm_config_userconfig: npmrc,
    npm_config_globalconfig: join(temp, "global-npmrc"),
    npm_config_cache: join(temp, "npm-cache"),
    NO_COLOR: "1",
  };
  const run = (args: string[], cwd: string) => {
    const result = Bun.spawnSync(args, { cwd, env, stdout: "pipe", stderr: "pipe" });
    assert.equal(result.exitCode, 0, `${args.join(" ")} failed\n${result.stderr.toString()}\n${result.stdout.toString()}`);
    return result.stdout.toString();
  };

  const supplied = process.env.ASKILL_SMOKE_TARBALL;
  const archive = supplied ? resolve(supplied) : (() => {
    const metadata = run(["npm", "pack", "--json", "--ignore-scripts", "--pack-destination", temp], root);
    const packed = parsePackJson(metadata, pkg.name);
    assert.equal(packed.version, pkg.version);
    return join(temp, packed.filename);
  })();
  run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--package-lock=false", archive], app);
  const installed = join(app, "node_modules", pkg.name);
  const bin = join(app, "node_modules", ".bin", "askill");
  assert.equal(realpathSync(bin), realpathSync(join(installed, pkg.bin.askill)), "npm bin must launch the installed package");
  const askill = (...args: string[]) => JSON.parse(run([bin, ...args, "--json"], app));

  const manifest = askill("manifest");
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
  for (const command of ["manifest", "capabilities", "list", "resolve"]) assert.ok(manifest.commands.includes(command));

  const hostModule = createRequire(join(installed, "package.json")).resolve("@staix/agent-hosts");
  const { SKILL_HOSTS } = await import(hostModule);
  const capabilities = askill("capabilities");
  assert.deepEqual(capabilities, {
    schemaVersion: 2, targets: Object.keys(SKILL_HOSTS), selectedSync: true, list: true,
  });

  const channelRules = join(installed, "lib", "channel-routing.md");
  assert.match(readFileSync(channelRules, "utf8"), /achan-triage/);
  for (const name of ["io-gws", "io-mso", "io-telegram", "io-kakao", "inbox-intake", "inbox-process"]) {
    const entry = askill("resolve", name);
    assert.equal(resolve(entry.dir, "../../lib/channel-routing.md"), channelRules);
    assert.ok(readFileSync(entry.skillMd, "utf8").includes("../../lib/channel-routing.md"));
  }

  const resolved = askill("resolve", fixture.name);
  const skill = join(installed, fixture.path, "SKILL.md");
  assert.equal(resolved.name, fixture.name);
  assert.equal(resolved.skillMd, skill);
  assert.equal(resolved.dir, dirname(skill));
  assert.equal(resolved.source, "core");
  assert.equal(resolved.envPath, null);
  assert.match(readFileSync(skill, "utf8"), /^---\r?\n/);
  console.log(`package-smoke ok: ${pkg.name}@${pkg.version} (manifest, capabilities, resolve ${fixture.name})`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
