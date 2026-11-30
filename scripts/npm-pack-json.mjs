import assert from "node:assert/strict";

/** npm 10/11 return an array; npm 12 keys the same metadata by package name. */
export function parsePackJson(text, name) {
  const out = JSON.parse(text);
  const entries = Array.isArray(out) ? out : Object.values(out ?? {});
  assert.equal(entries.length, 1, "npm pack must describe exactly one archive");
  const [packed] = entries;
  assert.equal(packed?.name, name, "npm pack returned an unexpected package");
  return packed;
}

if (process.argv[2] === "--self-test") {
  const packed = { name: "@staix/agent-skills", filename: "agent-skills.tgz", files: [{ path: "README.md" }] };
  assert.deepEqual(parsePackJson(JSON.stringify([packed]), packed.name), packed);
  assert.deepEqual(parsePackJson(JSON.stringify({ [packed.name]: packed }), packed.name), packed);
  assert.throws(() => parsePackJson(JSON.stringify([packed]), "@staix/other"), /unexpected package/);
  console.log("npm-pack-json self-test ok");
}
