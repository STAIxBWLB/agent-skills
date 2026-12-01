#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const legacyTags = new Set(["v1.0.0", "v1.1.0", "v1.2.0"]);

function checkVersion(tag, version) {
  const match = typeof version === "string" && versionPattern.exec(version);
  if (!match || match[4]?.split(".").some((part) => /^0\d+$/.test(part)) || tag !== `v${version}`) {
    throw new Error(`tag ${tag} does not match a supported package.json version (${version}); tag the reviewed version`);
  }
  if (legacyTags.has(tag)) throw new Error(`tag ${tag} belongs to the legacy bundle; choose an unused version`);
}

function readReleaseSection(changelog, version) {
  const headings = [...changelog.matchAll(/^## \[([^\]\r\n]+)\]([^\r\n]*)/gm)];
  const dated = (heading) => /^ - \d{4}-\d{2}-\d{2}[ \t]*$/.test(heading[2]);
  const index = headings.findIndex((heading) => heading[1] === version && dated(heading));
  if (index === -1) throw new Error(`CHANGELOG.md lacks the ${version} section; add reviewed release notes before tagging`);
  const start = headings[index].index + headings[index][0].length;
  const notes = changelog.slice(start, headings[index + 1]?.index).trim();
  if (!notes.replace(/^\s*<!--[^]*?-->\s*$/gm, "").replace(/^\s*#{3,6}\s+.*$/gm, "").trim()) {
    throw new Error(`CHANGELOG.md ${version} section is empty; add reviewed release notes before tagging`);
  }
  const previous = headings.slice(index + 1).find((heading) =>
    heading[1].startsWith("0.") && versionPattern.test(heading[1]) && dated(heading))?.[1];
  return { notes, previous };
}

function check(tag, version, changelog, onMain) {
  if (!onMain) throw new Error("tag commit is not on main; merge the release PR before tagging");
  checkVersion(tag, version);
  return readReleaseSection(changelog, version);
}

function npmDistTag(version) {
  return version.includes("-") ? "next" : "latest";
}

function releaseNotes(pkg, changelog, repository, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest ?? "")) throw new Error("Expected a 64-character lowercase hexadecimal SHA-256 digest. Pass the digest of the validated package.tgz as the argument immediately after --notes.");
  const { notes, previous } = readReleaseSection(changelog, pkg.version);
  return [
    notes, "", "## Install", "", "```sh", `npm i -g ${pkg.name}@${pkg.version}`, "```", "",
    `Published to npm with provenance through npm trusted publishing. The validated tarball (SHA-256 \`${digest}\`) and its checksum file are attached.`,
    ...(previous ? ["", `**Full changelog**: https://github.com/${repository}/compare/v${previous}...v${pkg.version}`] : []),
    "",
  ].join("\n");
}

function onMain(run = () => execFileSync("git", ["merge-base", "--is-ancestor", "HEAD", "refs/remotes/origin/main"], { stdio: ["ignore", "ignore", "inherit"] })) {
  try { run(); return true; } catch (error) {
    if (error.status === 1) return false;
    throw new Error("git ancestry check failed; check that the checkout has origin/main and retry");
  }
}

if (process.argv[2] === "--self-test") {
  const notes = "## [0.2.0] - 2026-11-22\n\n- New\n\n## [0.1.0] - 2026-01-01\n- Initial\n";
  assert.deepEqual(check("v0.2.0", "0.2.0", notes, true), { notes: "- New", previous: "0.1.0" });
  assert.throws(() => check("v0.2.0", "0.2.0", notes, false), /not on main/);
  assert.throws(() => check("v0.2.1", "0.2.0", notes, true), /does not match/);
  assert.throws(() => check("v1.2.0", "1.2.0", notes, true), /legacy bundle/);
  assert.throws(() => check("v0.2.0", "0.2.0", "", true), /lacks/);
  assert.throws(() => check("v0.2.0", "0.2.0", "## [0.2.0] - 2026-11-22", true), /empty/);
  assert.throws(() => check("v0.2.0", "0.2.0", "## [0.2.0] - 2026-11-22\n\n## [0.1.0] - 2026-01-01\n", true), /empty/);
  assert.equal(onMain(() => { throw { status: 1 }; }), false);
  assert.throws(() => onMain(() => { throw { status: 128 }; }), /git ancestry check failed/);
  console.log("release-tag-check self-test ok");
} else if (process.argv[2] === "--notes-self-test") {
  const name = "@staix/agent-skills";
  const repository = "STAIxBWLB/agent-skills";
  const digest = "a".repeat(64);
  const first = "## [0.1.0] - 2026-12-01\n\n- First npm release\n\n## [1.2.0] - 2026-11-27\n- Legacy bundle\n";
  const pre = "## [0.2.0-rc.1] - 2026-12-02\n\n- Preview\n\n" + first;
  const stable = "## [0.2.0] - 2026-12-03\n\n- Stable\n\n" + pre;
  const firstNotes = releaseNotes({ name, version: "0.1.0" }, first, repository, digest);
  assert.match(firstNotes, /^- First npm release\n\n## Install/);
  assert.doesNotMatch(firstNotes, /compare\/|Legacy bundle/);
  assert.ok(firstNotes.includes(digest));
  assert.ok(firstNotes.includes(`npm i -g ${name}@0.1.0`));
  assert.deepEqual(check("v0.2.0-rc.1", "0.2.0-rc.1", pre, true), { notes: "- Preview", previous: "0.1.0" });
  assert.match(releaseNotes({ name, version: "0.2.0-rc.1" }, pre, repository, digest), /compare\/v0\.1\.0\.\.\.v0\.2\.0-rc\.1/);
  assert.match(releaseNotes({ name, version: "0.2.0" }, stable, repository, digest), /compare\/v0\.2\.0-rc\.1\.\.\.v0\.2\.0/);
  assert.equal(npmDistTag("0.2.0"), "latest");
  assert.equal(npmDistTag("0.2.0-rc.1"), "next");
  console.log("release-notes self-test ok");
} else {
  try {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const tag = process.env.GITHUB_REF_NAME;
    const changelog = readFileSync("CHANGELOG.md", "utf8");
    if (process.argv[2] === "--notes") {
      checkVersion(tag, pkg.version);
      process.stdout.write(releaseNotes(pkg, changelog, process.env.GITHUB_REPOSITORY, process.argv[3]));
    } else if (process.argv[2] === "--dist-tag") {
      checkVersion(tag, pkg.version);
      console.log(npmDistTag(pkg.version));
    } else {
      check(tag, pkg.version, changelog, onMain());
      console.log(`Release tag ${tag} matches package.json and reviewed changelog notes`);
    }
  } catch (error) { console.error(`release-tag-check: ${error.message}`); process.exitCode = 1; }
}
