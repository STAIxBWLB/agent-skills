import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeCatalog, addSource, applySetup, planSetup, undoSetup } from "../src/index.ts";
import { repoRoot, sandbox, writeSkill, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

const plan = (skills?: string[], target = "claude") =>
  planSetup({ target, catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills });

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

  test("unsupported hosts and the console target are refused", () => {
    for (const host of ["kimi", "jcode", "agy"]) {
      const r = box.run("setup", host, "--json");
      expect(r.code).toBe(1);
      expect(JSON.parse(r.err).code).toBe("unsupported_host");
    }
    expect(JSON.parse(box.run("setup", "console", "--json").err).code).toBe("not_available");
    expect(box.run("setup", "nope", "--json").code).toBe(2);
  });

  test("CLI: all hosts preview, --root, --apply then --undo", () => {
    const preview = JSON.parse(box.run("setup", "all", "--skills", "yunmun", "--json").out);
    expect(new Set(preview.rows.map((row: { host: string }) => row.host))).toEqual(new Set(["claude", "codex", "pi", "qwen", "opencode", "gemini"]));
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

  test("refused rows carry a next step when askill knows one", () => {
    applySetup(plan(["yunmun"]), box.skills);
    const moved = join(box.base, "moved"); mkdirSync(moved);
    const r = planSetup({ target: "claude", catalog: activeCatalog(repoRoot, box.skills), home: box.skills, env: box.env, skills: ["yunmun"], root: moved });
    expect(r.rows[0]!.code).toBe("profile-root-changed");
    expect(r.rows[0]!.next).toBe("askill setup claude --skills yunmun --retarget");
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
    expect(row.next).toContain("--root <dir outside ~/.maru>");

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
