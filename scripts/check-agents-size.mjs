#!/usr/bin/env node
// Byte budget for the committed root AGENTS.md, generated ranges included.
//
// A client may join the person's own instructions with this file and stop
// reading at 32 KiB. The self-test models that join with a synthetic 12 KiB
// personal file, so it never reads a real home directory.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const BUDGET = 12_000;
const CLIENT_LIMIT = 32 * 1024;

const over = (text, limit) => Math.max(0, Buffer.byteLength(text) - limit);
const join = (personal, root) =>
  `# Instructions from ~/.agent/AGENTS.md\n\n${personal}\n\n--- project-doc ---\n\n# Instructions from ./AGENTS.md\n\n${root}`;

const problem = (text) => {
  const excess = over(text, BUDGET);
  if (!excess) return null;
  const crs = text.split("\r\n").length - 1; // Git keeps a CR that has no LF after it
  const next = crs >= excess
    ? `the working copy has ${crs} CRLF line endings, whose CR bytes Git does not commit; convert the file to LF line endings`
    : "shorten the text outside the AGENT_HUB markers, or raise the budget with the owner's approval";
  return `check-agents-size: AGENTS.md is ${excess} bytes over its ${BUDGET}-byte budget; ${next}`;
};

// .gitattributes pins AGENTS.md to LF, so these are the committed bytes on every checkout.
const root = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");

if (process.argv[2] === "--self-test") {
  const personal = "p".repeat(12 * 1024);
  assert.equal(over(join(personal, root), CLIENT_LIMIT), 0, "a 12 KiB personal file and AGENTS.md must fit in 32 KiB");
  assert.ok(over(join(personal, "r".repeat(CLIENT_LIMIT - personal.length)), CLIENT_LIMIT) > 0, "an oversized join must be detected");
  assert.equal(over("가".repeat(BUDGET / 3), BUDGET), 0, "the budget itself passes");
  assert.equal(over(`${"가".repeat(BUDGET / 3)}x`, BUDGET), 1, "the budget counts UTF-8 bytes");
  assert.equal(problem("x\n".repeat(BUDGET / 2)), null, "LF text at the budget passes");
  assert.match(problem("x\r\n".repeat(BUDGET / 2)), /CRLF line endings/, "CRLF is named when it alone breaks the budget");
  assert.match(problem(`${"x".repeat(BUDGET)}yy\r\n`), /shorten the text/, "text that is too long without its CRs is told to shrink");
  assert.match(problem("x\r".repeat(BUDGET / 2 + 1)), /shorten the text/, "a CR without an LF is committed, so it counts as text");
  console.log("check-agents-size self-test ok");
} else {
  const message = problem(root);
  if (message) {
    console.error(message);
    process.exit(1);
  }
  console.log(`check-agents-size ok: ${Buffer.byteLength(root)} of ${BUDGET} bytes`);
}
