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

// Count the committed bytes: a checkout with CRLF conversion adds one per line.
const lf = (text) => text.replaceAll("\r\n", "\n");
const root = lf(readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8"));

if (process.argv[2] === "--self-test") {
  const personal = "p".repeat(12 * 1024);
  assert.equal(over(join(personal, root), CLIENT_LIMIT), 0, "a 12 KiB personal file and AGENTS.md must fit in 32 KiB");
  assert.ok(over(join(personal, "r".repeat(CLIENT_LIMIT - personal.length)), CLIENT_LIMIT) > 0, "an oversized join must be detected");
  assert.equal(over("가".repeat(BUDGET / 3), BUDGET), 0, "the budget itself passes");
  assert.equal(over(`${"가".repeat(BUDGET / 3)}x`, BUDGET), 1, "the budget counts UTF-8 bytes");
  assert.equal(lf("a\r\nb\r\n"), "a\nb\n", "CRLF conversion does not change the count");
  console.log("check-agents-size self-test ok");
} else {
  const excess = over(root, BUDGET);
  if (excess) {
    console.error(`check-agents-size: AGENTS.md is ${excess} bytes over its ${BUDGET}-byte budget; shorten the text outside the AGENT_HUB markers, or raise the budget with the owner's approval`);
    process.exit(1);
  }
  console.log(`check-agents-size ok: ${Buffer.byteLength(root)} of ${BUDGET} bytes`);
}
