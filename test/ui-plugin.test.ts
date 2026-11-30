import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

describe("console guards (sandbox only)", () => {
  const maruTree = (b: ReturnType<typeof sandbox>) =>
    Bun.spawnSync(["sh", "-c", `cd "${join(b.home, ".maru")}" && find . -print | sort && find . -type f -exec cat {} + && ls -ld $(find . -print | sort)`]).stdout.toString();

  test("a skills home linked into ~/.maru: plugin snapshot and sync refuse, .maru unchanged", async () => {
    const b = sandbox();
    try {
      mkdirSync(join(b.home, ".maru", "skills"), { recursive: true });
      mkdirSync(b.hub, { recursive: true });
      symlinkSync(join(b.home, ".maru", "skills"), join(b.hub, "skills"));
      const before = maruTree(b);
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const overview = await provider.snapshot({ after: 0, panel: "overview" });
      expect(String(overview.error)).toContain("inside ~/.maru");
      const inboxSnap = await provider.snapshot({ after: 0, panel: "inbox" });
      for (const item of inboxSnap.items as unknown[]) expect(inboxItemProblems(item)).toEqual([]);
      const first = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"] });
      expect(first.ok).toBe(false);
      expect("error" in first && String(first.error)).toContain("inside ~/.maru");
      const confirmed = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"], confirmed: true, fingerprint: "x" });
      expect("error" in confirmed && String(confirmed.error)).toContain("inside ~/.maru");
      expect(maruTree(b)).toBe(before);
    } finally {
      b.cleanup();
    }
  });

  test("a console directory linked into ~/.maru: setup console refuses before any write", () => {
    const b = sandbox();
    try {
      mkdirSync(join(b.home, ".maru", "console"), { recursive: true });
      mkdirSync(b.hub, { recursive: true });
      symlinkSync(join(b.home, ".maru", "console"), join(b.hub, "console"));
      const before = maruTree(b);
      for (const args of [["setup", "console", "--json"], ["setup", "console", "--apply", "--json"], ["setup", "console", "--undo", "--json"]]) {
        const r = b.run(...args);
        expect(r.code).toBe(1);
        const err = JSON.parse(r.err);
        expect(err.code).toBe("maru_root");
        expect(err.message).toContain(join(b.hub, "console"));
        expect(err.message).toContain("outside ~/.maru");
      }
      expect(maruTree(b)).toBe(before);
    } finally {
      b.cleanup();
    }
  });

  test("with a linked skills home, the registration still goes to $AGENTHUB_HOME/console/plugins", () => {
    const b = sandbox();
    try {
      const elsewhere = join(b.base, "elsewhere", "skills");
      mkdirSync(elsewhere, { recursive: true });
      mkdirSync(b.hub, { recursive: true });
      symlinkSync(elsewhere, join(b.hub, "skills"));
      expect(b.run("setup", "console", "--apply", "--json").code).toBe(0);
      expect(existsSync(join(b.hub, "console", "plugins", "askill.json"))).toBe(true);
      expect(existsSync(join(b.base, "elsewhere", "console"))).toBe(false);
      expect(scanPlugins(b.hub).entries.map((entry) => entry.status)).toEqual(["verified"]);
    } finally {
      b.cleanup();
    }
  });

  test("broken_active inbox text scopes --undo to that skill and offers --apply only while it is in the catalog", async () => {
    const b = sandbox();
    try {
      const extra = join(b.base, "extra");
      mkdirSync(join(extra, "gone skill"), { recursive: true });
      writeFileSync(join(extra, "gone skill", "SKILL.md"), "---\nname: gone skill\ndescription: x\n---\n");
      const home = join(b.hub, "skills");
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "sources.json"), JSON.stringify({ version: 1, sources: [{ id: "extra", path: realpathSync(extra), tier: "local" }] }));
      mkdirSync(join(home, "active"), { recursive: true });
      // A broken active link for a skill that is still listed, and one that is gone.
      symlinkSync(join(b.base, "missing-yunmun"), join(home, "active", "yunmun"));
      writeFileSync(join(home, "active.json"), JSON.stringify({ yunmun: join(b.base, "missing-yunmun") }));
      symlinkSync(join(b.base, "missing-old"), join(home, "active", "old-skill"));
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const items = (await provider.snapshot({ after: 0, panel: "inbox" })).items as { id: string; detail: string }[];
      const listed = items.find((item) => item.id === "askill:active:yunmun")!.detail;
      expect(listed).toContain("askill setup all --skills yunmun --apply");
      expect(listed).toContain("askill setup all --skills yunmun --undo");
      const gone = items.find((item) => item.id === "askill:active:old-skill")!.detail;
      expect(gone).toContain("askill setup all --skills old-skill --undo");
      expect(gone).not.toContain("--apply");
      for (const item of items) expect(item.detail).not.toMatch(/setup all --undo/);
    } finally {
      b.cleanup();
    }
  });
});

describe("sync review fixes (sandbox only)", () => {
  const fp = (r: unknown) => (r && typeof r === "object" && "fingerprint" in r ? String((r as { fingerprint: unknown }).fingerprint) : "");
  const withSource = (b: ReturnType<typeof sandbox>, dir: string) => {
    const home = join(b.hub, "skills");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "sources.json"), JSON.stringify({ version: 1, sources: [{ id: "extra", path: realpathSync(dir), tier: "local" }] }));
  };
  const skillAt = (dir: string, name: string) => {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: x\n---\n`);
  };

  test("a source change with the same change kind invalidates the apply fingerprint and shows in the preview", async () => {
    const b = sandbox();
    try {
      const a = join(b.base, "a"), c = join(b.base, "c");
      skillAt(a, "moved"); skillAt(c, "moved");
      withSource(b, a);
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const first = await provider.action({ action: "sync.apply", host: "claude", skills: ["moved"] });
      expect(("preview" in first ? (first.preview as string[]) : []).join("\n")).toContain(realpathSync(a));
      withSource(b, c);
      const late = await provider.action({ action: "sync.apply", host: "claude", skills: ["moved"], confirmed: true, fingerprint: fp(first) });
      expect(late.ok).toBe(false);
      expect("needsConfirm" in late && late.needsConfirm).toBe(true);
      expect(existsSync(join(b.claudeRoot, "moved"))).toBe(false);
    } finally {
      b.cleanup();
    }
  });

  test("the offered undo covers only links this apply added, not links that existed before", async () => {
    const b = sandbox();
    try {
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const pre = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"] });
      expect((await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"], confirmed: true, fingerprint: fp(pre) })).ok).toBe(true);
      const first = await provider.action({ action: "sync.apply", host: "claude" });
      const done = await provider.action({ action: "sync.apply", host: "claude", confirmed: true, fingerprint: fp(first) });
      expect(done.ok).toBe(true);
      const undo = (done as { undo?: Record<string, unknown> }).undo!;
      const pairs = undo.pairs as { host: string; name: string }[];
      expect(pairs.length).toBeGreaterThan(0);
      expect(pairs.some((pair) => pair.name === "yunmun")).toBe(false);
      const ask = await provider.action({ ...undo, action: "sync.undo" });
      expect(("preview" in ask ? (ask.preview as string[]) : []).some((text: string) => text.includes("yunmun"))).toBe(false);
      const undone = await provider.action({ ...undo, action: "sync.undo", confirmed: true, fingerprint: fp(ask) });
      expect(undone.ok).toBe(true);
      expect(existsSync(join(b.claudeRoot, "yunmun", "SKILL.md"))).toBe(true);
      for (const pair of pairs) expect(existsSync(join(b.claudeRoot, pair.name))).toBe(false);
    } finally {
      b.cleanup();
    }
  });

  test("a refused undo returns an error with the cause and a next step", async () => {
    const b = sandbox();
    try {
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const first = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"] });
      expect((await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"], confirmed: true, fingerprint: fp(first) })).ok).toBe(true);
      rmSync(join(b.claudeRoot, "yunmun"), { recursive: true, force: true });
      mkdirSync(join(b.claudeRoot, "yunmun"));
      writeFileSync(join(b.claudeRoot, "yunmun", "SKILL.md"), "mine");
      const ask = await provider.action({ action: "sync.undo", host: "claude" });
      const result = await provider.action({ action: "sync.undo", host: "claude", confirmed: true, fingerprint: fp(ask) });
      expect(result.ok).toBe(false);
      const error = "error" in result ? result.error : "";
      expect(error).toContain("refused, nothing changed");
      expect(error).toContain("next:");
      expect(readFileSync(join(b.claudeRoot, "yunmun", "SKILL.md"), "utf8")).toBe("mine");
    } finally {
      b.cleanup();
    }
  });

  test("the relink hint names the hosts that have a receipt for the skill", async () => {
    const b = sandbox();
    try {
      const extra = join(b.base, "extra");
      skillAt(extra, "gone");
      withSource(b, extra);
      const home = join(b.hub, "skills");
      applySetup(planSetup({ target: "claude", catalog: activeCatalog(repoRoot, home), home, env: b.env, skills: ["gone"] }), home);
      rmSync(join(extra, "gone"), { recursive: true });
      skillAt(join(b.base, "other"), "gone");
      writeFileSync(join(home, "sources.json"), JSON.stringify({ version: 1, sources: [{ id: "extra", path: realpathSync(join(b.base, "other")), tier: "local" }] }));
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const items = (await provider.snapshot({ after: 0, panel: "inbox" })).items as { id: string; detail: string }[];
      const detail = items.find((item) => item.id === "askill:active:gone")?.detail ?? "";
      expect(detail).toContain("askill setup claude --skills gone --root");
      expect(detail).not.toContain("setup all --skills gone --apply");
    } finally {
      b.cleanup();
    }
  });
});

describe("rebase review fixes (sandbox only)", () => {
  const fp = (r: unknown) => (r && typeof r === "object" && "fingerprint" in r ? String((r as { fingerprint: unknown }).fingerprint) : "");

  test("a pair undo reports an unreadable receipt once, not as success", async () => {
    const b = sandbox();
    try {
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const first = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun", "gaejosik"] });
      const done = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun", "gaejosik"], confirmed: true, fingerprint: fp(first) });
      const undo = (done as { undo?: Record<string, unknown> }).undo!;
      const dir = join(b.hub, "skills", "receipts");
      const files = readdirSync(dir).filter((file) => readFileSync(join(dir, file), "utf8").includes("gaejosik"));
      expect(files).toHaveLength(1);
      writeFileSync(join(dir, files[0]!), "{bad");
      const ask = await provider.action({ ...undo, action: "sync.undo" });
      const result = await provider.action({ ...undo, action: "sync.undo", confirmed: true, fingerprint: fp(ask) });
      const text = "error" in result ? String(result.error) : String((result as { message?: string }).message);
      expect(result.ok).toBe(true);
      const refused = (result as { refused?: { code: string }[] }).refused ?? [];
      expect(refused.filter((row) => row.code === "invalid-receipt")).toHaveLength(1);
      expect(text).toContain(join(dir, files[0]!));
      expect(text).toContain("refused");
      expect(existsSync(join(b.claudeRoot, "yunmun"))).toBe(false);
    } finally {
      b.cleanup();
    }
  });

  test("a held setup lock answers lock_held quickly with its next step", async () => {
    const b = sandbox();
    try {
      const provider = await createPlugin(b.env).open({ home: b.hub, log: () => {} });
      const first = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"] });
      mkdirSync(join(b.hub, "skills"), { recursive: true });
      writeFileSync(join(b.hub, "skills", ".setup.lock"), `${process.pid}\n`);
      const started = Date.now();
      const result = await provider.action({ action: "sync.apply", host: "claude", skills: ["yunmun"], confirmed: true, fingerprint: fp(first) });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(result.ok).toBe(false);
      expect("error" in result && result.error).toContain("is held by");
      expect("error" in result && result.error).toContain("Next: rm");
    } finally {
      b.cleanup();
    }
  });
});

describe("catalog panel (fake DOM)", () => {
  interface Node { tag: string; props: Record<string, unknown>; children: Node[]; value?: string; parent?: Node; replaceChildren(...c: Node[]): void; append(...c: Node[]): void; remove(): void; focus(): void }
  let active: Node | undefined;
  const make = (tag: string, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): Node => {
    const node: Node = {
      tag, props, children: [], value: props.value as string | undefined, parent: undefined,
      replaceChildren(...c) { for (const old of node.children) old.parent = undefined; node.children = []; node.append(...c); },
      append(...c) { for (const child of c) { child.parent = node; node.children.push(child); } },
      remove() { if (node.parent) node.parent.children = node.parent.children.filter((x) => x !== node); node.parent = undefined; },
      focus() { active = node; },
    };
    node.append(...kids.filter((k): k is Node => typeof k !== "string"));
    return node;
  };
  const attached = (node: Node, root: Node) => { for (let n: Node | undefined = node; n; n = n.parent) if (n === root) return true; return false; };
  const find = (node: Node, tag: string): Node | undefined => node.tag === tag ? node : node.children.map((c) => find(c, tag)).find(Boolean);

  test("the search input stays mounted and focused while typing and across polls; tags are shown", async () => {
    const mount = make("mount");
    let onSnap: (s: Record<string, unknown>) => void = () => {};
    const tables: { columns: { key: string }[]; rows: Record<string, string>[] }[] = [];
    const ui = {
      h: make, notice: () => make("notice"), empty: () => make("empty"), rows: () => make("rows"), row: () => make("row"), bars: () => make("bars"), button: () => make("button"),
      table: (t: (typeof tables)[number]) => { tables.push(t); return make("table"); },
    };
    const host = { ui, mount, onSnapshot: (cb: typeof onSnap) => { onSnap = cb; }, toast: () => { throw new Error("panel must not toast"); }, snapshot: () => { throw new Error("no extra snapshot"); } };
    // @ts-expect-error panel.js is browser JS without type declarations
    const mod = await import("../src/ui/panel.js");
    const view = mod.default(host);
    view.show("catalog", {});
    const snap = { skills: [{ name: "yunmun", description: "d", source: "core", tier: "core", tags: ["writing"], installable: true, hosts: [] }, { name: "other", description: "d", source: "core", tier: "core", tags: [], installable: true, hosts: [] }] };
    onSnap(snap);
    const input = find(mount, "input")!;
    input.focus();
    for (const text of ["w", "wr", "wri"]) {
      input.value = text;
      (input.props.oninput as () => void)();
      expect(find(mount, "input")).toBe(input);
      expect(attached(input, mount)).toBe(true);
      expect(active).toBe(input);
    }
    onSnap(snap);
    expect(find(mount, "input")).toBe(input);
    expect(attached(input, mount)).toBe(true);
    const last = tables.at(-1)!;
    expect(last.columns.map((c) => c.key)).toContain("tags");
    expect(last.rows.map((r) => r.name)).toEqual(["yunmun"]);
    expect(last.rows[0]!.tags).toBe("writing");
  });
});
