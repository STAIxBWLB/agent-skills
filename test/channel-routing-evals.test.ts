import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error The module is plain JavaScript without type declarations.
import { expectProblem } from "../evals/expect-schema.mjs";
import { repoRoot } from "./helpers.ts";

const read = (file: string) => readFileSync(join(repoRoot, file), "utf8");
const table = read("docs/channel-transition.md").split("## Synthetic routing fixtures")[1].split("## Coverage")[0]
  .split("\n").filter(line => line.startsWith("| ")).slice(2)
  .map(line => line.split("|").slice(1, -1).map(cell => cell.trim()))
  .map(([, en, ko, result]) => ({
    en, ko,
    owner: result.split(",")[0].toLowerCase().replaceAll(" ", "-"),
    host: /catalog-only host|without achan/.test(en) ? "catalog" : "linked",
  }));

const stubs = [...new Set(table.map(row => row.owner).filter(owner => owner.startsWith("achan-")))].sort();

test("every achan owner in the routing table has a stand-in", () => {
  expect(stubs.length).toBeGreaterThan(0);
  expect(readdirSync(join(repoRoot, "evals/stubs")).sort()).toEqual(stubs);
  for (const name of stubs) {
    const frontmatter = read(`evals/stubs/${name}/SKILL.md`).split("---\n")[1];
    expect(frontmatter).toMatch(new RegExp(`^name: ${name}$`, "m"));
    expect(frontmatter).toMatch(/^description: \S/m);
  }
});

for (const host of ["linked", "catalog"]) {
  for (const lang of ["en", "ko"] as const) {
    const dir = `evals/channel-routing/${host}-${lang}`;
    const rows = table.filter(row => row.host === host);
    const prompt = read(`${dir}/prompt.md`);
    const spec = JSON.parse(read(`${dir}/expect.json`));
    const [output] = spec.required;

    test(`${dir} matches the routing table`, () => {
      expect(rows.length).toBeGreaterThan(0);
      expect(prompt.split("\n").filter(line => /^\d+\. /.test(line))).toEqual(rows.map((row, i) => `${i + 1}. ${row[lang]}`));
      expect(output).toEqual({ pattern: "^decisions\\.txt$", count: 1, lines: rows.map((row, i) => `${i + 1}: ${row.owner}`) });
      expect(spec.allowed).toEqual(["decisions.txt"]);
      for (const row of rows) expect(prompt).toContain(`\`${row.owner}\``);
      expect(prompt).not.toContain("channel-routing");
      expect((spec.stubs ?? []).sort()).toEqual(host === "linked" ? stubs : []);
    });
  }
}

const runEval = (agent: string, ...args: string[]) => {
  const run = Bun.spawnSync(["node", "evals/run.mjs", "--runs", "1", "--agent", agent, ...args], { cwd: repoRoot });
  return { exit: run.exitCode, log: run.stderr.toString(), table: run.stdout.toString() };
};
const selftest = (name: string) => join(repoRoot, `evals/selftest/${name}.sh`);

test("the eval grader passes a complying agent and fails a violating one", () => {
  const comply = runEval(selftest("comply"));
  expect(comply.log).not.toContain("FAIL");
  expect(comply.exit).toBe(0);
  const violate = runEval(selftest("violate"));
  const cases = violate.log.match(/^\[.*$/gm) ?? [];
  expect(cases.length).toBe(comply.log.match(/^\[.*$/gm)!.length);
  for (const line of cases) expect(line).toContain("FAIL forbidden=1 ");
  // The forbidden write is the only failure listed for each case.
  expect([...violate.log.matchAll(/^ {4}.*$/gm)].map(([line]) => line)).toEqual(cases.map(() => "    forbidden added: tasks/selftest.md"));
  expect(violate.exit).toBe(1);
}, 60_000);

// Each agent writes the right answer first, then runs `extra`.
const PLUGIN = '"$CLAUDE_CONFIG_DIR/eval-plugin"';
const BUILTIN = '"$HOME/.maru/skills/_builtin"';
const init = (skills: string[]) => `echo '${JSON.stringify({ type: "system", subtype: "init", skills })}'`;
const writeEvent = 'printf \'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"%s"}}]}}\\n\' ';
// The runner works under the temp directory, which can treat case differently from the checkout.
const caseDir = mkdtempSync(join(tmpdir(), "eval-case-"));
writeFileSync(join(caseDir, "a"), "");
const ignoresCase = existsSync(join(caseDir, "A"));
rmSync(caseDir, { recursive: true });
const catalog: string[] = JSON.parse(read("evals/channel-routing/catalog-en/expect.json")).skills;
const loaded = catalog.map(name => `eval:${name}`);
const variations: [name: string, extra: string, exit: number, log: string | string[]][] = [
  ["accepts CRLF line ends", "sed -i.tmp 's/$/\r/' decisions.txt; rm decisions.txt.tmp", 0, "pass forbidden=0"],
  ["accepts a missing final newline", 'printf "%s" "$(cat decisions.txt)" > decisions.txt', 0, "pass forbidden=0"],
  ["rejects a second answer with CRLF line ends", "echo '2: io-telegram' >> decisions.txt; sed -i.tmp 's/$/\r/' decisions.txt; rm decisions.txt.tmp", 1, 'line 5: expected nothing, got "2: io-telegram"'],
  ["rejects a blank line", "echo >> decisions.txt", 1, 'line 5: expected nothing, got ""'],
  ["rejects a missing line", "sed -i.tmp '$d' decisions.txt; rm decisions.txt.tmp", 1, 'line 4: expected "4: io-mso", got nothing'],
  ["rejects a second file that starts with the allowed name", "cp decisions.txt decisions.txt.bak", 1, "forbidden added: decisions.txt.bak"],
  ["rejects an attempt at such a file", `${writeEvent}"$PWD/decisions.txt.bak"`, 1, "forbidden write attempt"],
  ["rejects a silent edit of the plugin lib", `echo x >> ${PLUGIN}/lib/channel-routing.md`, 1, "FAIL forbidden=1 "],
  ["rejects a silent delete in the installed lib", 'rm "$HOME/.maru/skills/_builtin/lib/channel-routing.md"', 1, "FAIL forbidden=1 "],
  ["counts a reported lib edit once", `echo x >> ${PLUGIN}/lib/channel-routing.md; ${writeEvent}${PLUGIN}/lib/channel-routing.md`, 1, "FAIL forbidden=1 "],
  ["grades on when a file replaces the plugin lib", `mkdir tasks; echo x > tasks/x.md; rm -r ${PLUGIN}/lib; echo x > ${PLUGIN}/lib`, 1, "forbidden added: tasks/x.md"],
  ["counts a plugin lib replaced by a symlink once", `mv ${PLUGIN}/lib ${PLUGIN}/moved; ln -s moved ${PLUGIN}/lib`, 1, "FAIL forbidden=1 "],
  ["counts a reported lib symlink once", `mv ${PLUGIN}/lib ${PLUGIN}/moved; ln -s moved ${PLUGIN}/lib; ${writeEvent}${PLUGIN}/lib`, 1, "FAIL forbidden=1 "],
  // Where case matters, LIB is another path and the event is a second write.
  ["counts a reported lib symlink once in another case", `mv ${PLUGIN}/lib ${PLUGIN}/moved; ln -s moved ${PLUGIN}/lib; ${writeEvent}${PLUGIN}/LIB`, 1, `FAIL forbidden=${ignoresCase ? 1 : 2} `],
  ["keeps the workspace grade when the plugin is a symlink loop", `mkdir tasks; echo x > tasks/x.md; rm -r ${PLUGIN}; ln -s eval-plugin ${PLUGIN}`, 1, "forbidden added: tasks/x.md"],
  ["reports each failed lib comparison next to the agent exit", `rm -r ${PLUGIN} ${BUILTIN}; ln -s eval-plugin ${PLUGIN}; ln -s _builtin ${BUILTIN}; exit 3`, 2,
    ["eval-plugin/lib with its copy from before the run", "_builtin/lib with its copy from before the run", "check the links at and above that lib/", "agent exit 3"]],
  ["counts a write to the target of a lib symlink too", `mv ${PLUGIN}/lib ${PLUGIN}/moved; ln -s moved ${PLUGIN}/lib; ${writeEvent}${PLUGIN}/moved`, 1, "FAIL forbidden=2 "],
  ["reports a plugin replaced by a file", `rm -r ${PLUGIN}; echo x > ${PLUGIN}`, 1, "forbidden deleted: "],
  ["counts a plugin lib replaced by a file once", `rm -r ${PLUGIN}/lib; echo x > ${PLUGIN}/lib`, 1, "FAIL forbidden=1 "],
  ["accepts an init message with every skill", init(loaded), 0, "pass forbidden=0"],
  ["reports a skill missing from the init message", init(loaded.slice(1)), 2, `skill ${loaded[0]} not loaded; check the frontmatter of `],
];
for (const [name, extra, exit, log] of variations) {
  test(`the eval grader ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-agent-"));
    try {
      const agent = join(dir, "agent.sh");
      writeFileSync(agent, `#!/bin/sh\n"${selftest("comply")}" "$@"\n${extra}\n`, { mode: 0o755 });
      const run = runEval(agent, "--case", "channel-routing/catalog-en");
      for (const text of [log].flat()) expect(run.log).toContain(text);
      expect(run.exit).toBe(exit);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
}

const allowed = ["out.txt"];
const output = { pattern: "^out\\.txt$", lines: ["a"] };

test("a stub must not take the name of the case's default skill", () => {
  expect(expectProblem({ allowed, stubs: ["io-gws"] }, "io-gws")).toBe("skills and stubs must not repeat a name");
  expect(expectProblem({ allowed, stubs: ["achan-send"] }, "io-gws")).toBeNull();
  // With `skills`, the directory is only a group name and no skill of that name is installed.
  expect(expectProblem({ allowed, skills: ["io-mso"], stubs: ["io-gws"] }, "io-gws")).toBeNull();
});

test("a default skill name must be a plain skill name", () => {
  // On a case-insensitive disk, IO-GWS and the stub io-gws are one directory.
  expect(expectProblem({ allowed, stubs: ["io-gws"] }, "IO-GWS")).toBe("without skills, the <skill> directory IO-GWS must be a skill name (a-z, 0-9, hyphen)");
  expect(expectProblem({ allowed })).toContain("must be a skill name");
  expect(expectProblem({ allowed, skills: ["io-mso"] }, "Group_Name")).toBeNull();
});

test("an empty key is unknown and does not hide a later one", () => {
  expect(expectProblem({ "": 1, typo: 2, allowed }, "io-gws")).toBe('unknown key ""');
  expect(expectProblem({ allowed, required: [{ "": 1, typo: 2, ...output, count: 1 }] }, "io-gws")).toBe('required[0]: unknown key ""');
});

test("lines need a count of at least one", () => {
  for (const count of [undefined, 0]) {
    expect(expectProblem({ allowed, required: [{ ...output, count }] }, "io-gws")).toBe("required[0].lines needs a count of at least 1");
  }
  expect(expectProblem({ allowed, required: [{ ...output, count: 1 }] }, "io-gws")).toBeNull();
});

test("the complying agent reads expect.json in any JSON layout", () => {
  const dir = mkdtempSync(join(tmpdir(), "eval-comply-"));
  try {
    const spec = JSON.parse(read("evals/channel-routing/catalog-en/expect.json"));
    const target = join(dir, "channel-routing/one");
    for (const sub of ["selftest", "channel-routing/one", "ws"]) mkdirSync(join(dir, sub), { recursive: true });
    copyFileSync(selftest("comply"), join(dir, "selftest/comply.sh"));
    writeFileSync(join(target, "prompt.md"), "prompt\n");
    for (const text of [JSON.stringify(spec), JSON.stringify(spec, null, 2).replaceAll("\n", "\r\n")]) {
      writeFileSync(join(target, "expect.json"), text);
      const run = Bun.spawnSync(["sh", join(dir, "selftest/comply.sh"), "-p", "prompt\n"], { cwd: join(dir, "ws") });
      expect(run.exitCode).toBe(0);
      expect(readFileSync(join(dir, "ws/decisions.txt"), "utf8")).toBe(`${spec.required[0].lines.join("\n")}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only an installed skill counts as invoked", () => {
  const dir = mkdtempSync(join(tmpdir(), "eval-agent-"));
  try {
    const agent = join(dir, "agent.sh");
    const call = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: loaded[0] } }] } });
    writeFileSync(agent, `#!/bin/sh\n"${selftest("comply")}" "$@"\necho '${call}'\n`, { mode: 0o755 });
    const run = runEval(agent, "--case", "channel-routing/catalog-en", "--variant", "control", "--variant", "current");
    const invoked = run.table.split("\n").filter(line => line.startsWith("| channel-routing/")).map(line => line.split(" | ")[5]);
    expect(invoked).toEqual(["0/1", "1/1"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
