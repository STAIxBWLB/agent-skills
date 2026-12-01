import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { activeCatalog, addSource, applySetup, AskillError, planSetup, selectHosts, undoSetup } from "../src/index.ts";
import { EntryRefusal } from "@staix/agent-hosts";
import { setupWrites } from "../src/setup.ts";
import { bin, repoRoot, sandbox, treeSnapshot, writeSkill, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

const plan = (skills?: string[], target = "claude") =>
  planSetup({ target, catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills });

const runHint = (next: string) => Bun.spawnSync(["sh", "-c", 'askill() { bun "$ASKILL_BIN" "$@"; }; ' + next], {
  env: { PATH: process.env.PATH ?? "", ...box.env, ASKILL_BIN: bin },
});

describe("askill setup", () => {
  test("preview writes nothing", () => {
    const preview = plan(["yunmun", "gaejosik"]);
    expect(preview.rows.map((row) => [row.name, row.change])).toEqual([["yunmun", "add"], ["gaejosik", "add"]]);
    expect(preview.rows[0]!.root).toBe(box.claudeRoot);
    expect(existsSync(box.hub)).toBe(false);
    expect(existsSync(box.claudeRoot)).toBe(false);
  });

  test("apply links owned skills and updates active/, undo removes only owned links", () => {
    const result = applySetup(plan(["yunmun"]), box.skills);
    expect(result.rows.map((row) => row.change)).toEqual(["add"]);
    const link = join(box.claudeRoot, "yunmun");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(join(link, "SKILL.md"))).toBe(true);
    expect(readlinkSync(join(box.skills, "active", "yunmun"))).toBe(join(repoRoot, "skills", "yunmun"));
    expect(readdirSync(join(box.skills, "receipts")).length).toBe(1);

    expect(plan(["yunmun"]).rows[0]!.change).toBe("unchanged");

    const undo = undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(undo.rows.map((row) => [row.name, row.change])).toEqual([["yunmun", "removed"]]);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(box.skills, "active", "yunmun"))).toBe(false);
  });

  test("tool markers, foreign links and unmanaged entries are preserved", () => {
    mkdirSync(join(box.claudeRoot, "yunmun"), { recursive: true });
    writeFileSync(join(box.claudeRoot, "yunmun", ".vmem-skill.json"), "{}");
    mkdirSync(join(box.claudeRoot, "gaejosik"), { recursive: true });
    writeFileSync(join(box.claudeRoot, "gaejosik", ".ahub-skill.json"), "{}");
    mkdirSync(join(box.claudeRoot, "hwp"), { recursive: true });
    symlinkSync("/nonexistent/elsewhere", join(box.claudeRoot, "canva-deck"));

    const preview = plan(["yunmun", "gaejosik", "canva-deck", "md2docx"]);
    const byName = Object.fromEntries(preview.rows.map((row) => [row.name, row]));
    expect(byName.yunmun!.code).toBe("skill-tool-marker");
    expect(byName.gaejosik!.code).toBe("skill-tool-marker");
    expect(byName["canva-deck"]!.code).toBe("foreign-skill-link");
    expect(byName.md2docx!.change).toBe("add");

    applySetup(preview, box.skills);
    undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(existsSync(join(box.claudeRoot, "yunmun", ".vmem-skill.json"))).toBe(true);
    expect(existsSync(join(box.claudeRoot, "gaejosik", ".ahub-skill.json"))).toBe(true);
    expect(existsSync(join(box.claudeRoot, "hwp"))).toBe(true);
    expect(readlinkSync(join(box.claudeRoot, "canva-deck"))).toBe("/nonexistent/elsewhere");
    expect(existsSync(join(box.claudeRoot, "md2docx"))).toBe(false);
  });

  test("undo leaves a link the user replaced", () => {
    applySetup(plan(["yunmun"]), box.skills);
    const link = join(box.claudeRoot, "yunmun");
    Bun.spawnSync(["rm", link]);
    symlinkSync("/tmp", link);
    const undo = undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(undo.rows[0]!.change).toBe("refused");
    expect(readlinkSync(link)).toBe("/tmp");
  });

  test("duplicate names are refused for setup until resolved", () => {
    const dup = join(box.base, "dup"); writeSkill(dup, "yunmun");
    addSource(box.skills, "dup", dup, "local", true);
    const row = plan(["yunmun"]).rows[0]!;
    expect(row.change).toBe("refused");
    expect(row.code).toBe("duplicate_source");
  });

  test.each([
    ["kimi", ".kimi-code/skills"],
    ["jcode", ".jcode/skills"],
    ["agy", ".gemini/antigravity-cli/skills"],
  ] as const)("%s resolves, installs and undoes its user skill link", (host, suffix) => {
    expect(selectHosts(host)).toEqual([host]);
    expect(selectHosts("all")).toContain(host);
    const root = join(box.home, suffix);
    const preview = box.run("setup", host, "--skills", "yunmun", "--json");
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.out).rows).toMatchObject([{ host, root, change: "add" }]);
    expect(existsSync(root)).toBe(false);
    expect(box.run("setup", host, "--skills", "yunmun", "--apply").code).toBe(0);
    const link = join(root, "yunmun");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(box.run("setup", host, "--skills", "yunmun", "--undo").code).toBe(0);
    expect(existsSync(link)).toBe(false);
  });

  test.each([["kimi", "KIMI_CODE_HOME"], ["jcode", "JCODE_HOME"]] as const)(
    "%s resolves its configured user root", (host, variable) => {
      const config = join(box.base, `${host} config`);
      box.env[variable] = config;
      const preview = box.run("setup", host, "--skills", "yunmun", "--json");
      expect(preview.code).toBe(0);
      expect(JSON.parse(preview.out).rows).toMatchObject([{ host, root: join(config, "skills"), change: "add" }]);
    },
  );

  test("Kimi rejects an absolute override with leading whitespace", () => {
    box.env.KIMI_CODE_HOME = " /abs";
    const preview = box.run("setup", "kimi", "--skills", "yunmun", "--json");
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.out).rows).toMatchObject([{
      host: "kimi", change: "refused", code: "relative-override", reason: expect.stringContaining("KIMI_CODE_HOME"),
    }]);
  });

  test("unknown hosts are refused", () => {
    expect(box.run("setup", "nope", "--json").code).toBe(2);
  });

  test("CLI: all hosts preview, --root, --apply then --undo", () => {
    const preview = JSON.parse(box.run("setup", "all", "--skills", "yunmun", "--json").out);
    expect(new Set(preview.rows.map((row: { host: string }) => row.host))).toEqual(new Set(["claude", "codex", "pi", "qwen", "opencode", "gemini", "kimi", "jcode", "agy"]));
    expect(existsSync(box.hub)).toBe(false);

    const custom = join(box.base, "custom-root");
    mkdirSync(custom);
    const applied = box.run("setup", "codex", "--skills", "yunmun", "--root", custom, "--apply", "--json");
    expect(applied.code).toBe(0);
    expect(lstatSync(join(custom, "yunmun")).isSymbolicLink()).toBe(true);
    expect(box.run("setup", "codex", "--undo", "--json").code).toBe(0);
    expect(existsSync(join(custom, "yunmun"))).toBe(false);
    expect(box.run("setup", "codex", "--apply", "--undo").code).toBe(2);
  });

  test("undo touches only active links it undid, and never a foreign active entry", () => {
    applySetup(plan(["yunmun"]), box.skills);
    const active = join(box.skills, "active");
    symlinkSync("/elsewhere", join(active, "stranger"));
    writeFileSync(join(active, "gaejosik"), "user file");
    applySetup(plan(["gaejosik"]), box.skills);
    expect(readFileSync(join(active, "gaejosik"), "utf8")).toBe("user file");

    undoSetup({ target: "codex", home: box.skills, env: box.env });
    expect(readlinkSync(join(active, "yunmun"))).toBe(join(repoRoot, "skills", "yunmun"));
    undoSetup({ target: "claude", home: box.skills, env: box.env });
    expect(existsSync(join(active, "yunmun"))).toBe(false);
    expect(readlinkSync(join(active, "stranger"))).toBe("/elsewhere");
    expect(readFileSync(join(active, "gaejosik"), "utf8")).toBe("user file");
  });

  test("undo validates --root like apply", () => {
    applySetup(plan(["yunmun"]), box.skills);
    const all = box.run("setup", "all", "--root", box.claudeRoot, "--undo", "--json");
    expect(all.code).toBe(2);
    expect(JSON.parse(all.err).code).toBe("usage");
    expect(box.run("setup", "claude", "--root", "rel/path", "--undo", "--json").code).toBe(2);
    expect(lstatSync(join(box.claudeRoot, "yunmun")).isSymbolicLink()).toBe(true);
  });

  test.each([true, false])("retarget hint applies to the requested root (explicit root: %s)", (explicit) => {
    const original = join(box.base, "custom A");
    const destination = explicit ? join(box.base, "custom B's skills") : box.claudeRoot;
    const rootArgs = explicit ? ["--root", destination] : [];
    expect(box.run("setup", "claude", "--root", original, "--skills", "yunmun", "--apply").code).toBe(0);
    const refused = box.run("setup", "claude", ...rootArgs, "--skills", "yunmun", "--apply", "--json");
    expect(refused.code).toBe(1);
    const [row] = JSON.parse(refused.out).rows;
    expect(row.code).toBe("profile-root-changed");
    expect(row.next).toContain("--retarget --apply");
    expect(runHint(row.next).exitCode).toBe(0);
    expect(existsSync(join(original, "yunmun"))).toBe(false);
    expect(existsSync(join(destination, "yunmun"))).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(!explicit);
  });

  test.each(["lock_held", "lock-held", "changed-since-preview"] as const)("%s retry applies only to its custom root", (code) => {
    const root = join(box.base, "retry root");
    const preview = planSetup({
      target: "claude", root, home: box.skills, env: box.env,
      catalog: activeCatalog(repoRoot, box.skills), skills: ["yunmun"],
    });
    const apply = spyOn(setupWrites, "applySkillEntry").mockImplementationOnce(() => {
      if (code === "lock_held") throw new AskillError(code, "transient failure");
      throw new EntryRefusal(code, "transient failure");
    });
    try {
      const [row] = applySetup(preview, box.skills).rows;
      expect(row?.code).toBe(code);
      expect(row?.next).toBe(`askill setup claude --skills yunmun --root '${root}' --apply`);
      expect(runHint(row!.next!).exitCode).toBe(0);
      expect(existsSync(join(root, "yunmun"))).toBe(true);
      expect(existsSync(box.claudeRoot)).toBe(false);
    } finally {
      apply.mockRestore();
    }
  });

  test("overlapping apply and undo runs keep each receipt and its active link together", async () => {
    const script = join(box.base, "race.ts");
    writeFileSync(script, `
import { activeCatalog, applySetup, planSetup, undoSetup } from ${JSON.stringify(join(repoRoot, "src", "index.ts"))};
const env = ${JSON.stringify(box.env)};
const home = ${JSON.stringify(box.skills)};
const mode = process.argv[2];
for (let i = 0; i < 6; i++) {
  if (mode === "apply") {
    applySetup(planSetup({ target: "claude", catalog: activeCatalog(${JSON.stringify(repoRoot)}, home), home, env, skills: ["yunmun"] }), home);
  } else {
    undoSetup({ target: "claude", home, env });
  }
}
`);
    const procs = ["apply", "undo", "apply", "undo"].map((mode) => Bun.spawn(["bun", script, mode], { stderr: "pipe" }));
    await Promise.all(procs.map((p) => p.exited));
    const receipt = readdirSync(join(box.skills, "receipts")).filter((f) => f.endsWith(".json")).length > 0;
    const active = existsSync(join(box.skills, "active", "yunmun"));
    const host = existsSync(join(box.claudeRoot, "yunmun"));
    expect(active).toBe(receipt);
    expect(host).toBe(receipt);
  });

  test("a host root that resolves into ~/.maru is refused as maru_root; apply and undo leave .maru byte-identical", () => {
    const maru = join(box.home, ".maru", "skills");
    mkdirSync(join(maru, "yunmun"), { recursive: true });
    writeFileSync(join(maru, "yunmun", "SKILL.md"), "maru's own copy\n");
    mkdirSync(join(box.home, ".qwen"), { recursive: true });
    symlinkSync(maru, join(box.home, ".qwen", "skills"));
    const snapshot = () => Bun.spawnSync(["sh", "-c", `cd "${join(box.home, ".maru")}" && find . -print | sort && find . -type f -exec cat {} +`]).stdout.toString();
    const before = snapshot();

    const preview = planSetup({ target: "qwen", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env });
    expect(preview.plans).toEqual([]);
    const row = preview.rows.find((r) => r.code === "maru_root")!;
    expect(row.reason).toContain(join(box.home, ".qwen", "skills"));
    expect(row.next).toBe("Point qwen's skill root outside ~/.maru, then retry the original setup operation");

    const apply = box.run("setup", "all", "--apply", "--json");
    expect(JSON.parse(apply.out).rows.some((r: { host: string; code?: string }) => r.host === "qwen" && r.code === "maru_root")).toBe(true);
    expect(box.run("setup", "qwen", "--root", maru, "--apply", "--json").code).toBe(1);
    box.run("setup", "all", "--undo", "--json");
    box.run("setup", "qwen", "--root", maru, "--undo", "--json");
    expect(snapshot()).toBe(before);

    const doctor = JSON.parse(box.run("doctor", "--json").out);
    const check = doctor.checks.find((c: { id: string }) => c.id === "root:qwen");
    expect(check.message).toContain("maru_root");
    expect(check.next).not.toContain("<physical");
  });

  test("without --skills, a source that failed to load is a refused source_error row", () => {
    const dir = join(box.base, "co");
    writeSkill(join(dir, "skills"), "beta");
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ skills: [{ name: "beta", path: "skills/beta" }] }));
    addSource(box.skills, "dev", dir, "core-override", true);
    writeFileSync(join(dir, "manifest.json"), "{ broken");
    const r = box.run("setup", "claude", "--json");
    const rows = JSON.parse(r.out).rows;
    expect(rows.some((row: { code?: string; name: string }) => row.code === "source_error" && row.name === "source:dev")).toBe(true);
  });

  test("apply refuses explicit or environment host roots inside the physical skills home", () => {
    const active = join(box.skills, "active");
    const receipts = join(box.skills, "receipts");
    for (const root of [box.skills, active, receipts]) {
      const result = box.run("setup", "claude", "--root", root, "--skills", "yunmun", "--apply", "--json");
      expect(result.code).toBe(1);
      expect(JSON.parse(result.out).rows[0]).toMatchObject({
        code: "state_root", reason: expect.stringContaining(root),
        next: expect.stringContaining("point the state link somewhere else"),
      });
      expect(existsSync(box.skills)).toBe(false);
    }

    box.env.CLAUDE_CONFIG_DIR = box.skills;
    const result = box.run("setup", "all", "--skills", "yunmun", "--apply", "--json");
    expect(result.code).toBe(1);
    const rows = JSON.parse(result.out).rows;
    expect(rows).toContainEqual(expect.objectContaining({ host: "claude", code: "state_root" }));
    expect(rows).toContainEqual(expect.objectContaining({ host: "codex", change: "add" }));
    expect(existsSync(join(box.skills, "skills"))).toBe(false);

    const sibling = `${box.skills}-old`;
    expect(box.run("setup", "claude", "--root", sibling, "--skills", "yunmun", "--apply").code).toBe(0);
    expect(existsSync(join(sibling, "yunmun"))).toBe(true);
    expect(box.run("setup", "claude", "--root", sibling, "--skills", "yunmun", "--undo").code).toBe(0);
    expect(existsSync(join(sibling, "yunmun"))).toBe(false);
  });

  test("apply rechecks a root alias that moved into the skills home after preview", () => {
    const alias = join(box.base, "root-alias");
    const original = join(box.base, "original-root");
    const active = join(box.skills, "active");
    mkdirSync(original);
    mkdirSync(active, { recursive: true });
    symlinkSync(original, alias);
    const options = {
      target: "claude", root: alias, skills: ["yunmun"],
      home: box.skills, env: box.env, catalog: activeCatalog(repoRoot, box.skills),
    };
    const preview = planSetup(options);
    expect(preview.plans).toHaveLength(1);
    rmSync(alias);
    symlinkSync(active, alias);
    const result = applySetup(preview, box.skills);
    const reason = expect.stringContaining(`${alias} resolves to ${active}`);
    expect(result.rows[0]).toMatchObject({ code: "state_root", reason });
    expect(planSetup(options).rows[0]).toMatchObject({ code: "state_root", reason });
    expect(readdirSync(original)).toEqual([]);
    expect(readdirSync(active)).toEqual([]);
    expect(existsSync(join(box.skills, "receipts"))).toBe(false);
  });

  test.each(["active", "receipts", "env"])("preview and apply refuse a host root used by redirected %s", (dir) => {
    mkdirSync(box.claudeRoot, { recursive: true });
    mkdirSync(box.skills, { recursive: true });
    const state = join(box.skills, dir);
    symlinkSync(box.claudeRoot, state);
    const expected = {
      change: "refused", code: "state_root",
      reason: expect.stringContaining(`${state} (resolves to ${box.claudeRoot})`),
    };
    const preview = plan(["yunmun"]);
    expect(preview.rows[0]).toMatchObject(expected);
    expect(preview.plans).toHaveLength(0);
    const result = box.run("setup", "claude", "--skills", "yunmun", "--apply", "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out).rows[0]).toMatchObject(expected);
    expect(readdirSync(box.claudeRoot)).toEqual([]);
    expect(readdirSync(box.skills)).toEqual([dir]);
  });

  test("apply rechecks a redirected active directory and permits unrelated destinations", () => {
    mkdirSync(box.claudeRoot, { recursive: true });
    mkdirSync(box.skills, { recursive: true });
    const active = join(box.skills, "active");
    const separate = join(box.base, "separate-active");
    mkdirSync(separate);
    symlinkSync(separate, active);
    const preview = plan(["yunmun"]);
    expect(preview.plans).toHaveLength(1);

    rmSync(active);
    symlinkSync(box.claudeRoot, active);
    expect(applySetup(preview, box.skills).rows[0]).toMatchObject({ change: "refused", code: "state_root" });
    expect(readdirSync(box.claudeRoot)).toEqual([]);
    expect(readdirSync(box.skills)).toEqual(["active"]);

    rmSync(active);
    symlinkSync(separate, active);
    expect(box.run("setup", "claude", "--skills", "yunmun", "--apply").code).toBe(0);
    expect(lstatSync(join(separate, "yunmun")).isSymbolicLink()).toBe(true);
    expect(box.run("setup", "claude", "--skills", "yunmun", "--undo").code).toBe(0);
    expect(readdirSync(box.claudeRoot)).toEqual([]);
    expect(readdirSync(separate)).toEqual([]);
    expect(readlinkSync(active)).toBe(separate);
  });

  test("a corrupt active.json refuses apply and undo before any link or receipt changes", () => {
    mkdirSync(box.skills, { recursive: true });
    const ledger = join(box.skills, "active.json");
    const active = join(box.skills, "active", "yunmun");
    const target = join(box.claudeRoot, "yunmun");
    const receipts = join(box.skills, "receipts");
    const corrupt = "{ not json";
    writeFileSync(ledger, corrupt);
    const result = applySetup(plan(["yunmun"]), box.skills);
    expect(result.rows[0]).toMatchObject({ change: "refused", code: "invalid_active" });
    expect(existsSync(target)).toBe(false);
    expect(existsSync(receipts)).toBe(false);
    expect(existsSync(active)).toBe(false);

    const doctor = box.run("doctor", "--json");
    expect(doctor.code).toBe(1);
    expect(JSON.parse(doctor.out).checks.find((c: { id: string }) => c.id === "active-ledger"))
      .toMatchObject({ level: "fail", next: expect.stringContaining("active.json.invalid") });

    writeFileSync(ledger, "{}");
    expect(box.run("setup", "claude", "--skills", "yunmun", "--apply").code).toBe(0);
    const original = readFileSync(ledger, "utf8");
    const receipt = join(receipts, readdirSync(receipts)[0]!);
    const before = readFileSync(receipt, "utf8");
    writeFileSync(ledger, corrupt);
    const undo = box.run("setup", "claude", "--skills", "yunmun", "--undo", "--json");
    expect(undo.code).toBe(1);
    expect(JSON.parse(undo.err)).toMatchObject({ code: "invalid_active" });
    expect(readFileSync(ledger, "utf8")).toBe(corrupt);
    expect(readFileSync(receipt, "utf8")).toBe(before);
    expect(lstatSync(target).isSymbolicLink()).toBe(true);
    expect(lstatSync(active).isSymbolicLink()).toBe(true);

    writeFileSync(ledger, original);
    expect(box.run("setup", "claude", "--skills", "yunmun", "--undo").code).toBe(0);
    for (const file of [target, active, receipt]) expect(lstatSync(file, { throwIfNoEntry: false })).toBeUndefined();
  });

  test("undo reports unreadable receipts outside its selection and still undoes valid ones", () => {
    const dir = join(box.skills, "receipts");
    const created = new Set<string>();
    for (const [index, name] of ["yunmun", "gaejosik"].entries()) {
      expect(box.run("setup", "codex", "--skills", name, "--apply").code).toBe(0);
      const file = readdirSync(dir).find((entry) => !created.has(entry))!;
      created.add(file);
      writeFileSync(join(dir, file), index === 0 ? "{bad" : "{}");
    }
    const before = readdirSync(dir).map((file) => [file, readFileSync(join(dir, file), "utf8")] as const);
    expect(box.run("setup", "claude", "--skills", "yunmun", "--apply").code).toBe(0);
    const result = box.run("setup", "claude", "--skills", "yunmun", "--undo", "--json");
    expect(result.code).toBe(1);
    const rows = JSON.parse(result.out).rows;
    expect(rows).toHaveLength(3);
    for (const [file, bytes] of before) {
      expect(rows.find((row: { root: string }) => row.root === join(dir, file))).toMatchObject({
        change: "refused", code: "invalid-receipt",
        reason: expect.stringContaining(join(dir, file)),
        next: expect.stringContaining("check the host link by hand"),
      });
      expect(readFileSync(join(dir, file), "utf8")).toBe(bytes);
    }
    expect(rows).toContainEqual(expect.objectContaining({ host: "claude", name: "yunmun", change: "removed" }));
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
    expect(existsSync(join(box.home, ".codex", "skills", "yunmun"))).toBe(true);
    expect(existsSync(join(box.skills, "active", "yunmun"))).toBe(true);
  });

  test("a foreign active link refuses that skill while other skills apply across hosts", () => {
    const active = join(box.skills, "active");
    mkdirSync(active, { recursive: true });
    symlinkSync(box.base, join(active, "yunmun"));
    const result = box.run("setup", "all", "--skills", "yunmun,gaejosik", "--apply", "--json");
    expect(result.code).toBe(1);
    const rows = JSON.parse(result.out).rows;
    expect(rows.find((row: { host: string; name: string }) => row.host === "claude" && row.name === "yunmun"))
      .toMatchObject({ change: "refused", code: "active-foreign", next: expect.stringContaining("move it aside") });
    const applied = rows.filter((row: { name: string; change: string }) => row.name === "gaejosik" && row.change === "add");
    expect(applied.length).toBeGreaterThan(1);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
    expect(readdirSync(join(box.skills, "receipts"))).toHaveLength(applied.length);
    expect(readlinkSync(join(active, "yunmun"))).toBe(box.base);
  });

  test("retarget never removes a prior link recorded inside ~/.maru", () => {
    const maru = join(box.home, ".maru", "skills");
    mkdirSync(maru, { recursive: true });
    // An earlier askill (or a host root later moved) recorded the link under ~/.maru.
    const old = join(box.base, "old-root");
    mkdirSync(old);
    applySetup(planSetup({ target: "codex", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills: ["yunmun"], root: old }), box.skills);
    Bun.spawnSync(["sh", "-c", `mv "${join(old, "yunmun")}" "${join(maru, "yunmun")}"`]);
    const dir = join(box.skills, "receipts");
    const file = readdirSync(dir).find((f) => f.endsWith(".json"))!;
    const receipt = JSON.parse(readFileSync(join(dir, file), "utf8"));
    receipt.installed.targetPath = join(maru, "yunmun");
    writeFileSync(join(dir, file), JSON.stringify(receipt));
    const before = readlinkSync(join(maru, "yunmun"));

    const fresh = join(box.base, "new-root");
    mkdirSync(fresh);
    const preview = planSetup({ target: "codex", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills: ["yunmun"], root: fresh, retarget: true });
    expect(preview.plans).toEqual([]);
    expect(preview.rows[0]!.code).toBe("maru_root");
    expect(preview.rows[0]!.next).toBe(`mv ${join(dir, file)} ${join(dir, file)}.maru`);
    applySetup(preview, box.skills);
    expect(box.run("setup", "codex", "--skills", "yunmun", "--root", fresh, "--retarget", "--apply", "--json").code).toBe(1);
    expect(readlinkSync(join(maru, "yunmun"))).toBe(before);
    expect(existsSync(join(fresh, "yunmun"))).toBe(false);
  });
  test("preview, a previously prepared apply, and undo guard pending receipt paths", () => {
    const options = {
      target: "claude",
      catalog: activeCatalog(repoRoot, box.skills),
      home: box.skills,
      env: box.env,
      skills: ["yunmun"],
    };
    applySetup(planSetup(options), box.skills);
    const preview = planSetup(options);
    expect(preview.plans).toHaveLength(1);

    const maru = join(box.home, ".maru", "skills");
    mkdirSync(maru, { recursive: true });
    const sentinel = join(maru, "sentinel.txt");
    writeFileSync(sentinel, "legacy bytes");
    const dir = join(box.skills, "receipts");
    const file = join(dir, readdirSync(dir).find((name) => name.endsWith(".json"))!);
    const receipt = JSON.parse(readFileSync(file, "utf8"));
    receipt.pending = {
      temporary: { ...receipt.installed, targetPath: join(box.claudeRoot, ".agent-hosts-skill-00000000-0000-0000-0000-000000000000.tmp") },
      previous: { ...receipt.installed, targetPath: join(maru, "yunmun") },
    };
    const receiptBytes = JSON.stringify(receipt);
    writeFileSync(file, receiptBytes);

    const blocked = planSetup(options);
    expect(blocked.plans).toEqual([]);
    expect(blocked.rows[0]).toMatchObject({
      code: "maru_root",
      next: `mv ${file} ${file}.maru`,
    });
    expect(applySetup(preview, box.skills).rows[0]?.code).toBe("maru_root");
    expect(undoSetup(options).rows[0]?.code).toBe("maru_root");
    expect(readFileSync(file, "utf8")).toBe(receiptBytes);
    expect(readdirSync(maru)).toEqual(["sentinel.txt"]);
    expect(readFileSync(sentinel, "utf8")).toBe("legacy bytes");
  });

});

test.each(["apply", "undo"] as const)("%s refuses relinked setup state without changing Maru", (action) => {
  for (const state of ["active", "receipts", "env", "home"]) {
    const local = sandbox();
    try {
      const maru = join(local.home, ".maru", "skills");
      mkdirSync(maru, { recursive: true, mode: 0o755 });
      writeFileSync(join(maru, "sentinel"), "legacy");
      const options = { target: "claude", home: local.skills, env: local.env, skills: ["yunmun"] };
      const preview = planSetup({ ...options, catalog: activeCatalog(repoRoot, local.skills) });
      if (action === "undo") applySetup(preview, local.skills);
      mkdirSync(local.skills, { recursive: true });
      const path = state === "home" ? local.skills : join(local.skills, state);
      const destination = existsSync(path) ? join(maru, state) : maru;
      if (destination !== maru) renameSync(path, destination);
      symlinkSync(destination, path);
      const before = treeSnapshot(maru);
      const run = () => action === "apply" ? applySetup(preview, local.skills) : undoSetup(options);
      expect(run).toThrow(expect.objectContaining({ code: "maru_root", next: expect.any(String) }));
      expect(treeSnapshot(maru)).toEqual(before);
      expect(existsSync(join(local.claudeRoot, "yunmun"))).toBe(action === "undo");
    } finally {
      local.cleanup();
    }
  }
});

test("apply refuses state relinked while waiting without touching Maru", () => {
  const maru = join(box.home, ".maru", "skills");
  mkdirSync(maru, { recursive: true, mode: 0o755 });
  writeFileSync(join(maru, "sentinel"), "legacy");
  mkdirSync(box.skills, { recursive: true });
  const lock = join(box.skills, ".setup.lock");
  const active = join(box.skills, "active");
  writeFileSync(lock, String(process.pid));
  const preview = plan(["yunmun"]);
  const before = treeSnapshot(maru);
  const wait = spyOn(Atomics, "wait").mockImplementationOnce(() => {
    symlinkSync(maru, active);
    rmSync(lock);
    return "timed-out";
  });
  try {
    expect(() => applySetup(preview, box.skills)).toThrow(expect.objectContaining({ code: "maru_root" }));
    expect(wait).toHaveBeenCalledTimes(1);
    expect(treeSnapshot(maru)).toEqual(before);
    expect(existsSync(box.claudeRoot)).toBe(false);
  } finally {
    wait.mockRestore();
  }
});

test.each(["add", "replace", "unchanged", "second-host"] as const)(
  "apply restores the pre-row active state when agent-hosts refuses %s", (scenario) => {
    if (scenario !== "add") applySetup(plan(["yunmun"]), box.skills);
    if (scenario === "replace" || scenario === "second-host") {
      const source = join(box.base, "override");
      writeSkill(join(source, "skills"), "yunmun");
      writeFileSync(join(source, "manifest.json"), JSON.stringify({ skills: [{ name: "yunmun", path: "skills/yunmun", tags: [] }] }));
      addSource(box.skills, "override", source, "core-override", true, box.env);
    }
    const target = scenario === "second-host" ? "codex" : "claude";
    const preview = plan(["yunmun"], target);
    expect(preview.rows[0]?.change).toBe(scenario === "second-host" ? "add" : scenario);
    const active = join(box.skills, "active", "yunmun");
    const ledger = join(box.skills, "active.json");
    const before = [active, ledger].map((file) => existsSync(file) ? treeSnapshot(file) : undefined);
    const hostLink = join(target === "claude" ? box.claudeRoot : join(box.home, ".codex", "skills"), "yunmun");
    mkdirSync(join(hostLink, ".."), { recursive: true });
    rmSync(hostLink, { force: true });
    symlinkSync(box.base, hostLink);
    expect(applySetup(preview, box.skills).rows[0]).toMatchObject({ change: "refused", next: expect.stringContaining("--apply") });
    const after = [active, ledger].map((file) => existsSync(file) ? treeSnapshot(file) : undefined);
    expect(after[0]).toEqual(before[0]);
    expect(JSON.parse(existsSync(ledger) ? readFileSync(ledger, "utf8") : "{}"))
      .toEqual(before[1] ? JSON.parse((before[1] as [number, string])[1]) : {});
    expect(readlinkSync(hostLink)).toBe(box.base);
  },
);

test.skipIf(process.getuid?.() === 0)("read-only active directory prevents apply from touching the host", () => {
  const active = join(box.skills, "active");
  mkdirSync(active, { recursive: true });
  chmodSync(active, 0o500);
  try {
    expect(applySetup(plan(["yunmun"]), box.skills).rows[0]).toMatchObject({ change: "refused", next: expect.stringContaining("--apply") });
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
    expect(readdirSync(active)).toEqual([]);
    expect(readdirSync(join(box.skills, "receipts"))).toEqual([]);
  } finally {
    chmodSync(active, 0o700);
  }
});

test("ledger write failure rolls back the active link before touching the host", () => {
  const hook = spyOn(setupWrites, "writeAtomic").mockImplementationOnce(() => { throw new Error("ledger publication failed"); });
  try {
    expect(applySetup(plan(["yunmun"]), box.skills).rows[0]).toMatchObject({ change: "refused", next: expect.stringContaining("--apply") });
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
    expect(existsSync(join(box.skills, "active", "yunmun"))).toBe(false);
    expect(readdirSync(join(box.skills, "receipts"))).toEqual([]);
  } finally {
    hook.mockRestore();
  }
});

test.each(["restored receipt", "pending receipt", "unreadable receipt"])(
  "failed replace distinguishes an unchanged host link with a %s", (scenario) => {
    expect(applySetup(plan(["yunmun"]), box.skills).rows[0]?.change).toBe("add");
    const host = join(box.claudeRoot, "yunmun");
    const active = join(box.skills, "active", "yunmun");
    const ledger = join(box.skills, "active.json");
    const originalActive = readlinkSync(active);
    const originalLedger = readFileSync(ledger, "utf8");
    const originalHost = lstatSync(host);
    const oldTarget = readlinkSync(host);
    const dir = join(box.skills, "receipts");
    const file = join(dir, readdirSync(dir)[0]!);
    const oldReceipt = readFileSync(file);
    const oldInode = lstatSync(file).ino;

    const source = join(box.base, "override");
    const newSkill = writeSkill(join(source, "skills"), "yunmun");
    writeFileSync(join(source, "manifest.json"), JSON.stringify({ skills: [{ name: "yunmun", path: "skills/yunmun", tags: [] }] }));
    addSource(box.skills, "override", source, "core-override", true, box.env);
    const preview = plan(["yunmun"]);
    expect(preview.rows[0]?.change).toBe("replace");

    const hook = spyOn(setupWrites, "applySkillEntry").mockImplementationOnce(() => {
      if (scenario === "unreadable receipt") {
        rmSync(file);
        mkdirSync(file);
      } else {
        let bytes = oldReceipt;
        if (scenario === "pending receipt") {
          const receipt = JSON.parse(oldReceipt.toString());
          const temporary = join(box.claudeRoot, ".agent-hosts-skill-00000000-0000-0000-0000-000000000000.tmp");
          const target = relative(box.claudeRoot, newSkill);
          symlinkSync(target, temporary);
          const staged = lstatSync(temporary);
          const link = { targetPath: temporary, link: target,
            device: String(staged.dev), inode: String(staged.ino), birth: String(staged.birthtimeMs) };
          receipt.pending = { previous: receipt.installed, temporary: link };
          receipt.installed = { ...link, targetPath: host };
          bytes = Buffer.from(JSON.stringify(receipt));
        }
        const stagedReceipt = join(dir, "staged-receipt");
        writeFileSync(stagedReceipt, bytes);
        renameSync(stagedReceipt, file);
      }
      throw new Error("replace failed before host rename");
    });
    try {
      const [row] = applySetup(preview, box.skills).rows;
      const retry = `askill setup claude --skills yunmun --root ${box.claudeRoot} --apply`;
      expect(row?.change).toBe("refused");
      expect(lstatSync(host).ino).toBe(originalHost.ino);
      expect(readlinkSync(host)).toBe(oldTarget);
      if (scenario === "restored receipt") {
        expect(lstatSync(file).ino).not.toBe(oldInode);
        expect(readFileSync(file)).toEqual(oldReceipt);
        expect(row?.next).toBe(retry);
        expect(readlinkSync(active)).toBe(originalActive);
        expect(readFileSync(ledger, "utf8")).toBe(originalLedger);
      } else {
        expect(row?.reason).toContain("host and receipt could not be verified");
        expect(row?.next).toContain("Verify the host link and receipt");
        expect(row?.next).toContain(retry);
        expect(readlinkSync(active)).toBe(newSkill);
        expect(JSON.parse(readFileSync(ledger, "utf8")).yunmun).toBe(newSkill);
      }
    } finally {
      hook.mockRestore();
    }
  },
);

test("apply keeps matching active state after a host publication throws after rename", () => {
  const apply = setupWrites.applySkillEntry;
  const hook = spyOn(setupWrites, "applySkillEntry").mockImplementationOnce((preview) => {
    apply(preview);
    const dir = join(box.skills, "receipts");
    const file = join(dir, readdirSync(dir)[0]!);
    const receipt = JSON.parse(readFileSync(file, "utf8"));
    receipt.pending = {
      previous: null,
      temporary: { ...receipt.installed, targetPath: join(box.claudeRoot, ".agent-hosts-skill-00000000-0000-0000-0000-000000000000.tmp") },
    };
    writeFileSync(file, JSON.stringify(receipt));
    throw new Error("receipt commit failed after rename");
  });
  try {
    const result = applySetup(plan(["yunmun"]), box.skills);
    expect(result.rows[0]).toMatchObject({ change: "refused", reason: expect.stringContaining("matching active state"), next: expect.stringContaining("--apply") });
    expect(JSON.parse(readFileSync(join(box.skills, "active.json"), "utf8")).yunmun)
      .toBe(readlinkSync(join(box.skills, "active", "yunmun")));
    expect(box.run("setup", "claude", "--skills", "yunmun", "--apply").code).toBe(0);
  } finally {
    hook.mockRestore();
  }
});

test.each([
  { failure: "read-only active", rootOnly: false },
  { failure: "ledger write", rootOnly: false },
  { failure: "ledger write", rootOnly: true },
])("undo can retry after $failure during cleanup (root specified: $rootOnly)", ({ failure, rootOnly }) => {
  if (failure === "read-only active" && process.getuid?.() === 0) return;
  applySetup(plan(["yunmun"]), box.skills);
  const undo = { target: "claude", skills: ["yunmun"], home: box.skills, env: box.env };
  const active = join(box.skills, "active");
  const hook = failure === "ledger write"
    ? spyOn(setupWrites, "writeAtomic").mockImplementationOnce(() => { throw new Error("cleanup blocked"); })
    : undefined;
  if (!hook) chmodSync(active, 0o500);
  try {
    const first = undoSetup(rootOnly ? { ...undo, root: box.claudeRoot } : undo);
    expect(first.rows.map((row) => row.change)).toEqual(["removed", "refused"]);
    expect(first.rows[1]?.next).toContain("--undo");
    expect(readdirSync(join(box.skills, "receipts"))).toEqual([]);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
  } finally {
    hook?.mockRestore();
    chmodSync(active, 0o700);
  }
  expect(undoSetup({ ...undo, root: box.claudeRoot }).rows).toEqual([]);
  expect(undoSetup({ ...undo, skills: ["gaejosik"] }).rows).toEqual([]);
  expect(undoSetup(undo).rows[0]).toMatchObject({ name: "yunmun", change: "removed" });
  expect(existsSync(join(active, "yunmun"))).toBe(false);
  expect(JSON.parse(readFileSync(join(box.skills, "active.json"), "utf8"))).toEqual({});
});

test("duplicate selected skills install once", () => {
  const result = box.run("setup", "claude", "--skills", "yunmun,yunmun", "--apply", "--json");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).rows).toHaveLength(1);
});

test("apply keeps completed rows when a later row sees state relinked into Maru", () => {
  const maru = join(box.home, ".maru", "skills");
  const active = join(box.skills, "active");
  mkdirSync(maru, { recursive: true, mode: 0o755 });
  writeFileSync(join(maru, "sentinel"), "legacy");
  const before = treeSnapshot(maru);
  const apply = setupWrites.applySkillEntry;
  const hook = spyOn(setupWrites, "applySkillEntry").mockImplementationOnce((preview) => {
    const result = apply(preview);
    renameSync(active, join(box.base, "former-active"));
    symlinkSync(maru, active);
    return result;
  });
  try {
    const result = applySetup(plan(["yunmun", "gaejosik"]), box.skills);
    expect(result.rows).toMatchObject([
      { name: "yunmun", change: "add" },
      { name: "gaejosik", change: "refused", code: "maru_root" },
    ]);
    expect(treeSnapshot(maru)).toEqual(before);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(true);
    expect(existsSync(join(box.claudeRoot, "gaejosik"))).toBe(false);
  } finally {
    hook.mockRestore();
  }
});

test.skipIf(process.getuid?.() === 0)("undo leaves owned active state intact when receipts cannot be enumerated", () => {
  applySetup(plan(["yunmun"]), box.skills);
  const receipts = join(box.skills, "receipts");
  const active = join(box.skills, "active", "yunmun");
  const ledger = join(box.skills, "active.json");
  const before = [treeSnapshot(active), treeSnapshot(ledger)];
  chmodSync(receipts, 0o000);
  try {
    expect(() => undoSetup({ target: "claude", home: box.skills, env: box.env })).toThrow();
    expect([treeSnapshot(active), treeSnapshot(ledger)]).toEqual(before);
  } finally {
    chmodSync(receipts, 0o700);
  }
});

test.skipIf(process.getuid?.() === 0)("apply explains how to repair active state when rollback is blocked", () => {
  const active = join(box.skills, "active");
  const hook = spyOn(setupWrites, "applySkillEntry").mockImplementationOnce(() => {
    chmodSync(active, 0o500);
    throw new Error("host write failed");
  });
  try {
    const result = applySetup(plan(["yunmun"]), box.skills);
    expect(result.rows[0]).toMatchObject({
      change: "refused",
      reason: expect.stringContaining("active state could not be fully restored"),
      next: expect.stringContaining("active.json entry to absent"),
    });
    expect(lstatSync(join(active, "yunmun")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(box.claudeRoot, "yunmun"))).toBe(false);
  } finally {
    hook.mockRestore();
    if (existsSync(active)) chmodSync(active, 0o700);
  }
});

test("apply refuses a preview built for another receipts directory", () => {
  const preview = plan(["yunmun"]);
  const other = join(box.base, "other-state");
  expect(applySetup(preview, other).rows[0]).toMatchObject({
    change: "refused", code: "invalid_preview", next: expect.stringContaining("new setup preview"),
  });
  expect(existsSync(box.claudeRoot)).toBe(false);
  expect(existsSync(box.skills)).toBe(false);
  expect(readdirSync(other)).toEqual([]);
});
