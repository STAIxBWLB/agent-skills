#!/usr/bin/env node
// Verify the tracked skill catalog, frontmatter, shipped references and host portability.
// Usage: node scripts/skills-bundle.mjs verify [--root scripts/fixtures/host-compat]

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePackJson } from "./npm-pack-json.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_PATHS = ["skills", "envs", "lib", "docs", "manifest.json", "SKILL_INDEX.md"];
// Tools a bundle may declare a floor for in manifest.json `requires`.
const REQUIRES_TOOLS = ["vmem", "amem"];
const FLOOR_MENTION = /\b(vmem|amem) >= (\d+\.\d+\.\d+)/g;

// Shipped text must not point into a private workspace. Rules start at
// "warn" and move to "fail" one at a time once the bundle is clean of them.
const PRIVATE_REFERENCE_RULES = [
  { label: "absolute home path", pattern: /\/Users\//, level: "warn" },
  { label: "workspace path", pattern: /~\/workspace/, level: "warn" },
  { label: "workspace _meta/ path", pattern: /\b_meta\//, level: "warn" },
  { label: "secrets directory", pattern: /(?:\.maru\/secrets|\.agenthub\/suite\/secrets)/, level: "warn" },
  // Generic on purpose: this public repo should not name the owner's domains.
  { label: "email address", pattern: /[\w.%+-]+@[\w-]+(\.[\w-]+)*\.[A-Za-z]{2,}/, level: "warn" },
];

// Skills ship to several hosts from one copy, so a skill under skills/ must
// not depend on one host's syntax. `code` rules match only fenced code and
// inline code spans that contain whitespace (a command with arguments); a
// prose mention or a bare path in backticks is not flagged. `frontmatter`
// rules check SKILL.md top-level keys. Same promotion policy as above:
// "warn" until the tree is clean of a rule, then "fail".
// Host docs (checked 2026-10-14):
//   Agent Skills spec  https://agentskills.io/specification
//   Claude Code        https://code.claude.com/docs/en/skills
//   Codex              https://learn.chatgpt.com/docs/build-skills
//                      https://learn.chatgpt.com/docs/config-file/environment-variables
//   Kimi Code CLI      https://www.kimi.com/code/docs/en/kimi-code-cli/customization/skills.html
//   Qwen Code          https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/
//   OpenCode           https://opencode.ai/docs/skills
//   Grok Build         https://docs.x.ai/build/features/skills-plugins-marketplaces
const HOST_COMPAT_RULES = [
  // $ARGUMENTS: Claude Code and Kimi only; Codex, Qwen, OpenCode, Grok
  // document no argument placeholder. $0/$1 shorthands are left out: they
  // collide with ordinary shell positional parameters in code blocks.
  { label: "host argument placeholder", scope: "code", pattern: /\$ARGUMENTS\b/, level: "fail" },
  // ${CLAUDE_SKILL_DIR}, ${CLAUDE_PROJECT_DIR}, ... (Claude Code),
  // ${KIMI_SKILL_DIR}, $KIMI_CODE_HOME (Kimi), $QWEN_SKILL_ROOT (Qwen),
  // $GROK_PLUGIN_ROOT (Grok), $CODEX_HOME (Codex).
  { label: "host env variable", scope: "code", pattern: /\$\{?(CLAUDE|KIMI|QWEN|GROK|CODEX)_[A-Z0-9_]+/, level: "fail" },
  // Skill homes: .claude/skills (Claude Code, also read by OpenCode),
  // $CODEX_HOME/skills = ~/.codex/skills and .agents/skills (Codex; the
  // latter also Kimi, OpenCode, Grok), .kimi-code/skills (Kimi),
  // .qwen/skills (Qwen), .opencode/skills and ~/.config/opencode/skills
  // (OpenCode), .grok/skills (Grok). No single path is read by every host.
  {
    label: "host skill-home path",
    scope: "code",
    pattern: /(\.(claude|codex|agents|kimi-code|qwen|grok|opencode)|\.config\/opencode)\/skills\b/,
    level: "fail",
  },
  // A key no target host documents is dead on every host.
  // Stays at warn: host docs add keys over time and a push to main releases,
  // so a new legitimate key must not block a release. Revisit at the next
  // host-doc refresh.
  { label: "undocumented frontmatter key", scope: "frontmatter", level: "warn" },
];

// Union of the top-level SKILL.md keys documented by the hosts above (sources
// in the HOST_COMPAT_RULES comment). Codex documents only name/description.
const HOST_FRONTMATTER_KEYS = new Set([
  // Agent Skills spec (OpenCode reads this subset minus allowed-tools)
  "name", "description", "license", "compatibility", "metadata", "allowed-tools",
  // Claude Code
  "when_to_use", "argument-hint", "arguments", "disable-model-invocation", "user-invocable",
  "disallowed-tools", "model", "effort", "context", "agent", "background", "hooks", "paths", "shell",
  // Kimi Code CLI (with its documented alias spellings)
  "type", "whenToUse", "when-to-use", "disableModelInvocation", "disable_model_invocation",
  // Qwen Code
  "priority", "allowedTools", "source",
]);
// Repo-local legacy keys, kept in place by AGENTS.md "Skill authoring" only
// in the vault-* skills; anywhere else they are not to be copied.
const LEGACY_FRONTMATTER_KEYS = new Set(["trigger"]);
const isLegacyKey = (rel, key) => LEGACY_FRONTMATTER_KEYS.has(key) && /^skills\/vault-[^/]+\/SKILL\.md$/.test(rel);

// Code spans of one markdown file as [{ line, text }]: every line inside a
// fenced block, plus inline code spans that contain whitespace.
function codeSpans(content) {
  const spans = [];
  let fence = null;
  content.split("\n").forEach((line, index) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      else spans.push({ line: index + 1, text: line });
      return;
    }
    if (marker) {
      fence = marker;
      return;
    }
    for (const match of line.matchAll(/(`+)(.+?)\1/g)) {
      if (/\s/.test(match[2].trim())) spans.push({ line: index + 1, text: match[2] });
    }
  });
  return spans;
}

// Host-compat findings for one shipped file as [{ line, rule }].
function hostCompatFindings(rel, content) {
  if (!/^skills\/.+\.md$/.test(rel)) return [];
  const findings = [];
  for (const span of codeSpans(content)) {
    for (const rule of HOST_COMPAT_RULES) {
      if (rule.scope === "code" && rule.pattern.test(span.text)) findings.push({ line: span.line, rule });
    }
  }
  if (/^skills\/[^/]+\/SKILL\.md$/.test(rel) && content.startsWith("---\n")) {
    const rule = HOST_COMPAT_RULES.find((r) => r.scope === "frontmatter");
    const lines = content.split("\n");
    for (let i = 1; i < lines.length && lines[i] !== "---"; i += 1) {
      const key = /^([A-Za-z0-9_-]+):/.exec(lines[i])?.[1];
      if (key && !HOST_FRONTMATTER_KEYS.has(key) && !isLegacyKey(rel, key)) {
        findings.push({ line: i + 1, rule: { ...rule, label: `${rule.label} "${key}"` } });
      }
    }
  }
  return findings;
}

function fail(message) {
  console.error(`skills-bundle: ${message}`);
  process.exit(1);
}

function git(args, cwd = repoRoot) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function trackedFiles(root = repoRoot) {
  const out = git(["ls-files", "-z", "--", ...BUNDLE_PATHS], root);
  return out.split("\0").filter(Boolean).sort();
}

function parseFrontmatter(content) {
  if (!content.startsWith("---\n")) return null;
  const end = content.indexOf("\n---", 4);
  if (end === -1) return null;
  const body = content.slice(4, end);
  const keys = new Map();
  for (const line of body.split("\n")) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (match) keys.set(match[1], match[2].trim());
  }
  return keys;
}

function loadManifest(root) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  } catch (err) {
    fail(`manifest.json unreadable: ${err.message}`);
  }
  for (const key of ["version", "repoSlug", "skillsSubdir", "skills"]) {
    if (manifest[key] === undefined) fail(`manifest.json missing required key: ${key}`);
  }
  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    fail("manifest.json skills[] is empty");
  }
  // Skill text that names a tool floor must agree with the manifest.
  const requires = manifest.requires ?? {};
  if (typeof requires !== "object" || Array.isArray(requires)) fail("manifest.json requires is not an object");
  for (const [tool, range] of Object.entries(requires)) {
    if (!REQUIRES_TOOLS.includes(tool)) fail(`manifest.json requires names an unknown tool: ${tool}`);
    if (typeof range !== "string" || !/^>=\d+\.\d+\.\d+$/.test(range)) {
      fail(`manifest.json requires.${tool} is not ">=X.Y.Z": ${range}`);
    }
  }
  return manifest;
}

// root: a bundle-shaped directory tracked in this repo (default: the repo
// root; scripts/fixtures/host-compat for the fixture run).
function verify(root = repoRoot) {
  const manifest = loadManifest(root);
  const errors = [];
  const tracked = trackedFiles(root);
  const trackedSet = new Set(tracked);

  // Tracked inventory: each path exists and is a regular file with a portable name.
  for (const rel of tracked) {
    if (/[\n\r\0]/.test(rel)) {
      errors.push(`control character in tracked filename: ${JSON.stringify(rel)}`);
      continue;
    }
    // NFC only: mixed Unicode normalization (macOS tools often emit NFD)
    // makes the same Korean filename hash as two different bundle paths.
    if (rel !== rel.normalize("NFC")) {
      errors.push(`filename is not NFC-normalized: ${rel}`);
    }
    if (/(^|\/)(__pycache__|\.pytest_cache|node_modules|\.venv)(\/|$)|\.pyc$|(^|\/)\.DS_Store$/.test(rel)) {
      errors.push(`runtime-junk path must not be tracked in the bundle: ${rel}`);
    }
    if (/[:<>"|?*\x00-\x1f]/.test(rel)) {
      errors.push(`character invalid on Windows: ${rel}`);
    }
    for (const segment of rel.split("/")) {
      const stem = (segment.split(".")[0] ?? "").toUpperCase();
      const reserved =
        ["CON", "PRN", "AUX", "NUL"].includes(stem) ||
        (/^(COM|LPT)\d$/.test(stem));
      if (reserved || segment.endsWith(".") || segment.endsWith(" ")) {
        errors.push(`path segment invalid on Windows: ${rel}`);
        break;
      }
    }
    const abs = join(root, rel);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      errors.push(`tracked file missing on disk: ${rel}`);
      continue;
    }
    if (st.isSymbolicLink()) errors.push(`symlink not allowed in bundle: ${rel}`);
    else if (!st.isFile()) errors.push(`not a regular file: ${rel}`);
  }

  // Manifest <-> directory agreement.
  const names = new Set();
  for (const entry of manifest.skills) {
    if (!entry.name || !entry.path) {
      errors.push(`manifest entry missing name/path: ${JSON.stringify(entry)}`);
      continue;
    }
    if (names.has(entry.name)) errors.push(`duplicate skill name in manifest: ${entry.name}`);
    names.add(entry.name);
    if (entry.path !== `${manifest.skillsSubdir}/${entry.name}`) {
      errors.push(`manifest path mismatch for ${entry.name}: ${entry.path}`);
    }
    const skillMd = `${entry.path}/SKILL.md`;
    if (!trackedSet.has(skillMd)) {
      errors.push(`SKILL.md not tracked for ${entry.name}: ${skillMd}`);
      continue;
    }
    const content = readFileSync(join(root, skillMd), "utf8");
    const fm = parseFrontmatter(content);
    if (!fm) {
      errors.push(`missing frontmatter: ${skillMd}`);
      continue;
    }
    if (!fm.get("name")) errors.push(`frontmatter name missing: ${skillMd}`);
    else if (fm.get("name") !== entry.name) {
      errors.push(`frontmatter name "${fm.get("name")}" != directory "${entry.name}"`);
    }
    if (!fm.has("description")) errors.push(`frontmatter description missing: ${skillMd}`);
    // A plain (unquoted) YAML scalar cannot contain ": "; hosts that parse frontmatter as YAML refuse the skill.
    for (const [key, value] of fm) {
      // Skip node properties (&anchor, !tag); a quoted, block or flow value is not a plain scalar.
      // In a plain scalar " #" starts a comment, and ":" followed by space or end of value is invalid.
      const v = value.replace(/^(?:[&!]\S*\s+)*/, "");
      if (!/^["'|>[{]/.test(v) && /:(\s|$)/.test(v.replace(/(^|\s)#.*$/, ""))) errors.push(`frontmatter ${key} has an unquoted ": " (invalid YAML; quote the value): ${skillMd}`);
    }
  }

  // Every skill directory on disk is listed in the manifest.
  const skillsDir = join(root, manifest.skillsSubdir);
  for (const dirent of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    if (!names.has(dirent.name)) {
      // Only flag directories that carry tracked content; untracked scratch
      // dirs never enter the bundle.
      const prefix = `${manifest.skillsSubdir}/${dirent.name}/`;
      if ([...trackedSet].some((p) => p.startsWith(prefix))) {
        errors.push(`skill directory not in manifest: ${prefix}`);
      }
    }
  }

  // Self-containment: scan every text line of the shipped inventory,
  // fenced code included (config examples are where paths leak).
  const warnings = [];
  const hostWarnings = [];
  // npm pack resolves the package.json files whitelist and npm's implicit files.
  // The host-compat fixture has only a skill catalog, so use its tracked inventory.
  let shipped = tracked;
  if (root === repoRoot) {
    const { name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const metadata = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root, encoding: "utf8",
    });
    shipped = parsePackJson(metadata, name).files.map(({ path }) => path);
  }
  for (const rel of shipped) {
    let buffer;
    try {
      buffer = readFileSync(join(root, rel));
    } catch {
      continue; // already reported as missing above
    }
    if (buffer.includes(0)) continue; // binary: templates, images
    const text = buffer.toString("utf8");
    if (rel.startsWith("skills/") && rel.endsWith("/SKILL.md")) {
      for (const [, tool, version] of text.matchAll(FLOOR_MENTION)) {
        if (manifest.requires?.[tool] !== `>=${version}`) {
          errors.push(`${rel}: names ${tool} >= ${version}, but manifest.json requires.${tool} is ${manifest.requires?.[tool] ?? "unset"}`);
        }
      }
    }
    if (rel.startsWith("skills/")) {
      for (const { line, rule } of hostCompatFindings(rel, text)) {
        (rule.level === "fail" ? errors : hostWarnings).push(`${rel}:${line}: host-compat: ${rule.label}`);
      }
    }
    text
      .split("\n")
      .forEach((line, index) => {
        for (const rule of PRIVATE_REFERENCE_RULES) {
          if (!rule.pattern.test(line)) continue;
          (rule.level === "fail" ? errors : warnings).push(`${rel}:${index + 1}: ${rule.label}`);
        }
      });
  }
  for (const warning of warnings) console.warn(`skills-bundle: warning: ${warning}`);
  if (warnings.length > 0) {
    console.warn(`skills-bundle: ${warnings.length} private-reference warning(s) (warn-only; see AGENTS.md "Skill authoring")`);
  }
  for (const warning of hostWarnings) console.warn(`skills-bundle: warning: ${warning}`);
  if (hostWarnings.length > 0) {
    console.warn(`skills-bundle: ${hostWarnings.length} host-compat warning(s) (warn-only; see AGENTS.md "Skill authoring")`);
  }

  if (errors.length > 0) {
    for (const error of errors) console.error(`skills-bundle: ${error}`);
    process.exit(1);
  }
  console.log(`skills-verify ok: ${manifest.skills.length} skills, ${tracked.length} tracked files`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "verify") {
  if (rest.length > 0 && !(rest.length === 2 && rest[0] === "--root")) fail(`usage: verify [--root <dir>]`);
  verify(rest.length === 2 ? resolve(rest[1]) : repoRoot);
} else {
  fail("usage: skills-bundle.mjs verify [--root <dir>]");
}
