import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import catalog from "../manifest.json";
import { repoRoot } from "./helpers.ts";

const read = (file: string) => readFileSync(join(repoRoot, file), "utf8");
const rules = read("lib/channel-routing.md");
const catalogNames = new Set(catalog.skills.map(s => s.name));
const rows = rules.split("\n").filter(line => line.startsWith("| ") && !line.includes("---"))
  .map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));

const routes = [
  ["KakaoTalk", "io-kakao", "no attachments"],
  ["Google", "io-gws", "owner's workflow"],
  ["Outlook", "io-mso", "owner's workflow"],
  ["Monthly", "share-outbox", "--no-telegram"],
  ["Confirmed interactive production filing", "inbox-process", "user-confirmed"],
  ["Confirmed interactive production cleanup", "inbox-process", "Separate preview"],
  ["Read a provider", "achan-fetch", "approved scope"],
  ["Stage a file", "achan-fetch", "pending"],
  ["Propose", "achan-triage", "pending items"],
  ["Extract", "achan-triage", "Read only"],
  ["Review", "achan-file", "synthetic"],
  ["Clean", "achan-file", "separate approval"],
  ["Prepare", "achan-send", "locally and stop"],
  ["Draft", "achan-send", "separate approval"],
];

for (const [effect, owner, limit] of routes) {
  test(`routing contract: ${effect} has a single owner and boundary`, () => {
    const matches = rows.filter(row => row[0].startsWith(effect));
    expect(matches).toHaveLength(1);
    expect(matches[0][1]).toBe(owner);
    expect(matches[0][2]).toContain(limit);
    expect(catalogNames.has(owner)).toBe(!owner.startsWith("achan-"));
  });
}

test("bilingual fixtures cover each effect and keep pinned and legacy callers distinct", () => {
  const owners = new Map(routes.map(([effect, owner]) => [effect, owner] as const));
  owners.set("Refusal", "Original sender");
  owners.set("Desktop drop", "Pinned intake then process");
  owners.set("Desktop repeat", "Pinned intake");
  owners.set("Desktop header", "Pinned intake then process");
  owners.set("Catalog repeat", "inbox-intake");
  owners.set("Catalog read", "io-gws");
  owners.set("Scheduler", "Pinned process");
  owners.set("Calendar", "Calendar owner");
  owners.set("Task", "Task owner");
  const section = read("docs/channel-transition.md").split("## Synthetic routing fixtures")[1].split("## Coverage")[0];
  const fixtures = section.split("\n").filter(line => line.startsWith("| ")).slice(2);
  for (const line of fixtures) {
    const [effect, en, ko, result] = line.split("|").slice(1, -1).map(cell => cell.trim());
    expect(en).toMatch(/[a-zA-Z]/);
    expect(ko).toMatch(/[가-힣]/);
    expect(result.split(",")[0]).toBe(owners.get(effect));
    expect(result).toMatch(/, .+/);
    expect(owners.delete(effect)).toBe(true);
  }
  expect([...owners.keys()]).toEqual([]);
  expect(rules).toContain("no configured owner or pending request");
  expect(read("skills/share-outbox/references/workspace-config.md")).toContain("--no-telegram");
});

test("refusal takes precedence over retained owners and host selection", () => {
  const refusal = rules.indexOf("Never retry through another path");
  expect(refusal).toBeGreaterThan(0);
  expect(refusal).toBeLessThan(rules.indexOf("| Retained effect"));
  expect(rules.indexOf("| Retained effect")).toBeLessThan(rules.indexOf("| Requested effect"));
  expect(rules).toContain("missing the matching skill");
  const inbox = read("skills/inbox-process/SKILL.md");
  expect(inbox).toContain("pinned desktop review, stage selected");
  expect(inbox).toContain("Pass the review flag through to intake");
  expect(inbox).toContain("Review each item ID once");
  const intake = read("skills/inbox-intake/SKILL.md");
  expect(intake).toContain("without a second intake write");
  expect(intake).toContain("that pending item for review");
  const skip = intake.indexOf("exclude already linked");
  expect(skip).toBeGreaterThan(0);
  expect(skip).toBeLessThan(intake.indexOf("If the dedupe key already exists"));
  expect(inbox).toContain("interactive filing with confirmed items and destinations");
  expect(inbox).toContain("Neither grants permission to move files");
  expect(inbox).toContain("Proposal-Only Mode even with a channel filter");
  expect(inbox).toContain("Skip staging\n   for proposal-only and extraction");
  const examples = read("skills/share-outbox/SKILL.md").split("\n")
    .filter(line => line.startsWith("<skill>/scripts/run.sh"));
  expect(examples.length).toBeGreaterThan(0);
  for (const line of examples) expect(line).toContain("--no-telegram");
});
