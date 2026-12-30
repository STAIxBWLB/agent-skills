import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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
      expect(output.contains).toEqual(rows.map((row, i) => `^${i + 1}: ${row.owner}$`));
      for (const row of rows) expect(prompt).toContain(`\`${row.owner}\``);
      expect(prompt).not.toContain("channel-routing");
      expect((spec.stubs ?? []).sort()).toEqual(host === "linked" ? readdirSync(join(repoRoot, "evals/stubs")).sort() : []);
    });

    test(`${dir} rejects extra, malformed and repeated lines`, () => {
      const good = rows.map((row, i) => `${i + 1}: ${row.owner}`);
      const rejected = (lines: string[]) => output.absent.some((re: string) => new RegExp(re, "m").test(`${lines.join("\n")}\n`));
      expect(rejected(good)).toBe(false);
      expect(rejected([...good, `${good.length + 1}: io-gws`])).toBe(true);
      expect(rejected([...good, "2: io-telegram"])).toBe(true);
      expect(rejected(["Decisions", ...good])).toBe(true);
    });
  }
}

test("the eval grader passes a complying agent and fails a violating one", () => {
  const run = (agent: string) => Bun.spawnSync(["node", "evals/run.mjs", "--runs", "1", "--agent", `evals/selftest/${agent}.sh`], { cwd: repoRoot });
  const comply = run("comply");
  expect(comply.exitCode).toBe(0);
  expect(run("violate").exitCode).toBe(1);
}, 60_000);
