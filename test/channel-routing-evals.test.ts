import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  return { exit: run.exitCode, log: run.stderr.toString() };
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
const init = (skills: string[]) => `echo '${JSON.stringify({ type: "system", subtype: "init", skills })}'`;
const writeEvent = 'printf \'{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"%s"}}]}}\\n\' ';
const catalog: string[] = JSON.parse(read("evals/channel-routing/catalog-en/expect.json")).skills;
const loaded = catalog.map(name => `eval:${name}`);
const variations: [name: string, extra: string, exit: number, log: string][] = [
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
      expect(run.log).toContain(log);
      expect(run.exit).toBe(exit);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
}
