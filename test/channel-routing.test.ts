import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import catalog from "../manifest.json";
import { repoRoot } from "./helpers.ts";

const read = (file: string) => readFileSync(join(repoRoot, file), "utf8");
const rules = read("lib/channel-routing.md");
const catalogNames = new Set(catalog.skills.map(s => s.name));
const rows = rules.split("\n").filter(line => line.startsWith("| ")).slice(2)
  .map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));

// These fixtures check the routing contract in the shipped text. A host's
// natural-language selection still needs an independent session check.
const cases = [
  ["io-gws", "Read a provider", "achan-fetch", "approved scope", "메일 찾아줘", "Find the mail"],
  ["io-mso", "Read a provider", "achan-fetch", "approved scope", "일정 조회", "Read events"],
  ["io-telegram", "Read a provider", "achan-fetch", "approved scope", "메시지 조회", "Read messages"],
  ["inbox-intake", "Stage", "achan-fetch", "pending", "첨부파일만 수집", "Stage an attachment"],
  ["inbox-process", "Propose", "achan-triage", "pending items", "경로만 제안", "Propose a route"],
  ["inbox-process", "Extract", "achan-triage", "Read only", "할 일 후보만", "List task candidates"],
  ["inbox-process", "Review", "achan-file", "synthetic", "이동 검토", "Preview filing"],
  ["inbox-process", "Clean", "achan-file", "separate approval", "중복 정리 검토", "Review cleanup"],
  ["share-outbox", "Prepare", "achan-send", "locally and stop", "사본만 준비", "Stage a copy"],
  ["io-kakao", "Draft", "achan-send", "separate approval", "거부된 발송 재시도", "Retry a refused send"],
] as const;

for (const [legacy, effect, linked, limit, ko, en] of cases) {
  test(`${legacy}: ${ko} / ${en}`, () => {
    const entry = read(`skills/${legacy}/SKILL.md`);
    expect(catalogNames.has(legacy)).toBe(true);
    expect(catalogNames.has(linked)).toBe(false);
    expect(entry.split("## Boot Sequence")[0]).toContain("../../lib/channel-routing.md");
    const matches = rows.filter(row => row[0].startsWith(effect));
    expect(matches).toHaveLength(1);
    expect(matches[0][1]).toBe(linked);
    expect(matches[0][2]).toContain(limit);
  });
}

test("refusal is final, pinned readers stay read-only, preparing a copy does not dispatch", () => {
  expect(rules).toContain("missing the matching skill");
  expect(rules).toContain("Never retry through another path");
  expect(rules).toContain("never stages");
  expect(rules).toContain("text-only queue");
  const examples = read("skills/share-outbox/SKILL.md").split("\n")
    .filter(line => line.startsWith("<skill>/scripts/run.sh"));
  expect(examples.length).toBeGreaterThan(0);
  for (const line of examples) expect(line).toContain("--no-telegram");
});
