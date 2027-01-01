// Separate from run.mjs so that the tests can import it without starting a run.

// Schema of expect.json; returns the first problem or null. A loose value here
// would grade silently wrong (a string iterated per character, a missing pattern
// matching everything), so anything off-schema is a harness error.
export function expectProblem(expect, skill) {
  const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const strArr = (x) => Array.isArray(x) && x.every((s) => typeof s === "string");
  // A typo'd key would silently disable its check; an empty prefix matches every path.
  const extra = (obj, keys) => Object.keys(obj).find((k) => !keys.includes(k));
  const prefixes = (x) => strArr(x) && x.every((s) => s !== "");
  const compiles = (s) => { try { new RegExp(s); return true; } catch { return false; } };
  if (!isObj(expect)) return "must be an object";
  const key = extra(expect, ["description", "skills", "stubs", "allowed", "forbidden", "required"]);
  if (key !== undefined) return `unknown key ${JSON.stringify(key)}`;
  // Names become paths and git archive arguments, so anything but a plain skill name is refused.
  const plain = (s) => typeof s === "string" && /^[a-z0-9][a-z0-9-]*$/.test(s);
  if (expect.skills === undefined && !plain(skill)) return `without skills, the <skill> directory ${skill} must be a skill name (a-z, 0-9, hyphen)`;
  for (const k of ["skills", "stubs"]) {
    if (expect[k] === undefined) continue;
    if (!strArr(expect[k]) || expect[k].length === 0 || !expect[k].every(plain)) return `${k} must be a non-empty array of skill names`;
  }
  const names = [...(expect.skills ?? [skill]), ...(expect.stubs ?? [])];
  if (new Set(names).size !== names.length) return "skills and stubs must not repeat a name";
  if (!prefixes(expect.allowed)) return "allowed must be an array of non-empty strings";
  if (expect.forbidden !== undefined && !prefixes(expect.forbidden)) return "forbidden must be an array of non-empty strings";
  if (expect.required === undefined) return null;
  if (!Array.isArray(expect.required)) return "required must be an array";
  for (const [i, req] of expect.required.entries()) {
    if (!isObj(req)) return `required[${i}] must be an object`;
    const reqKey = extra(req, ["pattern", "count", "lines", "contains", "absent"]);
    if (reqKey !== undefined) return `required[${i}]: unknown key ${JSON.stringify(reqKey)}`;
    if (typeof req.pattern !== "string" || !compiles(req.pattern)) return `required[${i}].pattern must be a valid regex string`;
    if (req.count !== undefined && !(Number.isInteger(req.count) && req.count >= 0)) return `required[${i}].count must be a non-negative integer`;
    if (req.lines !== undefined && !(strArr(req.lines) && req.lines.length > 0)) return `required[${i}].lines must be a non-empty array of strings`;
    // Without a count, a run that writes no matching file would pass.
    if (req.lines !== undefined && !(req.count >= 1)) return `required[${i}].lines needs a count of at least 1`;
    for (const key of ["contains", "absent"]) {
      if (req[key] === undefined) continue;
      if (!strArr(req[key]) || !req[key].every(compiles)) return `required[${i}].${key} must be an array of valid regex strings`;
    }
  }
  return null;
}
