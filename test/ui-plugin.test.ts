import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConsolePlugin } from "@staix/agent-console/contract";
import { inboxItemProblems, registerConsoleConformance } from "@staix/agent-console/conformance";
import { scanPlugins } from "../node_modules/@staix/agent-console/src/plugins.ts";
import { applySetup, planSetup, activeCatalog } from "../src/index.ts";
import { createPlugin, plugin as defaultPlugin } from "../src/ui/plugin.ts";
import { repoRoot, sandbox } from "./helpers.ts";

const box = sandbox();
// Host roots come from the sandbox, never the real HOME (the default export reads process.env).
const plugin = createPlugin(box.env);
const typed: ConsolePlugin = defaultPlugin;
afterAll(() => box.cleanup());

registerConsoleConformance(plugin, {
  home: box.hub,
  destructive: [{ action: "sync.apply", host: "claude" }, { action: "sync.undo", host: "all" }],
});

describe("askill console plugin", () => {
  const open = () => plugin.open({ home: box.hub, log: () => {} });

  test("manifest names the four panels and the inbox", () => {
    expect(plugin.manifest.tool).toBe("askill");
    expect(plugin.manifest.title).toBe("Skills");
    expect(plugin.manifest.panels.map((panel) => panel.id)).toEqual(["overview", "catalog", "sources", "sync"]);
    expect(plugin.manifest.capabilities?.inbox).toBe(true);
  });

  test("sync.apply is two-step: no write before confirm, a stale fingerprint is refused, the matching one applies", async () => {
    const provider = await open();
    const first = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"] });
    expect(first.ok).toBe(false);
    expect("needsConfirm" in first && first.needsConfirm).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
    const stale = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"], confirmed: true, fingerprint: "0".repeat(64) });
    expect("needsConfirm" in stale && stale.needsConfirm).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
    const fingerprint = "fingerprint" in first ? String(first.fingerprint) : "";
    const done = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"], confirmed: true, fingerprint });
    expect(done.ok).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun", "SKILL.md"))).toBe(true);

    const undo1 = await provider.action({ action: "sync.undo", host: "claude" });
    expect("needsConfirm" in undo1 && undo1.needsConfirm).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(true);
    const undone = await provider.action({ action: "sync.undo", host: "claude", confirmed: true, fingerprint: "fingerprint" in undo1 ? String(undo1.fingerprint) : "" });
    expect(undone.ok).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
  });

  test("inbox reports broken active links and env drift with stable times", async () => {
    const extra = join(box.base, "extra");
    mkdirSync(join(extra, "gone"), { recursive: true });
    writeFileSync(join(extra, "gone", "SKILL.md"), "---\nname: gone\ndescription: soon gone\n---\n");
    const sources = { version: 1, sources: [{ id: "extra", path: realpathSync(extra), tier: "local" }] };
    mkdirSync(join(box.hub, "skills"), { recursive: true });
    writeFileSync(join(box.hub, "skills", "sources.json"), JSON.stringify(sources));
    const home = join(box.hub, "skills");
    applySetup(planSetup({ target: "claude", catalog: activeCatalog(repoRoot, home), home, env: box.env, skills: ["gone"] }), home);
    rmSync(join(extra, "gone"), { recursive: true });
    mkdirSync(join(home, "env", "0000000000000000"), { recursive: true });
    writeFileSync(join(home, "env", "0000000000000000", ".askill-env-complete"), "x");
    Bun.spawnSync(["ln", "-sfn", "0000000000000000", join(home, "env", "current")]);

    const provider = await open();
    const first = await provider.snapshot({ after: 0, panel: "inbox" });
    const items = first.items as { id: string; kind: string; at: string }[];
    for (const item of items) expect(inboxItemProblems(item)).toEqual([]);
    expect(items.map((item) => item.kind).sort()).toEqual(["broken_active", "env_drift"]);
    await Bun.sleep(20);
    const again = (await provider.snapshot({ after: 0, panel: "inbox" })).items as typeof items;
    expect(again.map((item) => item.at)).toEqual(items.map((item) => item.at));
    rmSync(join(home, "sources.json"));
  });

  test("panels answer plain data", async () => {
    const provider = await open();
    const overview = await provider.snapshot({ after: 0, panel: "overview" });
    expect(typeof overview.skills).toBe("number");
    const catalog = await provider.snapshot({ after: 0, panel: "catalog" });
    expect((catalog.skills as { name: string }[]).some((skill) => skill.name === "yunmun")).toBe(true);
    const sync = await provider.snapshot({ after: 0, panel: "sync", host: "codex" });
    expect(sync.host).toBe("codex");
    expect(provider.assets.css).not.toContain("url(");
  });
});

describe("askill setup console", () => {
  const plugins = join(box.hub, "console", "plugins");

  test("preview writes nothing; --apply writes a registration acon accepts; --undo removes it", () => {
    const preview = box.run("setup", "console", "--json");
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.out).change).toBe("add");
    expect(existsSync(plugins)).toBe(false);

    const applied = box.run("setup", "console", "--apply", "--json");
    expect(applied.code).toBe(0);
    const file = join(plugins, "askill.json");
    const written = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(written).sort()).toEqual(["api", "module", "sha256", "tool"]);
    expect(statSync(plugins).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const scan = scanPlugins(box.hub);
    expect(scan.error).toBeUndefined();
    expect(scan.entries.map((entry) => [entry.tool, entry.status, entry.reason])).toEqual([["askill", "verified", undefined]]);

    expect(JSON.parse(box.run("setup", "console", "--apply", "--json").out).change).toBe("unchanged");
    expect(JSON.parse(box.run("setup", "console", "--undo", "--json").out).change).toBe("removed");
    expect(existsSync(file)).toBe(false);
  });

  test("--root registers a versioned copy, and undo leaves a registration for another install", () => {
    const copy = realpathSync(mkdtempSync(join(tmpdir(), "askill-copy-")));
    try {
      for (const part of ["package.json", "src"]) cpSync(join(repoRoot, part), join(copy, part), { recursive: true });
      chmodSync(copy, 0o755);
      const version = JSON.parse(readFileSync(join(copy, "package.json"), "utf8")).version;
      expect(box.run("setup", "console", "--root", copy, "--apply", "--json").code).toBe(0);
      const file = join(plugins, `askill@${version}.json`);
      expect(JSON.parse(readFileSync(file, "utf8")).module).toBe(join(copy, "src", "ui", "plugin.ts"));
      const foreign = box.run("setup", "console", "--undo", "--json");
      expect(JSON.parse(foreign.out).change).toBe("none");
      writeFileSync(join(plugins, "askill.json"), JSON.stringify({ api: 1, tool: "askill", module: "/elsewhere/plugin.ts", sha256: "0".repeat(64) }));
      const refused = box.run("setup", "console", "--undo", "--json");
      const err = JSON.parse(refused.err);
      expect(err.code).toBe("console_foreign");
      expect(err.message).toContain("askill setup console --undo from that install");
      expect(err.message).toContain("remove the file by hand");
      expect(existsSync(join(plugins, "askill.json"))).toBe(true);
      expect(box.run("setup", "console", "--root", copy, "--undo", "--json").code).toBe(0);
      expect(existsSync(file)).toBe(false);
      expect(box.run("setup", "console", "--root", "rel", "--json").code).toBe(2);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
