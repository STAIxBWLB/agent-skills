import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { name, version } from "../package.json";
import { AskillError } from "../src/home.ts";
import { packageRoot } from "../src/package-root.ts";
import { repoRoot, sandbox } from "./helpers.ts";

const bases: string[] = [];
afterEach(() => { for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true }); });

/** The asuite layout: `<version dir>/compiled/askill` beside `<version dir>/node_modules/<name>`, plus a PATH link. */
function layout(pkg?: string) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "askill-root-")));
  bases.push(base);
  const dir = join(base, "0.0.0"), root = join(dir, "node_modules", name), link = join(base, "askill");
  mkdirSync(join(dir, "compiled"), { recursive: true });
  writeFileSync(join(dir, "compiled", "askill"), "");
  symlinkSync(join(dir, "compiled", "askill"), link);
  if (pkg !== undefined) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "package.json"), pkg);
  }
  return { base, root, exe: join(dir, "compiled", "askill"), link };
}

function refusal(exe: string): AskillError {
  try {
    packageRoot(true, exe);
  } catch (error) {
    return error as AskillError;
  }
  throw new Error("packageRoot accepted the layout");
}

test("source and npm installs use the directory above src/", () => {
  expect(packageRoot()).toBe(`${repoRoot}/`);
});

test("a compiled executable uses the package installed beside it, also through a link", () => {
  const { root, exe, link } = layout(JSON.stringify({ name, version }));
  expect(packageRoot(true, exe)).toBe(`${root}/`);
  expect(packageRoot(true, link)).toBe(`${root}/`);
});

test.each([
  ["no package", undefined, "no readable package.json"],
  ["an unreadable package.json", "{", "no readable package.json"],
  ["another package", JSON.stringify({ name: "other", version }), `is not ${name}`],
  ["a null package.json", "null", `is not ${name}`],
  ["another version", JSON.stringify({ name, version: "0.0.1" }), `is not version ${version}`],
  ["a version that holds a path", JSON.stringify({ name, version: "/private/place" }), `is not version ${version}`],
  ["a version that cannot be a string", JSON.stringify({ name, version: { toString: null } }), `is not version ${version}`],
])("a compiled executable refuses %s", (_label, pkg, reason) => {
  const { base, exe } = layout(pkg);
  const error = refusal(exe);
  expect(error).toBeInstanceOf(AskillError);
  expect(error.code).toBe("package_root");
  expect(error.message).toContain(reason);
  expect(error.message).toContain(`npm install -g ${name}`);
  expect(error.message).not.toContain(base);
  expect(error.message).not.toContain("/private/place");
  expect(error.next).toBe("asuite install askill");
});

test("--version prints the bare version", () => {
  const sb = sandbox();
  try {
    expect(sb.run("--version")).toEqual({ code: 0, out: `${version}\n`, err: "" });
    expect(JSON.parse(sb.run("--version", "--json").out)).toEqual({ name, version });
    const mixed = sb.run("setup", "claude", "--apply", "--version", "--json"); // Must not look like a finished setup.
    expect([mixed.code, mixed.out, JSON.parse(mixed.err).code]).toEqual([2, "", "usage"]);
  } finally {
    sb.cleanup();
  }
});
