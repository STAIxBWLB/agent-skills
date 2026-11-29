# maru-skills

OTA skill bundle source for the [Maru](https://github.com/STAIxBWLB/maru) desktop app.

This repository is the single source of truth for the skills the Maru app
ships over the air. Every push to `main` that touches bundle content
publishes a signed, immutable bundle to the rolling
[`skills-channel`](https://github.com/STAIxBWLB/skills/releases/tag/skills-channel)
prerelease; running apps discover it, verify the signature, and update
without an app release.

## askill CLI (`@staix/agent-skills`, in progress, #179)

The repository is also the Bun package `@staix/agent-skills` with the
`askill` command. State lives under `$AGENTHUB_HOME/skills/` (default
`~/.agenthub/skills/`, mode 0700); askill never writes `~/.maru`.

- `askill manifest|capabilities --json`: family manifest and federation
  contract (targets come from `@staix/agent-hosts` `SKILL_HOSTS`)
- `askill list [--json]`, `askill resolve <name> [--json]`: discovered
  skills, and one skill's `SKILL.md`, owner source and `envPath`
- `askill source add <id> <path> [--tier core-override|private|local]
  [--apply]`, `source list|remove|dirty`: linked checkouts; a
  `core-override` checkout replaces the bundled skills so edits show live
- `askill setup <host|all> [--skills <csv>] [--apply|--undo]`: preview,
  link or unlink skills in host skill roots through `@staix/agent-hosts`;
  tool-owned (`.vmem-skill.json`, `.ahub-skill.json`) and foreign entries
  are left alone, and a name offered by two sources is refused
- `askill env check|sync [--apply]`: build `envs/default/` into
  `env/<hash>/` and flip `env/current`
- `askill setup console [--root <abs>] [--apply|--undo]`: register the acon
  plugin (`@staix/agent-skills/ui-plugin`, panels Overview, Catalog, Sources
  and Sync) at `$AGENTHUB_HOME/console/plugins/askill.json`, or
  `askill@<version>.json` for the package at `--root`. Re-run it after an
  upgrade, because acon refuses a module whose hash has changed. Sync in the
  console always previews first, and writes only after you confirm.
- `askill doctor [--json]`: links, receipts, duplicates, dirty sources,
  the `vmem` floor and env readiness; exits 1 on a failure

Commands that write preview by default and write only with `--apply`.
`setup --undo` is the exception: it removes owned links right away, without
a preview, and only links askill recorded and nobody changed.
Run `askill help <command>` for flags. Run `pnpm install` then
`bun run check` (TypeScript, `bun test`, `make skills-verify`).

## Layout (bundle root = repo root)

- `skills/<name>/SKILL.md` — the skills themselves (the list is `manifest.json`)
- `envs/default/` — shared Python/Node runtime scaffold for skills
- `lib/` — shared helpers (e.g. `vault_adapter.md`)
- `docs/` — reference material used by skills
- `manifest.json` — bundle manifest: `repoSlug`, `channelTag`,
  `minAppVersion`, `requires` (tool floors), and the canonical skill list
- `SKILL_INDEX.md` — human-readable index (manifest.json is authoritative)

Repo plumbing (`scripts/`, `.github/`, `Makefile`, `package.json`,
`README.md`, `AGENTS.md`, `LICENSE`) never ships in the bundle.

## Add or change a skill

1. Edit `skills/<name>/SKILL.md`. A new skill also needs a `manifest.json`
   entry (`{name, path: "skills/<name>", tier, tags}`) and a
   `SKILL_INDEX.md` line.
2. Follow the authoring rules in [`AGENTS.md`](AGENTS.md) (frontmatter,
   Skill authoring, public-safe and host-neutral text).
3. Run `make skills-verify`. It checks that `manifest.json` and `skills/`
   agree, enforces the frontmatter, filename and host-neutral rules, warns
   on public-safe patterns, and checks the vmem tool contract;
   [`AGENTS.md`](AGENTS.md) (Verification) says what a pass prints.
4. PR to `main`. Merge triggers the publish workflow; there is nothing
   else to do.

## Release flow

`push to main` → `.github/workflows/release-skills.yml`:
`make skills-verify` → `make skills-package REVISION=<run_id>` → minisign
(`tauri signer sign`, same key as the Maru app updater) → upload
`maru-skills-r<run_id>-<sha>.{zip,zip.sig,json.sig,json}` to the
`skills-channel` prerelease. The metadata JSON uploads last so a partially
uploaded bundle is invisible to clients.

- **Revision** = GitHub `run_id`, globally increasing; clients apply only
  `revision > installed`.
- **Assets are immutable.** Never edit or delete them by hand; publish a
  new revision instead. After each upload the workflow deletes every
  revision except the newest 10 (`scripts/prune-channel.py`); the app only
  applies the highest revision.
- **`minAppVersion`** (`manifest.json`) gates which apps may apply a
  bundle. Bump it only when a bundle genuinely needs newer app code.
- **`requires`** (`manifest.json`, copied into the metadata JSON) holds the
  `vmem`/`amem` floors as `">=X.Y.Z"`; an app with the floor gate (maru#466)
  does not apply a bundle whose floor the installed tool misses. A skill that needs the floor checks
  `vmem --version` itself and names it as `vmem >= X.Y.Z`; `make
  skills-verify` fails when that text and `requires` disagree, and the tool
  drift check picks up `scripts/fixtures/vmem-manifest-<version>.json` by that
  same floor, so raising it needs a fresh `vmem manifest --json` capture.
- **`envHash`** in the metadata JSON is the digest of `envs/**`
  (`uv.lock` and `pnpm-lock.yaml` included), so the app can build a new env
  beside the old one when it changes.
- Signing secrets (`TAURI_SIGNING_PRIVATE_KEY`,
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) are repo secrets; the public key is
  embedded in the app's `tauri.conf.json`.

### Versioned releases

`bundleVersion` is a human-facing semantic version; revision remains the app's
ordering key. Use a major version for removed or renamed skills, breaking record
contracts, or a higher `minAppVersion`; use a minor version for a new skill or
capability, and a patch for fixes and wording.

Add reviewed notes under `Unreleased`, run `make release-prepare VERSION=X.Y.Z`,
and submit the manifest and changelog changes through a PR. Only push the
corresponding `vX.Y.Z` tag on explicit instruction. The tag workflow checks
that its commit is on `main`, the tag matches the manifest, and the changelog
has a non-empty version section; it publishes a separate signed, durable release. It
does not alter the rolling channel.

## Client behavior (Maru app)

- Auto check 3 s after launch and every 6 h; auto-applies when the update
  is clean (no env change, builtin not dirty, app ≥ minAppVersion),
  otherwise shows an update-available notification.
- Manual: Settings → System → Skills (Check / Apply), or
  `maru skills update --check|--apply`.
- First-run/offline installs use the app-embedded bootstrap snapshot; the
  OTA bundle supersedes it on first contact.

## History

Split from `STAIxBWLB/maru` `skills/` on 2026-08-01 via
`git subtree split` (full history preserved). The previous occupant of
this repo (a Claude Code skills catalog) is archived on the
`archive/legacy-catalog` branch.

## HWPX authoring migration

The retired `hwpx` skill moved to the released agent-hwp CLI's exported `hwp`
skill; see [the retirement migration guide](docs/hwpx-retirement.md).
